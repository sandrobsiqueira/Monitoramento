import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';
import assert from 'node:assert/strict';

// Isola o banco de testes em diretório temporário antes de importar db.ts
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse2-test-'));
process.env.NETPULSE_DATA_DIR = tempDataDir;
process.env.NETPULSE_SKIP_SAMPLE_SEED = 'true';
process.env.NETPULSE_DISABLE_RATE_LIMIT = 'true';

const { db, initDatabase, mapAssetRow, resolveAssetSnmpCommunity } = await import('./db');
const {
  decryptSecret,
  encryptSecret,
  redactSecretsInText,
  redactSecretsObject,
} = await import('./cryptoSecrets');
const {
  activateRemoteAgent,
  authenticateAgentToken,
  createActivationCode,
  createCloudClient,
  deleteCloudClient,
  deleteCloudClientAssets,
  deleteCloudRemoteAsset,
  getCloudClientById,
  getCloudInstallationHardware,
  getCloudOverview,
  getCloudRemoteAssetTelemetry,
  listCloudInstallations,
  listCloudRemoteAssets,
  listCloudRemoteIncidents,
  processAgentHeartbeat,
  processAgentSyncBatch,
  resolveTenantScope,
  revokeActivationCode,
  revokeCloudInstallation,
  rotateAgentCredential,
  setUserAuthorizedClients,
} = await import('./cloud/cloudService');
const {
  buildHostHardwareSnapshotFromProbe,
  parseOfficialLhmWebTree,
} = await import('./hardwareMonitor');
const { validateCloudServerUrl, getLocalAgentStatus } = await import('./agent/cloudAgentService');
const {
  claimPendingSyncBatch,
  enqueueSyncEvent,
  getOutboxStats,
  markOutboxEventsAcked,
  markOutboxEventsRetry,
  resetStuckSendingEvents,
} = await import('./agent/syncOutbox');

initDatabase();

test.after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

test('Cenários 1 & 2: Modo Local puro funciona offline, aplica migrações não-destrutivas e protege snmp_community com AES-256-GCM', () => {
  const migrations = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>;
  assert.ok(migrations.some((m) => m.version === 2001));
  assert.ok(migrations.some((m) => m.version === 2002));
  assert.ok(migrations.some((m) => m.version === 2003));

  const encCommunity = encryptSecret('CorpSecretSNMP#2026');
  assert.notEqual(encCommunity, 'CorpSecretSNMP#2026');
  assert.equal(decryptSecret(encCommunity), 'CorpSecretSNMP#2026');

  const info = db
    .prepare(
      `INSERT INTO network_assets (
         asset_uid, name, asset_type, ip_address, location, alert_mode, alert_email,
         snmp_enabled, snmp_version, snmp_community, snmp_community_enc, snmp_port
       ) VALUES ('uid-local-1', 'SW-LOCAL-01', 'switch', '192.168.1.2', 'Rack 1', 'tela', '', 1, '2c', '', ?, 161)`,
    )
    .run(encCommunity);

  const row = db
    .prepare('SELECT * FROM network_assets WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as Record<string, unknown>;

  const mapped = mapAssetRow(row as never);
  assert.equal(mapped.snmp_community, ''); // Nunca exposto em texto puro
  assert.equal(mapped.snmp_community_configured, true);
  assert.equal(resolveAssetSnmpCommunity(row as never), 'CorpSecretSNMP#2026');

  const agentStatus = getLocalAgentStatus();
  assert.equal(agentStatus.sync_status, 'desativado');
  assert.equal(agentStatus.enabled, false);
});

test('Cenário 4 & Segurança: HTTPS obrigatório para servidor remoto, HTTP permitido apenas na LAN local quando autorizado e mascaramento de segredos', () => {
  assert.ok(validateCloudServerUrl('https://cloud.empresa.com.br').normalized);
  assert.ok(validateCloudServerUrl('http://cloud.empresa.com.br').error);
  assert.ok(validateCloudServerUrl('http://203.0.113.20:3000').error);
  // Servidor Local na LAN privada (RFC-1918) permitido quando explicitamente habilitado pelo cliente
  assert.ok(validateCloudServerUrl('http://192.168.1.10:3000', { allowPrivateLanHttp: true }).normalized);
  assert.ok(validateCloudServerUrl('http://10.0.0.5:3000', { allowPrivateLanHttp: true }).normalized);
  // IP público na internet continua exigindo HTTPS mesmo com allowPrivateLanHttp
  assert.ok(validateCloudServerUrl('http://203.0.113.20:3000', { allowPrivateLanHttp: true }).error);

  const redactedText = redactSecretsInText(
    'Authorization: Bearer npa_0123456789abcdef0123456789abcdef code NP-ABCD-EFGH-JKLM',
  );
  assert.ok(!redactedText.includes('npa_0123456789'));
  assert.ok(!redactedText.includes('NP-ABCD-EFGH-JKLM'));

  const redactedObj = redactSecretsObject({
    snmp_community: 'privada123',
    agent_token: 'npa_secret',
    nome: 'SW-01',
  });
  assert.equal(redactedObj.snmp_community, '********');
  assert.equal(redactedObj.agent_token, '********');
  assert.equal(redactedObj.nome, 'SW-01');
});

test('Cenários 3, 5, 6, 10, 11, 12, 13: Multi-tenant, ativação, mesma faixa 192.168.1.0/24 sem conflito, revogação e isolamento', () => {
  // 1. Cadastra 2 clientes distintos
  const cA = createCloudClient({ nome: 'Cliente Alpha' }).client!;
  const cB = createCloudClient({ nome: 'Cliente Beta' }).client!;
  assert.ok(cA.id > 0 && cB.id > 0);

  // 2. Gera códigos temporários e valida que o código puro NÃO é salvo no SQLite
  const codeA = createActivationCode({ clientId: cA.id, installationName: 'Matriz Alpha' }).result!;
  const codeB = createActivationCode({ clientId: cB.id, installationName: 'Matriz Beta' }).result!;
  const rawCodeRow = db
    .prepare('SELECT code_hash, code_prefix FROM cloud_activation_codes WHERE id = ?')
    .get(codeA.record.id) as { code_hash: string; code_prefix: string };
  assert.notEqual(rawCodeRow.code_hash, codeA.activation_code);
  assert.equal(rawCodeRow.code_hash.length, 64);

  // 3. Código revogado e código expirado (Cenário 12)
  const codeRev = createActivationCode({ clientId: cA.id }).result!;
  assert.equal(revokeActivationCode(codeRev.record.id).revoked, true);
  assert.equal(
    activateRemoteAgent({ activationCode: codeRev.activation_code }).status,
    401,
  );

  const codeExp = createActivationCode({ clientId: cA.id }).result!;
  db.prepare('UPDATE cloud_activation_codes SET expires_at = ? WHERE id = ?').run(
    new Date(Date.now() - 60_000).toISOString(),
    codeExp.record.id,
  );
  assert.equal(
    activateRemoteAgent({ activationCode: codeExp.activation_code }).status,
    401,
  );

  // 4. Ativação dos 2 clientes atrás de CGNAT + bloqueio de reuso do código
  const actA = activateRemoteAgent({
    activationCode: codeA.activation_code,
    hostname: 'srv-alpha',
    sourceIp: '187.45.10.20',
  });
  assert.equal(actA.status, 201);
  assert.ok(actA.data!.agent_token.startsWith('npa_'));

  // Reuso do mesmo código deve falhar com 409
  const reuseA = activateRemoteAgent({ activationCode: codeA.activation_code });
  assert.equal(reuseA.status, 409);

  const actB = activateRemoteAgent({
    activationCode: codeB.activation_code,
    hostname: 'srv-beta',
    sourceIp: '177.22.90.15',
  });
  assert.equal(actB.status, 201);

  const authA = authenticateAgentToken(actA.data!.agent_token)!;
  const authB = authenticateAgentToken(actB.data!.agent_token)!;
  assert.equal(authA.client_id, cA.id);
  assert.equal(authB.client_id, cB.id);

  // Credencial inválida (Cenário 10)
  assert.equal(authenticateAgentToken('npa_invalida_000000000000'), null);

  // 5. Cenário 6: Ambos clientes possuem o MESMO IP privado 192.168.1.10 (faixa 192.168.1.0/24)
  const nowUtc = new Date().toISOString();
  const batchA = processAgentSyncBatch(
    authA,
    [
      {
        event_uid: 'evt-alpha-snap-1',
        event_type: 'assets_snapshot',
        occurred_at_utc: nowUtc,
        payload: {
          full_snapshot: true,
          assets: [
            {
              asset_uid: 'uid-alpha-gw',
              mac_address: 'AA:BB:CC:11:11:01',
              name: 'ERP-ALPHA',
              asset_type: 'servidor',
              ip_address: '192.168.1.10',
              location: 'Sala TI Alpha',
              status: 'online',
              last_ping_ms: 2.4,
              cpu_usage: 35,
              memory_usage: 55,
              uptime_sec: 86400,
              snmp_status: 'ok',
              telemetry_source: 'snmp',
            },
          ],
        },
      },
      {
        event_uid: 'evt-alpha-telem-1',
        event_type: 'telemetry_batch',
        occurred_at_utc: nowUtc,
        payload: {
          samples: [
            {
              asset_uid: 'uid-alpha-gw',
              collected_at_utc: nowUtc,
              status: 'online',
              ping_ms: 2.4,
              cpu_usage: 35,
              memory_usage: 55,
            },
          ],
        },
      },
      {
        event_uid: 'evt-alpha-inc-1',
        event_type: 'incident_event',
        occurred_at_utc: nowUtc,
        payload: {
          asset_uid: 'uid-alpha-gw',
          asset_name: 'ERP-ALPHA',
          asset_type: 'servidor',
          ip_address: '192.168.1.10',
          mac_address: 'AA:BB:CC:11:11:01',
          event_type: 'ping_loss',
          severity: 'critico',
          lost_at_utc: nowUtc,
          details: 'Falha simulada Alpha',
        },
      },
    ],
    '187.45.10.20',
  );
  assert.equal(batchA.ack_uids.length, 3);
  assert.equal(batchA.deduplicated_count, 0);

  // Cenário 9: Reenvio do MESMO lote deve deduplicar sem criar incidentes duplicados
  const replayA = processAgentSyncBatch(
    authA,
    [
      {
        event_uid: 'evt-alpha-inc-1',
        event_type: 'incident_event',
        occurred_at_utc: nowUtc,
        payload: {
          asset_uid: 'uid-alpha-gw',
          asset_name: 'ERP-ALPHA',
          asset_type: 'servidor',
          ip_address: '192.168.1.10',
          event_type: 'ping_loss',
          severity: 'critico',
          lost_at_utc: nowUtc,
          details: 'Falha simulada Alpha',
        },
      },
    ],
    '187.45.10.20',
  );
  assert.equal(replayA.deduplicated_count, 1);
  assert.equal(listCloudRemoteIncidents([cA.id]).length, 1);

  const batchB = processAgentSyncBatch(
    authB,
    [
      {
        event_uid: 'evt-beta-snap-1',
        event_type: 'assets_snapshot',
        occurred_at_utc: nowUtc,
        payload: {
          full_snapshot: true,
          assets: [
            {
              asset_uid: 'uid-beta-gw',
              mac_address: 'DD:EE:FF:22:22:02',
              name: 'SRV-BETA',
              asset_type: 'servidor',
              ip_address: '192.168.1.10',
              location: 'Filial Beta',
              status: 'offline',
              last_ping_ms: null,
              packet_loss_pct: 100,
            },
          ],
        },
      },
    ],
    '177.22.90.15',
  );
  assert.equal(batchB.ack_uids.length, 1);

  // Verifica que ambos equipamentos 192.168.1.10 coexistem sem colisão
  const allAssets = listCloudRemoteAssets('ALL');
  assert.equal(allAssets.length, 2);
  const alphaAsset = allAssets.find((a) => a.client_id === cA.id)!;
  const betaAsset = allAssets.find((a) => a.client_id === cB.id)!;
  assert.equal(alphaAsset.ip_address, '192.168.1.10');
  assert.equal(betaAsset.ip_address, '192.168.1.10');
  assert.equal(alphaAsset.mac_address, 'AA:BB:CC:11:11:01');
  assert.equal(betaAsset.mac_address, 'DD:EE:FF:22:22:02');
  assert.equal(alphaAsset.status, 'online');
  assert.equal(betaAsset.status, 'offline');

  // 6. Cenário 13: Isolamento multi-tenant obrigatório no backend
  const uAInfo = db
    .prepare(
      `INSERT INTO users (login_id, full_name, email, department, role, password_hash)
       VALUES ('op_alpha', 'Operador Alpha', 'alpha@teste.local', 'TI', 'operador', 'salt:hash')`,
    )
    .run();
  const uAId = Number(uAInfo.lastInsertRowid);
  setUserAuthorizedClients(uAId, [cA.id]);

  const scopeA = resolveTenantScope({
    id: uAId,
    login_id: 'op_alpha',
    full_name: 'Operador Alpha',
    email: 'alpha@teste.local',
    department: 'TI',
    role: 'operador',
    active: true,
    created_at: nowUtc,
    updated_at: nowUtc,
  });

  assert.deepEqual(scopeA, [cA.id]);
  assert.equal(getCloudClientById(cB.id, scopeA), null);
  assert.equal(listCloudInstallations(scopeA).length, 1);
  assert.equal(listCloudRemoteAssets(scopeA).length, 1);
  assert.equal(listCloudRemoteAssets(scopeA, { clientId: cB.id }).length, 0);
  assert.equal(getCloudRemoteAssetTelemetry(betaAsset.id, scopeA), null);
  assert.ok(getCloudRemoteAssetTelemetry(alphaAsset.id, scopeA));
  assert.equal(getCloudOverview(scopeA).summary.clients_total, 1);

  // 7. Rotação e Revogação de credencial (Cenário 11)
  const rotated = rotateAgentCredential(authA, '187.45.10.20');
  assert.equal(authenticateAgentToken(actA.data!.agent_token), null);
  assert.ok(authenticateAgentToken(rotated.agent_token));

  assert.equal(revokeCloudInstallation(authA.installation_id).revoked, true);
  assert.equal(authenticateAgentToken(rotated.agent_token), null);
});

test('Cenários 7, 8, 15: Fila offline persistente (sync_outbox) sobrevive a queda de internet e reinício do agente', () => {
  const uid1 = enqueueSyncEvent('incident_event', {
    asset_uid: 'uid-local-1',
    event_type: 'ping_loss',
    details: 'Sem internet durante incidente',
  });
  const uid2 = enqueueSyncEvent('telemetry_batch', {
    samples: [{ asset_uid: 'uid-local-1', ping_ms: 4.5 }],
  });

  assert.equal(getOutboxStats().pending, 2);

  // Simula início do envio seguido de queda/reinício brusco do serviço
  const claimed = claimPendingSyncBatch(10, true);
  assert.equal(claimed.length, 2);
  assert.equal(resetStuckSendingEvents(), 2);

  // Simula falha de internet com agendamento de retentativa (backoff)
  const claimedAgain = claimPendingSyncBatch(10, true);
  markOutboxEventsRetry(
    claimedAgain.map((r) => r.event_uid),
    'ENOTFOUND cloud.empresa.com.br',
  );
  assert.equal(getOutboxStats().pending, 2);

  // Retorno da internet: confirmação (ACK) limpa pendências
  const acked = markOutboxEventsAcked([uid1, uid2]);
  assert.equal(acked, 2);
  assert.equal(getOutboxStats().pending, 0);
});

test('LibreHardwareMonitor: parser de sensores, árvore Web Server e sincronização multi-tenant de hardware da instalação', () => {
  const snapshot = buildHostHardwareSnapshotFromProbe(
    {
      source: 'librehardwaremonitor_lib',
      lhm_version: '0.9.6.0',
      is_admin: true,
      collected_at_utc: new Date().toISOString(),
      hostname: 'CLI-WORKSTATION-01',
      hardware: [
        {
          name: 'Intel Core i7-13700',
          hardware_type: 'Cpu',
          identifier: '/intelcpu/0',
          parent: null,
          sensors: [
            { name: 'CPU Total', sensor_type: 'Load', identifier: '/cpu/load/0', value: 42.5, min: 5, max: 90 },
            { name: 'CPU Package', sensor_type: 'Temperature', identifier: '/cpu/temp/0', value: 58.3, min: 38, max: 77 },
            { name: 'Core #1', sensor_type: 'Clock', identifier: '/cpu/clock/1', value: 4200, min: 800, max: 5100 },
            { name: 'CPU Package', sensor_type: 'Power', identifier: '/cpu/pwr/0', value: 65.4, min: 15, max: 110 },
          ],
        },
        {
          name: 'NVIDIA GeForce RTX 4060',
          hardware_type: 'GpuNvidia',
          identifier: '/gpu-nvidia/0',
          parent: null,
          sensors: [
            { name: 'GPU Core', sensor_type: 'Load', identifier: '/gpu/load/0', value: 28, min: 0, max: 99 },
            { name: 'GPU Core', sensor_type: 'Temperature', identifier: '/gpu/temp/0', value: 51, min: 35, max: 74 },
            { name: 'GPU Memory Used', sensor_type: 'SmallData', identifier: '/gpu/mem/0', value: 2048, min: 500, max: 6000 },
            { name: 'GPU Memory Total', sensor_type: 'SmallData', identifier: '/gpu/mem/1', value: 8192, min: 8192, max: 8192 },
          ],
        },
      ],
    },
    {
      motherboardName: 'ASUS PRIME B760',
      motherboardManufacturer: 'ASUSTeK',
      disks: [{ mount: 'C:', label: 'Sistema', totalGb: 500, usedGb: 210, freeGb: 290, usedPct: 42 }],
      battery: null,
      fetchedAt: Date.now(),
    },
  );

  assert.equal(snapshot.source, 'librehardwaremonitor_lib');
  assert.equal(snapshot.cpu.load_pct, 42.5);
  assert.equal(snapshot.cpu.temperature_c, 58.3);
  assert.equal(snapshot.gpus.length, 1);
  assert.equal(snapshot.gpus[0].memory_used_mb, 2048);
  assert.equal(snapshot.motherboard.name, 'ASUS PRIME B760');
  assert.equal(snapshot.storage.length, 1);
  assert.equal(snapshot.sensor_count, 8);

  // Compatibilidade com árvore JSON nativa do Web Server LHM (porta 8085 /data.json)
  const webParsed = parseOfficialLhmWebTree({
    Children: [
      {
        Text: 'PC-TESTE',
        Children: [
          {
            Text: 'AMD Ryzen 7',
            ImageURL: 'images_icon/cpu.png',
            Children: [
              {
                Text: 'Temperatures',
                Children: [{ Text: 'Core (Tctl/Tdie)', Value: '61,5 °C', Min: '40,0 °C', Max: '80,0 °C' }],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(webParsed.source, 'librehardwaremonitor_http');
  assert.equal(webParsed.hardware?.[0].sensors[0].value, 61.5);

  // Sincroniza hardware da máquina cliente via heartbeat e valida isolamento multi-tenant
  const clientHw = createCloudClient({ nome: 'Cliente Hardware Teste' }).client!;
  const codeHw = createActivationCode({ clientId: clientHw.id, installationName: 'Estação CAD 01' }).result!;
  const actHw = activateRemoteAgent({ activationCode: codeHw.activation_code }).data!;
  const authHw = authenticateAgentToken(actHw.agent_token)!;

  processAgentHeartbeat(authHw, { agent_version: '2.0.0', host_hardware: snapshot }, '191.55.10.1');

  const allowed = getCloudInstallationHardware(authHw.installation_id, [clientHw.id]);
  assert.ok(allowed && allowed.hardware);
  assert.equal(allowed.hardware.cpu.name, 'Intel Core i7-13700');
  assert.equal(allowed.hardware.gpus[0].name, 'NVIDIA GeForce RTX 4060');

  // Outro tenant NÃO pode acessar hardware desta instalação
  const denied = getCloudInstallationHardware(authHw.installation_id, [999999]);
  assert.equal(denied, null);
});

test('NetPulse Cloud: bloqueia exclusão de cliente com ativos e permite excluir após apagar ativos', () => {
  const clientDel = createCloudClient({ nome: 'Cliente Para Exclusao Teste' }).client!;
  const codeDel = createActivationCode({
    clientId: clientDel.id,
    installationName: 'Unidade Matriz',
  }).result!;
  const actDel = activateRemoteAgent({ activationCode: codeDel.activation_code }).data!;
  const authDel = authenticateAgentToken(actDel.agent_token)!;

  processAgentSyncBatch(
    authDel,
    [
      {
        event_uid: 'evt-del-snap-1',
        event_type: 'assets_snapshot',
        occurred_at_utc: new Date().toISOString(),
        payload: {
          assets: [
            {
              asset_uid: 'del-srv-1',
              name: 'SRV-DELETE-01',
              asset_type: 'servidor',
              ip_address: '10.99.0.10',
              status: 'online',
            },
            {
              asset_uid: 'del-sw-1',
              name: 'SW-DELETE-01',
              asset_type: 'switch',
              ip_address: '10.99.0.11',
              status: 'online',
            },
          ],
        },
      },
    ],
    '200.10.20.30',
  );

  const clientAssets = listCloudRemoteAssets('ALL', { clientId: clientDel.id });
  assert.equal(clientAssets.length, 2);

  // 1. Tentar excluir cliente ainda com ativos deve ser bloqueado com 409
  const blocked = deleteCloudClient(clientDel.id);
  assert.equal(blocked.deleted, false);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.assets_count, 2);

  // 2. Excluir 1 ativo individualmente
  const delOne = deleteCloudRemoteAsset(clientAssets[0].id);
  assert.equal(delOne.deleted, true);
  assert.equal(listCloudRemoteAssets('ALL', { clientId: clientDel.id }).length, 1);

  // Ainda com 1 ativo, cliente continua bloqueado
  const stillBlocked = deleteCloudClient(clientDel.id);
  assert.equal(stillBlocked.deleted, false);
  assert.equal(stillBlocked.status, 409);

  // 3. Apagar todos os ativos restantes do cliente
  const cleared = deleteCloudClientAssets(clientDel.id);
  assert.equal(cleared.deleted_count, 1);
  assert.equal(listCloudRemoteAssets('ALL', { clientId: clientDel.id }).length, 0);

  // 4. Agora sem ativos, excluir cliente deve funcionar
  const removed = deleteCloudClient(clientDel.id);
  assert.equal(removed.deleted, true);
  assert.equal(getCloudClientById(clientDel.id, 'ALL'), null);
});
