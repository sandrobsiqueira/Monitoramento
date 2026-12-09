import crypto from 'crypto';
import type {
  AssetStatus,
  AssetType,
  CloudActivationCode,
  CloudActivationCodeCreatedResponse,
  CloudClient,
  CloudClientPayload,
  CloudClientStatus,
  CloudInstallation,
  CloudInstallationStatus,
  CloudOverviewResponse,
  CloudRemoteAsset,
  CloudRemoteIncident,
  CloudRemoteTelemetryPoint,
  HostHardwareSnapshot,
  SnmpRuntimeStatus,
  TelemetrySource,
  TunnelProvider,
  UserRecord,
} from '../../types/models';
import { recordAuditLog, type AuditContext } from '../auditService';
import {
  generateActivationCode,
  generateAgentToken,
  hashOpaqueSecret,
  normalizeActivationCode,
} from '../cryptoSecrets';
import { db } from '../db';

export type TenantScope = 'ALL' | number[];

export interface AuthenticatedAgentContext {
  installation_id: number;
  installation_uid: string;
  installation_name: string;
  client_id: number;
  client_name: string;
  agent_id: string;
  credential_id: number;
}

export interface SyncEventEnvelope {
  event_uid: string;
  event_type: 'heartbeat' | 'assets_snapshot' | 'telemetry_batch' | 'incident_event';
  occurred_at_utc: string;
  payload: Record<string, unknown>;
}

const INSTALLATION_OFFLINE_THRESHOLD_MS = 120_000; // 2 minutos sem contato = offline
const VALID_CLIENT_STATUSES: CloudClientStatus[] = ['ativo', 'inativo', 'suspenso'];
const VALID_ASSET_TYPES: AssetType[] = ['servidor', 'switch', 'periferico'];
const VALID_ASSET_STATUSES: AssetStatus[] = ['online', 'alerta', 'offline'];
const VALID_SNMP_STATUSES: SnmpRuntimeStatus[] = ['inativo', 'ok', 'erro'];
const VALID_TELEM_SOURCES: TelemetrySource[] = ['snmp', 'local', 'agente', 'ping'];

export function resolveTenantScope(user: UserRecord): TenantScope {
  if (user.role === 'admin') {
    return 'ALL';
  }
  const rows = db
    .prepare('SELECT client_id FROM cloud_user_clients WHERE user_id = ?')
    .all(user.id) as Array<{ client_id: number }>;
  return rows.map((r) => r.client_id);
}

function isClientAllowed(scope: TenantScope, clientId: number): boolean {
  if (scope === 'ALL') return true;
  return scope.includes(clientId);
}

function buildScopeFilterSql(
  scope: TenantScope,
  columnExpr: string,
): { sql: string; params: number[]; empty: boolean } {
  if (scope === 'ALL') {
    return { sql: '1 = 1', params: [], empty: false };
  }
  if (scope.length === 0) {
    return { sql: '1 = 0', params: [], empty: true };
  }
  const placeholders = scope.map(() => '?').join(', ');
  return {
    sql: `${columnExpr} IN (${placeholders})`,
    params: [...scope],
    empty: false,
  };
}

function computeEffectiveInstallationStatus(
  storedStatus: string,
  lastContactAt: string | null,
  revokedAt: string | null,
): CloudInstallationStatus {
  if (revokedAt || storedStatus === 'revogada') return 'revogada';
  if (!lastContactAt) return storedStatus === 'pendente' ? 'pendente' : 'offline';
  const lastMs = Date.parse(lastContactAt);
  if (!Number.isFinite(lastMs)) return 'offline';
  return Date.now() - lastMs <= INSTALLATION_OFFLINE_THRESHOLD_MS ? 'online' : 'offline';
}

function safeNum(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Number(n.toFixed(2));
}

function safeInt(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Math.trunc(Number(val));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

// ============================================================
// CLIENTES (MULTI-TENANT)
// ============================================================

interface RawClientRow {
  id: number;
  client_uid: string;
  nome: string;
  documento_ref: string;
  status: CloudClientStatus;
  observacoes: string;
  created_at: string;
  updated_at: string;
  installations_count?: number;
  assets_count?: number;
  offline_assets_count?: number;
}

function mapClientRow(row: RawClientRow): CloudClient {
  // Calcula instalações online reais usando threshold de último contato
  const instRows = db
    .prepare(
      'SELECT status, last_contact_at, revoked_at FROM cloud_installations WHERE client_id = ?',
    )
    .all(row.id) as Array<{
    status: string;
    last_contact_at: string | null;
    revoked_at: string | null;
  }>;

  let onlineInst = 0;
  for (const inst of instRows) {
    if (computeEffectiveInstallationStatus(inst.status, inst.last_contact_at, inst.revoked_at) === 'online') {
      onlineInst += 1;
    }
  }

  return {
    id: row.id,
    client_uid: row.client_uid,
    nome: row.nome,
    documento_ref: row.documento_ref,
    status: row.status,
    observacoes: row.observacoes,
    installations_count: instRows.length,
    online_installations_count: onlineInst,
    assets_count: Number(row.assets_count ?? 0),
    offline_assets_count: Number(row.offline_assets_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listCloudClients(scope: TenantScope): CloudClient[] {
  const filter = buildScopeFilterSql(scope, 'c.id');
  if (filter.empty) return [];

  const rows = db
    .prepare(
      `SELECT c.*,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.client_id = c.id) AS assets_count,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.client_id = c.id AND ra.status = 'offline') AS offline_assets_count
       FROM cloud_clients c
       WHERE ${filter.sql}
       ORDER BY c.nome COLLATE NOCASE ASC`,
    )
    .all(...filter.params) as RawClientRow[];

  return rows.map(mapClientRow);
}

export function getCloudClientById(id: number, scope: TenantScope): CloudClient | null {
  if (!isClientAllowed(scope, id)) return null;
  const row = db
    .prepare(
      `SELECT c.*,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.client_id = c.id) AS assets_count,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.client_id = c.id AND ra.status = 'offline') AS offline_assets_count
       FROM cloud_clients c
       WHERE c.id = ?`,
    )
    .get(id) as RawClientRow | undefined;
  return row ? mapClientRow(row) : null;
}

export function createCloudClient(
  payload: CloudClientPayload,
  auditContext?: AuditContext,
): { client?: CloudClient; error?: string; status?: number } {
  const nome = (payload.nome ?? '').trim();
  if (nome.length < 2 || nome.length > 100) {
    return { error: 'Informe o nome do cliente (entre 2 e 100 caracteres).', status: 400 };
  }
  const documentoRef = (payload.documento_ref ?? '').trim().slice(0, 64);
  const observacoes = (payload.observacoes ?? '').trim().slice(0, 500);
  const status: CloudClientStatus =
    payload.status && VALID_CLIENT_STATUSES.includes(payload.status) ? payload.status : 'ativo';

  const dup = db
    .prepare('SELECT id FROM cloud_clients WHERE nome = ? COLLATE NOCASE')
    .get(nome) as { id: number } | undefined;
  if (dup) {
    return { error: `Já existe um cliente cadastrado com o nome "${nome}".`, status: 409 };
  }

  const nowIso = new Date().toISOString();
  const uid = crypto.randomUUID();
  const info = db
    .prepare(
      `INSERT INTO cloud_clients (client_uid, nome, documento_ref, status, observacoes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(uid, nome, documentoRef, status, observacoes, nowIso, nowIso);

  const created = getCloudClientById(Number(info.lastInsertRowid), 'ALL')!;
  recordAuditLog({
    context: auditContext,
    entidade: 'CloudCliente',
    entidade_id: created.id,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: {
      id: created.id,
      client_uid: created.client_uid,
      nome: created.nome,
      status: created.status,
    },
  });

  return { client: created, status: 201 };
}

export function updateCloudClient(
  id: number,
  payload: Partial<CloudClientPayload>,
  auditContext?: AuditContext,
): { client?: CloudClient; error?: string; status?: number } {
  const existing = getCloudClientById(id, 'ALL');
  if (!existing) {
    return { error: 'Cliente não encontrado.', status: 404 };
  }

  const nome = payload.nome !== undefined ? payload.nome.trim() : existing.nome;
  if (nome.length < 2 || nome.length > 100) {
    return { error: 'Informe o nome do cliente (entre 2 e 100 caracteres).', status: 400 };
  }
  const dup = db
    .prepare('SELECT id FROM cloud_clients WHERE nome = ? COLLATE NOCASE AND id != ?')
    .get(nome, id) as { id: number } | undefined;
  if (dup) {
    return { error: `Já existe outro cliente com o nome "${nome}".`, status: 409 };
  }

  const documentoRef =
    payload.documento_ref !== undefined
      ? payload.documento_ref.trim().slice(0, 64)
      : existing.documento_ref;
  const observacoes =
    payload.observacoes !== undefined
      ? payload.observacoes.trim().slice(0, 500)
      : existing.observacoes;
  const status: CloudClientStatus =
    payload.status && VALID_CLIENT_STATUSES.includes(payload.status)
      ? payload.status
      : existing.status;

  db.prepare(
    `UPDATE cloud_clients
     SET nome = ?, documento_ref = ?, status = ?, observacoes = ?, updated_at = ?
     WHERE id = ?`,
  ).run(nome, documentoRef, status, observacoes, new Date().toISOString(), id);

  const updated = getCloudClientById(id, 'ALL')!;
  recordAuditLog({
    context: auditContext,
    entidade: 'CloudCliente',
    entidade_id: id,
    acao: 'UPDATE',
    dados_anteriores: { nome: existing.nome, status: existing.status },
    dados_novos: { nome: updated.nome, status: updated.status },
  });

  return { client: updated, status: 200 };
}

export function deleteCloudRemoteAsset(
  remoteAssetId: number,
  auditContext?: AuditContext,
): { deleted: boolean; client_id?: number; error?: string; status?: number } {
  const row = db
    .prepare(
      `SELECT ra.id, ra.client_id, ra.installation_id, ra.name, ra.ip_address, c.nome AS client_name
       FROM cloud_remote_assets ra
       INNER JOIN cloud_clients c ON c.id = ra.client_id
       WHERE ra.id = ?`,
    )
    .get(remoteAssetId) as
    | {
        id: number;
        client_id: number;
        installation_id: number;
        name: string;
        ip_address: string;
        client_name: string;
      }
    | undefined;

  if (!row) {
    return { deleted: false, error: 'Equipamento remoto não encontrado.', status: 404 };
  }

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM cloud_remote_telemetry WHERE remote_asset_id = ?').run(remoteAssetId);
    db.prepare('UPDATE cloud_remote_incidents SET remote_asset_id = NULL WHERE remote_asset_id = ?').run(
      remoteAssetId,
    );
    db.prepare('DELETE FROM cloud_remote_assets WHERE id = ?').run(remoteAssetId);
  });
  tx();

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudAtivoRemoto',
    entidade_id: row.id,
    acao: 'DELETE',
    dados_anteriores: {
      id: row.id,
      client_id: row.client_id,
      client_name: row.client_name,
      installation_id: row.installation_id,
      name: row.name,
      ip_address: row.ip_address,
    },
    dados_novos: null,
  });

  return { deleted: true, client_id: row.client_id, status: 200 };
}

export function deleteCloudClientAssets(
  clientId: number,
  auditContext?: AuditContext,
): { deleted_count: number; client?: CloudClient; error?: string; status?: number } {
  const existing = getCloudClientById(clientId, 'ALL');
  if (!existing) {
    return { deleted_count: 0, error: 'Cliente não encontrado.', status: 404 };
  }

  const countRow = db
    .prepare('SELECT COUNT(*) AS count FROM cloud_remote_assets WHERE client_id = ?')
    .get(clientId) as { count: number };
  const deletedCount = Number(countRow?.count ?? 0);

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM cloud_remote_telemetry WHERE client_id = ?').run(clientId);
    db.prepare('UPDATE cloud_remote_incidents SET remote_asset_id = NULL WHERE client_id = ?').run(
      clientId,
    );
    db.prepare('DELETE FROM cloud_remote_assets WHERE client_id = ?').run(clientId);
  });
  tx();

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudClienteAtivos',
    entidade_id: clientId,
    acao: 'DELETE',
    dados_anteriores: {
      client_id: clientId,
      client_name: existing.nome,
      deleted_assets_count: deletedCount,
    },
    dados_novos: { remaining_assets_count: 0 },
  });

  const refreshed = getCloudClientById(clientId, 'ALL')!;
  return { deleted_count: deletedCount, client: refreshed, status: 200 };
}

export function deleteCloudInstallation(
  installationId: number,
  auditContext?: AuditContext,
): { deleted: boolean; error?: string; status?: number } {
  const row = db
    .prepare(
      `SELECT i.id, i.client_id, i.nome, i.agent_id, c.nome AS client_name
       FROM cloud_installations i
       INNER JOIN cloud_clients c ON c.id = i.client_id
       WHERE i.id = ?`,
    )
    .get(installationId) as
    | { id: number; client_id: number; nome: string; agent_id: string; client_name: string }
    | undefined;

  if (!row) {
    return { deleted: false, error: 'Instalação não encontrada.', status: 404 };
  }

  const assetsCount = Number(
    (
      db
        .prepare('SELECT COUNT(*) AS count FROM cloud_remote_assets WHERE installation_id = ?')
        .get(installationId) as { count: number }
    )?.count ?? 0,
  );
  if (assetsCount > 0) {
    return {
      deleted: false,
      error: `A instalação "${row.nome}" ainda possui ${assetsCount} ativo(s) remoto(s). Apague os ativos antes de excluir a instalação.`,
      status: 409,
    };
  }

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM cloud_remote_incidents WHERE installation_id = ?').run(installationId);
    db.prepare('DELETE FROM cloud_sync_receipts WHERE installation_id = ?').run(installationId);
    db.prepare('DELETE FROM cloud_agent_credentials WHERE installation_id = ?').run(installationId);
    db.prepare('DELETE FROM cloud_installations WHERE id = ?').run(installationId);
  });
  tx();

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudInstalacao',
    entidade_id: row.id,
    acao: 'DELETE',
    dados_anteriores: {
      id: row.id,
      client_id: row.client_id,
      client_name: row.client_name,
      nome: row.nome,
      agent_id: row.agent_id,
    },
    dados_novos: null,
  });

  return { deleted: true, status: 200 };
}

export function deleteCloudClient(
  clientId: number,
  auditContext?: AuditContext,
): { deleted: boolean; error?: string; status?: number; assets_count?: number } {
  const existing = getCloudClientById(clientId, 'ALL');
  if (!existing) {
    return { deleted: false, error: 'Cliente não encontrado.', status: 404 };
  }

  const assetsCount = Number(
    (
      db
        .prepare('SELECT COUNT(*) AS count FROM cloud_remote_assets WHERE client_id = ?')
        .get(clientId) as { count: number }
    )?.count ?? 0,
  );
  if (assetsCount > 0) {
    return {
      deleted: false,
      assets_count: assetsCount,
      error: `Não é possível excluir o cliente "${existing.nome}" pois ainda existem ${assetsCount} ativo(s) remoto(s) vinculado(s). Apague os ativos deste cliente primeiro.`,
      status: 409,
    };
  }

  const tx = db.transaction(() => {
    const instIds = (
      db.prepare('SELECT id FROM cloud_installations WHERE client_id = ?').all(clientId) as Array<{
        id: number;
      }>
    ).map((r) => r.id);

    for (const instId of instIds) {
      db.prepare('DELETE FROM cloud_sync_receipts WHERE installation_id = ?').run(instId);
      db.prepare('DELETE FROM cloud_agent_credentials WHERE installation_id = ?').run(instId);
    }

    db.prepare('DELETE FROM cloud_remote_telemetry WHERE client_id = ?').run(clientId);
    db.prepare('DELETE FROM cloud_remote_incidents WHERE client_id = ?').run(clientId);
    db.prepare('DELETE FROM cloud_installations WHERE client_id = ?').run(clientId);
    db.prepare('DELETE FROM cloud_activation_codes WHERE client_id = ?').run(clientId);
    db.prepare('DELETE FROM cloud_user_clients WHERE client_id = ?').run(clientId);
    db.prepare('DELETE FROM cloud_clients WHERE id = ?').run(clientId);
  });
  tx();

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudCliente',
    entidade_id: existing.id,
    acao: 'DELETE',
    dados_anteriores: {
      id: existing.id,
      client_uid: existing.client_uid,
      nome: existing.nome,
      status: existing.status,
      installations_count: existing.installations_count,
    },
    dados_novos: null,
  });

  return { deleted: true, status: 200 };
}

export function getUserAuthorizedClientIds(userId: number): number[] {
  const rows = db
    .prepare('SELECT client_id FROM cloud_user_clients WHERE user_id = ? ORDER BY client_id ASC')
    .all(userId) as Array<{ client_id: number }>;
  return rows.map((r) => r.client_id);
}

export function setUserAuthorizedClients(
  userId: number,
  clientIds: number[],
  auditContext?: AuditContext,
): { client_ids: number[]; error?: string; status?: number } {
  const userExists = db.prepare('SELECT id FROM users WHERE id = ?').get(userId) as
    | { id: number }
    | undefined;
  if (!userExists) {
    return { client_ids: [], error: 'Usuário não encontrado.', status: 404 };
  }

  const uniqueIds = Array.from(
    new Set(clientIds.filter((n) => Number.isInteger(n) && n > 0)),
  );
  const prevIds = getUserAuthorizedClientIds(userId);

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM cloud_user_clients WHERE user_id = ?').run(userId);
    const ins = db.prepare(
      'INSERT OR IGNORE INTO cloud_user_clients (user_id, client_id, created_at) VALUES (?, ?, ?)',
    );
    const nowIso = new Date().toISOString();
    for (const cid of uniqueIds) {
      const exists = db.prepare('SELECT id FROM cloud_clients WHERE id = ?').get(cid);
      if (exists) {
        ins.run(userId, cid, nowIso);
      }
    }
  });
  tx();

  const updatedIds = getUserAuthorizedClientIds(userId);
  recordAuditLog({
    context: auditContext,
    entidade: 'CloudPermissaoTenant',
    entidade_id: userId,
    acao: 'UPDATE',
    dados_anteriores: { client_ids: prevIds },
    dados_novos: { client_ids: updatedIds },
  });

  return { client_ids: updatedIds, status: 200 };
}

// ============================================================
// CÓDIGOS DE ATIVAÇÃO TEMPORÁRIOS
// ============================================================

interface RawActivationCodeRow {
  id: number;
  client_id: number;
  client_name?: string;
  installation_name: string;
  code_prefix: string;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  used_by_installation_id: number | null;
  revoked_at: string | null;
  created_by_user_id: number | null;
  created_at: string;
}

function mapActivationCodeRow(row: RawActivationCodeRow): CloudActivationCode {
  let status: CloudActivationCode['status'] = 'ativo';
  if (row.revoked_at) status = 'revogado';
  else if (row.used_at) status = 'usado';
  else if (Date.parse(row.expires_at) < Date.now()) status = 'expirado';

  return {
    id: row.id,
    client_id: row.client_id,
    client_name: row.client_name,
    installation_name: row.installation_name,
    code_prefix: row.code_prefix,
    expires_at: row.expires_at,
    used_at: row.used_at,
    used_by_installation_id: row.used_by_installation_id,
    revoked_at: row.revoked_at,
    status,
    created_at: row.created_at,
  };
}

export function createActivationCode(params: {
  clientId: number;
  installationName?: string;
  expiresInHours?: number;
  createdByUserId?: number | null;
  auditContext?: AuditContext;
}): { result?: CloudActivationCodeCreatedResponse; error?: string; status?: number } {
  const client = db
    .prepare('SELECT id, nome, status FROM cloud_clients WHERE id = ?')
    .get(params.clientId) as { id: number; nome: string; status: string } | undefined;

  if (!client) {
    return { error: 'Cliente não encontrado.', status: 404 };
  }
  if (client.status !== 'ativo') {
    return {
      error: 'Não é possível gerar código de ativação para um cliente inativo ou suspenso.',
      status: 400,
    };
  }

  const hours = Math.max(1, Math.min(168, Math.round(Number(params.expiresInHours ?? 24))));
  const installationName = (params.installationName ?? '').trim().slice(0, 80);
  const { code, prefix, hash } = generateActivationCode();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + hours * 3_600_000).toISOString();

  const info = db
    .prepare(
      `INSERT INTO cloud_activation_codes (
         client_id, installation_name, code_prefix, code_hash, expires_at, created_by_user_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.clientId,
      installationName,
      prefix,
      hash,
      expiresAt,
      params.createdByUserId ?? null,
      nowIso,
    );

  const row = db
    .prepare(
      `SELECT ac.*, c.nome AS client_name
       FROM cloud_activation_codes ac
       JOIN cloud_clients c ON c.id = ac.client_id
       WHERE ac.id = ?`,
    )
    .get(Number(info.lastInsertRowid)) as RawActivationCodeRow;

  recordAuditLog({
    context: params.auditContext,
    entidade: 'CloudCodigoAtivacao',
    entidade_id: row.id,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: {
      client_id: params.clientId,
      client_name: client.nome,
      code_prefix: prefix,
      installation_name: installationName,
      expires_at: expiresAt,
    },
  });

  return {
    result: {
      activation_code: code,
      record: mapActivationCodeRow(row),
    },
    status: 201,
  };
}

export function listActivationCodes(scope: TenantScope, clientId?: number): CloudActivationCode[] {
  const filter = buildScopeFilterSql(scope, 'ac.client_id');
  if (filter.empty) return [];

  const conditions = [filter.sql];
  const params: number[] = [...filter.params];
  if (clientId && Number.isInteger(clientId) && clientId > 0) {
    if (!isClientAllowed(scope, clientId)) return [];
    conditions.push('ac.client_id = ?');
    params.push(clientId);
  }

  const rows = db
    .prepare(
      `SELECT ac.*, c.nome AS client_name
       FROM cloud_activation_codes ac
       JOIN cloud_clients c ON c.id = ac.client_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY ac.id DESC
       LIMIT 100`,
    )
    .all(...params) as RawActivationCodeRow[];

  return rows.map(mapActivationCodeRow);
}

export function revokeActivationCode(
  codeId: number,
  auditContext?: AuditContext,
): { revoked: boolean; error?: string; status?: number } {
  const existing = db
    .prepare('SELECT * FROM cloud_activation_codes WHERE id = ?')
    .get(codeId) as RawActivationCodeRow | undefined;
  if (!existing) {
    return { revoked: false, error: 'Código de ativação não encontrado.', status: 404 };
  }
  if (existing.used_at) {
    return { revoked: false, error: 'Este código já foi utilizado por uma instalação.', status: 409 };
  }
  if (existing.revoked_at) {
    return { revoked: true, status: 200 };
  }

  const nowIso = new Date().toISOString();
  db.prepare('UPDATE cloud_activation_codes SET revoked_at = ? WHERE id = ?').run(nowIso, codeId);

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudCodigoAtivacao',
    entidade_id: codeId,
    acao: 'UPDATE',
    dados_anteriores: { code_prefix: existing.code_prefix, revoked_at: null },
    dados_novos: { code_prefix: existing.code_prefix, revoked_at: nowIso },
  });

  return { revoked: true, status: 200 };
}

// ============================================================
// ATIVAÇÃO, AUTENTICAÇÃO E GESTÃO DE INSTALAÇÕES / AGENTES
// ============================================================

export function activateRemoteAgent(params: {
  activationCode: string;
  installationName?: string;
  hostname?: string;
  osInfo?: string;
  agentVersion?: string;
  sourceIp?: string | null;
}): {
  data?: {
    installation_uid: string;
    installation_name: string;
    client_name: string;
    agent_id: string;
    agent_token: string;
    sync_interval_sec: number;
    heartbeat_interval_sec: number;
    activated_at: string;
  };
  error?: string;
  status?: number;
} {
  const normalized = normalizeActivationCode(params.activationCode ?? '');
  if (!normalized || normalized.length < 8) {
    return { error: 'Código de ativação inválido.', status: 400 };
  }

  const codeHash = hashOpaqueSecret(normalized);
  const nowIso = new Date().toISOString();

  const tx = db.transaction(() => {
    const codeRow = db
      .prepare(
        `SELECT ac.*, c.nome AS client_name, c.status AS client_status
         FROM cloud_activation_codes ac
         JOIN cloud_clients c ON c.id = ac.client_id
         WHERE ac.code_hash = ?`,
      )
      .get(codeHash) as (RawActivationCodeRow & { client_status: string }) | undefined;

    if (!codeRow) {
      return { error: 'Código de ativação não encontrado ou inválido.', status: 401 };
    }
    if (codeRow.revoked_at) {
      return { error: 'Este código de ativação foi revogado pelo administrador.', status: 401 };
    }
    if (codeRow.used_at) {
      return { error: 'Este código de ativação já foi utilizado anteriormente.', status: 409 };
    }
    if (Date.parse(codeRow.expires_at) < Date.now()) {
      return { error: 'Código de ativação expirado. Solicite um novo código ao administrador.', status: 401 };
    }
    if (codeRow.client_status !== 'ativo') {
      return { error: 'O cliente vinculado a este código está inativo ou suspenso.', status: 403 };
    }

    const hostname = (params.hostname ?? '').trim().slice(0, 120);
    const osInfo = (params.osInfo ?? '').trim().slice(0, 120);
    const agentVersion = (params.agentVersion ?? '2.0.0').trim().slice(0, 32);
    const installationName =
      (params.installationName ?? '').trim().slice(0, 80) ||
      codeRow.installation_name ||
      hostname ||
      `Instalação ${codeRow.client_name}`;

    const installationUid = crypto.randomUUID();
    const agentId = `agt_${crypto.randomBytes(8).toString('hex')}`;
    const { token, prefix, hash } = generateAgentToken();

    const instInfo = db
      .prepare(
        `INSERT INTO cloud_installations (
           client_id, installation_uid, nome, agent_id, agent_version, hostname, os_info,
           status, activated_at, last_contact_at, last_source_ip, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?)`,
      )
      .run(
        codeRow.client_id,
        installationUid,
        installationName,
        agentId,
        agentVersion,
        hostname,
        osInfo,
        nowIso,
        nowIso,
        params.sourceIp ?? null,
        nowIso,
        nowIso,
      );

    const installationId = Number(instInfo.lastInsertRowid);

    db.prepare(
      `INSERT INTO cloud_agent_credentials (
         installation_id, token_prefix, token_hash, status, last_used_at, created_at
       ) VALUES (?, ?, ?, 'ativa', ?, ?)`,
    ).run(installationId, prefix, hash, nowIso, nowIso);

    db.prepare(
      `UPDATE cloud_activation_codes
       SET used_at = ?, used_by_installation_id = ?
       WHERE id = ?`,
    ).run(nowIso, installationId, codeRow.id);

    recordAuditLog({
      context: {
        usuario_nome: `agente (${agentId})`,
        ip_origem: params.sourceIp ?? null,
      },
      entidade: 'CloudInstalacao',
      entidade_id: installationId,
      acao: 'CREATE',
      dados_anteriores: null,
      dados_novos: {
        client_id: codeRow.client_id,
        client_name: codeRow.client_name,
        installation_uid: installationUid,
        nome: installationName,
        agent_id: agentId,
        agent_version: agentVersion,
        code_prefix: codeRow.code_prefix,
      },
    });

    return {
      status: 201,
      data: {
        installation_uid: installationUid,
        installation_name: installationName,
        client_name: codeRow.client_name ?? '',
        agent_id: agentId,
        agent_token: token,
        sync_interval_sec: 20,
        heartbeat_interval_sec: 30,
        activated_at: nowIso,
      },
    };
  });

  return tx();
}

export function authenticateAgentToken(rawToken: string): AuthenticatedAgentContext | null {
  const trimmed = rawToken.trim();
  if (!trimmed || !trimmed.startsWith('npa_')) return null;

  const tokenHash = hashOpaqueSecret(trimmed);
  const row = db
    .prepare(
      `SELECT cred.id AS credential_id,
              cred.status AS credential_status,
              inst.id AS installation_id,
              inst.installation_uid,
              inst.nome AS installation_name,
              inst.agent_id,
              inst.status AS installation_status,
              inst.revoked_at AS installation_revoked_at,
              c.id AS client_id,
              c.nome AS client_name,
              c.status AS client_status
       FROM cloud_agent_credentials cred
       JOIN cloud_installations inst ON inst.id = cred.installation_id
       JOIN cloud_clients c ON c.id = inst.client_id
       WHERE cred.token_hash = ?`,
    )
    .get(tokenHash) as
    | {
        credential_id: number;
        credential_status: string;
        installation_id: number;
        installation_uid: string;
        installation_name: string;
        agent_id: string;
        installation_status: string;
        installation_revoked_at: string | null;
        client_id: number;
        client_name: string;
        client_status: string;
      }
    | undefined;

  if (!row) return null;
  if (row.credential_status !== 'ativa') return null;
  if (row.installation_revoked_at || row.installation_status === 'revogada') return null;
  if (row.client_status !== 'ativo') return null;

  db.prepare('UPDATE cloud_agent_credentials SET last_used_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    row.credential_id,
  );

  return {
    installation_id: row.installation_id,
    installation_uid: row.installation_uid,
    installation_name: row.installation_name,
    client_id: row.client_id,
    client_name: row.client_name,
    agent_id: row.agent_id,
    credential_id: row.credential_id,
  };
}

export function rotateAgentCredential(
  agent: AuthenticatedAgentContext,
  sourceIp?: string | null,
): { agent_token: string; rotated_at: string } {
  const { token, prefix, hash } = generateAgentToken();
  const nowIso = new Date().toISOString();

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE cloud_agent_credentials
       SET status = 'rotacionada', revoked_at = ?
       WHERE installation_id = ? AND status = 'ativa'`,
    ).run(nowIso, agent.installation_id);

    db.prepare(
      `INSERT INTO cloud_agent_credentials (
         installation_id, token_prefix, token_hash, status, last_used_at, created_at
       ) VALUES (?, ?, ?, 'ativa', ?, ?)`,
    ).run(agent.installation_id, prefix, hash, nowIso, nowIso);
  });
  tx();

  recordAuditLog({
    context: {
      usuario_nome: `agente (${agent.agent_id})`,
      ip_origem: sourceIp ?? null,
    },
    entidade: 'CloudCredencialAgente',
    entidade_id: agent.installation_id,
    acao: 'UPDATE',
    dados_anteriores: { credential_id: agent.credential_id, status: 'ativa' },
    dados_novos: { token_prefix: prefix, status: 'ativa', motivo: 'Rotação de credencial' },
  });

  return { agent_token: token, rotated_at: nowIso };
}

interface RawInstallationRow {
  id: number;
  client_id: number;
  client_name: string;
  installation_uid: string;
  nome: string;
  agent_id: string;
  agent_version: string;
  hostname: string;
  os_info: string;
  status: string;
  activated_at: string;
  last_contact_at: string | null;
  last_source_ip: string | null;
  revoked_at: string | null;
  tunnel_provider: TunnelProvider;
  assets_count: number;
  online_assets_count: number;
  offline_assets_count: number;
  hardware_json?: string | null;
  hardware_updated_at?: string | null;
  created_at: string;
  updated_at: string;
}

function mapInstallationRow(row: RawInstallationRow): CloudInstallation {
  return {
    id: row.id,
    client_id: row.client_id,
    client_name: row.client_name,
    installation_uid: row.installation_uid,
    nome: row.nome,
    agent_id: row.agent_id,
    agent_version: row.agent_version,
    hostname: row.hostname,
    os_info: row.os_info,
    status: computeEffectiveInstallationStatus(row.status, row.last_contact_at, row.revoked_at),
    activated_at: row.activated_at,
    last_contact_at: row.last_contact_at,
    last_source_ip: row.last_source_ip,
    revoked_at: row.revoked_at,
    tunnel_provider: row.tunnel_provider || 'none',
    assets_count: Number(row.assets_count ?? 0),
    online_assets_count: Number(row.online_assets_count ?? 0),
    offline_assets_count: Number(row.offline_assets_count ?? 0),
    has_hardware_telemetry: Boolean(row.hardware_json && row.hardware_json.length > 2),
    hardware_updated_at: row.hardware_updated_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listCloudInstallations(
  scope: TenantScope,
  clientId?: number,
): CloudInstallation[] {
  const filter = buildScopeFilterSql(scope, 'inst.client_id');
  if (filter.empty) return [];

  const conditions = [filter.sql];
  const params: number[] = [...filter.params];
  if (clientId && Number.isInteger(clientId) && clientId > 0) {
    if (!isClientAllowed(scope, clientId)) return [];
    conditions.push('inst.client_id = ?');
    params.push(clientId);
  }

  const rows = db
    .prepare(
      `SELECT inst.*,
              c.nome AS client_name,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.installation_id = inst.id) AS assets_count,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.installation_id = inst.id AND ra.status = 'online') AS online_assets_count,
              (SELECT COUNT(*) FROM cloud_remote_assets ra WHERE ra.installation_id = inst.id AND ra.status = 'offline') AS offline_assets_count
       FROM cloud_installations inst
       JOIN cloud_clients c ON c.id = inst.client_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY inst.id DESC`,
    )
    .all(...params) as RawInstallationRow[];

  return rows.map(mapInstallationRow);
}

export function revokeCloudInstallation(
  installationId: number,
  auditContext?: AuditContext,
): { revoked: boolean; error?: string; status?: number } {
  const existing = db
    .prepare('SELECT id, client_id, nome, agent_id, status FROM cloud_installations WHERE id = ?')
    .get(installationId) as
    | { id: number; client_id: number; nome: string; agent_id: string; status: string }
    | undefined;
  if (!existing) {
    return { revoked: false, error: 'Instalação não encontrada.', status: 404 };
  }

  const nowIso = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE cloud_installations
       SET status = 'revogada', revoked_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, nowIso, installationId);

    db.prepare(
      `UPDATE cloud_agent_credentials
       SET status = 'revogada', revoked_at = ?
       WHERE installation_id = ? AND status = 'ativa'`,
    ).run(nowIso, installationId);
  });
  tx();

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudInstalacao',
    entidade_id: installationId,
    acao: 'UPDATE',
    dados_anteriores: { nome: existing.nome, agent_id: existing.agent_id, status: existing.status },
    dados_novos: { nome: existing.nome, agent_id: existing.agent_id, status: 'revogada', revoked_at: nowIso },
  });

  return { revoked: true, status: 200 };
}

export function updateCloudInstallationName(
  installationId: number,
  nome: string,
  auditContext?: AuditContext,
): { installation?: CloudInstallation; error?: string; status?: number } {
  const trimmed = nome.trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    return { error: 'Informe um nome de instalação entre 2 e 80 caracteres.', status: 400 };
  }
  const existing = db
    .prepare('SELECT id, nome FROM cloud_installations WHERE id = ?')
    .get(installationId) as { id: number; nome: string } | undefined;
  if (!existing) {
    return { error: 'Instalação não encontrada.', status: 404 };
  }

  db.prepare('UPDATE cloud_installations SET nome = ?, updated_at = ? WHERE id = ?').run(
    trimmed,
    new Date().toISOString(),
    installationId,
  );

  recordAuditLog({
    context: auditContext,
    entidade: 'CloudInstalacao',
    entidade_id: installationId,
    acao: 'UPDATE',
    dados_anteriores: { nome: existing.nome },
    dados_novos: { nome: trimmed },
  });

  const all = listCloudInstallations('ALL');
  const updated = all.find((i) => i.id === installationId)!;
  return { installation: updated, status: 200 };
}

// ============================================================
// INGESTÃO DE HEARTBEAT E SINCRONIZAÇÃO IDEMPOTENTE (CGNAT SAFE)
// ============================================================

export function processAgentHeartbeat(
  agent: AuthenticatedAgentContext,
  body: Record<string, unknown>,
  sourceIp?: string | null,
): { ok: true; server_time_utc: string; recommended_sync_interval_sec: number } {
  const nowIso = new Date().toISOString();
  const agentVersion =
    typeof body.agent_version === 'string' && body.agent_version.trim()
      ? body.agent_version.trim().slice(0, 32)
      : null;
  const hostname =
    typeof body.hostname === 'string' && body.hostname.trim()
      ? body.hostname.trim().slice(0, 120)
      : null;
  const osInfo =
    typeof body.os_info === 'string' && body.os_info.trim()
      ? body.os_info.trim().slice(0, 120)
      : null;

  let hardwareJson: string | null = null;
  if (body.host_hardware && typeof body.host_hardware === 'object') {
    try {
      const serialized = JSON.stringify(body.host_hardware);
      // Limite seguro de 512 KB por snapshot completo de sensores
      if (serialized.length <= 512 * 1024) {
        hardwareJson = serialized;
      }
    } catch {
      hardwareJson = null;
    }
  }

  db.prepare(
    `UPDATE cloud_installations
     SET status = 'online',
         last_contact_at = ?,
         last_source_ip = COALESCE(?, last_source_ip),
         agent_version = COALESCE(?, agent_version),
         hostname = COALESCE(?, hostname),
         os_info = COALESCE(?, os_info),
         hardware_json = COALESCE(?, hardware_json),
         hardware_updated_at = CASE WHEN ? IS NOT NULL THEN ? ELSE hardware_updated_at END,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nowIso,
    sourceIp ?? null,
    agentVersion,
    hostname,
    osInfo,
    hardwareJson,
    hardwareJson,
    nowIso,
    nowIso,
    agent.installation_id,
  );

  return {
    ok: true,
    server_time_utc: nowIso,
    recommended_sync_interval_sec: 20,
  };
}

export function getCloudInstallationHardware(
  installationId: number,
  scope: TenantScope,
): {
  installation: { id: number; nome: string; client_id: number; client_name: string; agent_version: string };
  hardware: HostHardwareSnapshot | null;
  updated_at: string | null;
} | null {
  const scopeFilter = buildScopeFilterSql(scope, 'inst.client_id');
  if (scopeFilter.empty) return null;

  const row = db
    .prepare(
      `SELECT inst.id, inst.nome, inst.client_id, inst.agent_version,
              inst.hardware_json, inst.hardware_updated_at, c.nome AS client_name
       FROM cloud_installations inst
       JOIN cloud_clients c ON c.id = inst.client_id
       WHERE inst.id = ? AND ${scopeFilter.sql}`,
    )
    .get(installationId, ...scopeFilter.params) as
    | {
        id: number;
        nome: string;
        client_id: number;
        client_name: string;
        agent_version: string;
        hardware_json: string | null;
        hardware_updated_at: string | null;
      }
    | undefined;

  if (!row) return null;

  let hardware: HostHardwareSnapshot | null = null;
  if (row.hardware_json) {
    try {
      hardware = JSON.parse(row.hardware_json) as HostHardwareSnapshot;
    } catch {
      hardware = null;
    }
  }

  return {
    installation: {
      id: row.id,
      nome: row.nome,
      client_id: row.client_id,
      client_name: row.client_name,
      agent_version: row.agent_version,
    },
    hardware,
    updated_at: row.hardware_updated_at ?? null,
  };
}

function upsertRemoteAsset(
  agent: AuthenticatedAgentContext,
  raw: Record<string, unknown>,
  nowIso: string,
): number | null {
  const assetUid = String(raw.asset_uid ?? '').trim().slice(0, 80);
  const name = String(raw.name ?? '').trim().slice(0, 120);
  const ipAddress = String(raw.ip_address ?? '').trim().slice(0, 120);
  if (!assetUid || !name || !ipAddress) return null;

  const macRaw = typeof raw.mac_address === 'string' ? raw.mac_address.trim().toUpperCase() : null;
  const macAddress = macRaw && macRaw.length <= 24 ? macRaw : null;
  const assetType: AssetType = VALID_ASSET_TYPES.includes(raw.asset_type as AssetType)
    ? (raw.asset_type as AssetType)
    : 'servidor';
  const status: AssetStatus = VALID_ASSET_STATUSES.includes(raw.status as AssetStatus)
    ? (raw.status as AssetStatus)
    : 'online';
  const snmpStatus: SnmpRuntimeStatus = VALID_SNMP_STATUSES.includes(
    raw.snmp_status as SnmpRuntimeStatus,
  )
    ? (raw.snmp_status as SnmpRuntimeStatus)
    : 'inativo';
  const telemetrySource: TelemetrySource = VALID_TELEM_SOURCES.includes(
    raw.telemetry_source as TelemetrySource,
  )
    ? (raw.telemetry_source as TelemetrySource)
    : 'ping';

  // Nunca persiste comunidades SNMP nem senhas mesmo se um cliente modificado tentar enviar
  const location = String(raw.location ?? '').trim().slice(0, 140);
  const fabricante = String(raw.fabricante ?? '').trim().slice(0, 100);
  const modelo = String(raw.modelo ?? '').trim().slice(0, 120);
  const firmware =
    typeof raw.firmware === 'string' && raw.firmware.trim()
      ? raw.firmware.trim().slice(0, 100)
      : null;
  const grupoNome =
    typeof raw.grupo_nome === 'string' && raw.grupo_nome.trim()
      ? raw.grupo_nome.trim().slice(0, 60)
      : null;
  const grupoCor =
    typeof raw.grupo_cor === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.grupo_cor.trim())
      ? raw.grupo_cor.trim().toLowerCase()
      : null;
  const grupoIcone =
    typeof raw.grupo_icone === 'string' && raw.grupo_icone.trim()
      ? raw.grupo_icone.trim().slice(0, 32)
      : null;
  const snmpSysDescr =
    typeof raw.snmp_sys_descr === 'string' && raw.snmp_sys_descr.trim()
      ? raw.snmp_sys_descr.trim().slice(0, 240)
      : null;
  const lastCheckedAt =
    typeof raw.last_checked_at === 'string' && raw.last_checked_at.trim()
      ? raw.last_checked_at.trim()
      : nowIso;

  db.prepare(
    `INSERT INTO cloud_remote_assets (
       client_id, installation_id, asset_uid, mac_address, name, asset_type, ip_address,
       location, fabricante, modelo, firmware, grupo_nome, grupo_cor, grupo_icone,
       status, monitoring_enabled, last_ping_ms, packet_loss_pct, cpu_usage, memory_usage,
       temperature_c, network_rx_mbps, network_tx_mbps, uptime_sec, snmp_status,
       snmp_sys_descr, telemetry_source, last_checked_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(installation_id, asset_uid) DO UPDATE SET
       mac_address = COALESCE(excluded.mac_address, cloud_remote_assets.mac_address),
       name = excluded.name,
       asset_type = excluded.asset_type,
       ip_address = excluded.ip_address,
       location = excluded.location,
       fabricante = CASE WHEN excluded.fabricante != '' THEN excluded.fabricante ELSE cloud_remote_assets.fabricante END,
       modelo = CASE WHEN excluded.modelo != '' THEN excluded.modelo ELSE cloud_remote_assets.modelo END,
       firmware = COALESCE(excluded.firmware, cloud_remote_assets.firmware),
       grupo_nome = excluded.grupo_nome,
       grupo_cor = excluded.grupo_cor,
       grupo_icone = excluded.grupo_icone,
       status = excluded.status,
       monitoring_enabled = excluded.monitoring_enabled,
       last_ping_ms = excluded.last_ping_ms,
       packet_loss_pct = excluded.packet_loss_pct,
       cpu_usage = excluded.cpu_usage,
       memory_usage = excluded.memory_usage,
       temperature_c = excluded.temperature_c,
       network_rx_mbps = excluded.network_rx_mbps,
       network_tx_mbps = excluded.network_tx_mbps,
       uptime_sec = COALESCE(excluded.uptime_sec, cloud_remote_assets.uptime_sec),
       snmp_status = excluded.snmp_status,
       snmp_sys_descr = COALESCE(excluded.snmp_sys_descr, cloud_remote_assets.snmp_sys_descr),
       telemetry_source = excluded.telemetry_source,
       last_checked_at = excluded.last_checked_at,
       updated_at = excluded.updated_at`,
  ).run(
    agent.client_id,
    agent.installation_id,
    assetUid,
    macAddress,
    name,
    assetType,
    ipAddress,
    location,
    fabricante,
    modelo,
    firmware,
    grupoNome,
    grupoCor,
    grupoIcone,
    status,
    raw.monitoring_enabled === false ? 0 : 1,
    safeNum(raw.last_ping_ms, 0, 60_000),
    safeNum(raw.packet_loss_pct, 0, 100) ?? 0,
    safeNum(raw.cpu_usage, 0, 100),
    safeNum(raw.memory_usage, 0, 100),
    safeNum(raw.temperature_c, 0, 150),
    safeNum(raw.network_rx_mbps, 0, 1_000_000),
    safeNum(raw.network_tx_mbps, 0, 1_000_000),
    safeInt(raw.uptime_sec, 0, 10_000_000_000),
    snmpStatus,
    snmpSysDescr,
    telemetrySource,
    lastCheckedAt,
    nowIso,
  );

  const row = db
    .prepare(
      'SELECT id FROM cloud_remote_assets WHERE installation_id = ? AND asset_uid = ?',
    )
    .get(agent.installation_id, assetUid) as { id: number } | undefined;

  return row?.id ?? null;
}

export function processAgentSyncBatch(
  agent: AuthenticatedAgentContext,
  events: SyncEventEnvelope[],
  sourceIp?: string | null,
): {
  ack_uids: string[];
  deduplicated_count: number;
  rejected: Array<{ event_uid: string; reason: string }>;
  server_time_utc: string;
  recommended_sync_interval_sec: number;
} {
  const nowIso = new Date().toISOString();
  const ackUids: string[] = [];
  const rejected: Array<{ event_uid: string; reason: string }> = [];
  let deduplicatedCount = 0;

  const checkReceipt = db.prepare(
    'SELECT 1 FROM cloud_sync_receipts WHERE installation_id = ? AND event_uid = ?',
  );
  const insertReceipt = db.prepare(
    'INSERT OR IGNORE INTO cloud_sync_receipts (installation_id, event_uid, received_at_utc) VALUES (?, ?, ?)',
  );
  const findAssetId = db.prepare(
    'SELECT id FROM cloud_remote_assets WHERE installation_id = ? AND asset_uid = ?',
  );

  const tx = db.transaction(() => {
    for (const evt of events) {
      const eventUid = String(evt?.event_uid ?? '').trim();
      if (!eventUid || eventUid.length > 96) {
        rejected.push({ event_uid: eventUid || '(vazio)', reason: 'event_uid inválido.' });
        continue;
      }

      // Controle de duplicidade / idempotência
      if (checkReceipt.get(agent.installation_id, eventUid)) {
        deduplicatedCount += 1;
        ackUids.push(eventUid);
        continue;
      }

      const payload =
        evt.payload && typeof evt.payload === 'object' ? evt.payload : {};

      if (evt.event_type === 'heartbeat') {
        processAgentHeartbeat(agent, payload, sourceIp);
      } else if (evt.event_type === 'assets_snapshot') {
        const assetsList = Array.isArray(payload.assets) ? payload.assets : [];
        const presentUids: string[] = [];
        for (const item of assetsList) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            const uid = String(rec.asset_uid ?? '').trim();
            if (uid) presentUids.push(uid);
            upsertRemoteAsset(agent, rec, nowIso);
          }
        }
        // Se for snapshot completo, remove apenas ativos deletados desta instalação
        if (payload.full_snapshot === true && presentUids.length > 0) {
          const placeholders = presentUids.map(() => '?').join(', ');
          db.prepare(
            `DELETE FROM cloud_remote_assets
             WHERE installation_id = ? AND asset_uid NOT IN (${placeholders})`,
          ).run(agent.installation_id, ...presentUids);
        } else if (payload.full_snapshot === true && presentUids.length === 0) {
          db.prepare('DELETE FROM cloud_remote_assets WHERE installation_id = ?').run(
            agent.installation_id,
          );
        }
      } else if (evt.event_type === 'telemetry_batch') {
        const samples = Array.isArray(payload.samples) ? payload.samples : [];
        const insertTelemetry = db.prepare(
          `INSERT INTO cloud_remote_telemetry (
             client_id, installation_id, remote_asset_id, collected_at_utc, status,
             ping_ms, packet_loss_pct, cpu_usage, memory_usage, temperature_c,
             network_rx_mbps, network_tx_mbps, uptime_sec
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        for (const s of samples) {
          if (!s || typeof s !== 'object') continue;
          const sample = s as Record<string, unknown>;
          const assetUid = String(sample.asset_uid ?? '').trim();
          if (!assetUid) continue;

          let remoteAssetId = (
            findAssetId.get(agent.installation_id, assetUid) as { id: number } | undefined
          )?.id;

          if (!remoteAssetId && sample.name && sample.ip_address) {
            remoteAssetId = upsertRemoteAsset(agent, sample, nowIso) ?? undefined;
          }
          if (!remoteAssetId) continue;

          const collectedAt =
            typeof sample.collected_at_utc === 'string' && sample.collected_at_utc.trim()
              ? sample.collected_at_utc.trim()
              : evt.occurred_at_utc || nowIso;
          const status: AssetStatus = VALID_ASSET_STATUSES.includes(sample.status as AssetStatus)
            ? (sample.status as AssetStatus)
            : 'online';

          insertTelemetry.run(
            agent.client_id,
            agent.installation_id,
            remoteAssetId,
            collectedAt,
            status,
            safeNum(sample.ping_ms, 0, 60_000),
            safeNum(sample.packet_loss_pct, 0, 100) ?? 0,
            safeNum(sample.cpu_usage, 0, 100),
            safeNum(sample.memory_usage, 0, 100),
            safeNum(sample.temperature_c, 0, 150),
            safeNum(sample.network_rx_mbps, 0, 1_000_000),
            safeNum(sample.network_tx_mbps, 0, 1_000_000),
            safeInt(sample.uptime_sec, 0, 10_000_000_000),
          );

          db.prepare(
            `UPDATE cloud_remote_assets
             SET status = ?,
                 last_ping_ms = ?,
                 packet_loss_pct = ?,
                 cpu_usage = ?,
                 memory_usage = ?,
                 temperature_c = ?,
                 network_rx_mbps = ?,
                 network_tx_mbps = ?,
                 uptime_sec = COALESCE(?, uptime_sec),
                 last_checked_at = ?,
                 updated_at = ?
             WHERE id = ?`,
          ).run(
            status,
            safeNum(sample.ping_ms, 0, 60_000),
            safeNum(sample.packet_loss_pct, 0, 100) ?? 0,
            safeNum(sample.cpu_usage, 0, 100),
            safeNum(sample.memory_usage, 0, 100),
            safeNum(sample.temperature_c, 0, 150),
            safeNum(sample.network_rx_mbps, 0, 1_000_000),
            safeNum(sample.network_tx_mbps, 0, 1_000_000),
            safeInt(sample.uptime_sec, 0, 10_000_000_000),
            collectedAt,
            nowIso,
            remoteAssetId,
          );
        }
      } else if (evt.event_type === 'incident_event') {
        const assetUid = String(payload.asset_uid ?? '').trim() || 'unknown';
        const assetName = String(payload.asset_name ?? 'Ativo').trim().slice(0, 120);
        const assetType: AssetType = VALID_ASSET_TYPES.includes(payload.asset_type as AssetType)
          ? (payload.asset_type as AssetType)
          : 'servidor';
        const ipAddress = String(payload.ip_address ?? '').trim().slice(0, 120);
        const macAddress =
          typeof payload.mac_address === 'string' && payload.mac_address.trim()
            ? payload.mac_address.trim().toUpperCase().slice(0, 24)
            : null;
        const eventType = ['ping_loss', 'recovery', 'threshold_alert', 'manual_test'].includes(
          String(payload.event_type ?? ''),
        )
          ? String(payload.event_type)
          : 'ping_loss';
        const severity = ['critico', 'alerta', 'info'].includes(String(payload.severity ?? ''))
          ? String(payload.severity)
          : 'alerta';
        const lostAt =
          typeof payload.lost_at_utc === 'string' && payload.lost_at_utc.trim()
            ? payload.lost_at_utc.trim()
            : evt.occurred_at_utc || nowIso;
        const recoveredAt =
          typeof payload.recovered_at_utc === 'string' && payload.recovered_at_utc.trim()
            ? payload.recovered_at_utc.trim()
            : null;
        const durationSec = safeInt(payload.duration_sec, 0, 100_000_000);
        const details = String(payload.details ?? '').trim().slice(0, 500);

        const remoteAssetId = (
          findAssetId.get(agent.installation_id, assetUid) as { id: number } | undefined
        )?.id ?? null;

        db.prepare(
          `INSERT OR IGNORE INTO cloud_remote_incidents (
             client_id, installation_id, remote_asset_id, event_uid, asset_uid, asset_name,
             asset_type, ip_address, mac_address, event_type, severity, lost_at_utc,
             recovered_at_utc, duration_sec, details, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          agent.client_id,
          agent.installation_id,
          remoteAssetId,
          eventUid,
          assetUid,
          assetName,
          assetType,
          ipAddress,
          macAddress,
          eventType,
          severity,
          lostAt,
          recoveredAt,
          durationSec,
          details,
          nowIso,
        );
      } else {
        rejected.push({ event_uid: eventUid, reason: `Tipo de evento não suportado: ${String(evt.event_type)}` });
        continue;
      }

      insertReceipt.run(agent.installation_id, eventUid, nowIso);
      ackUids.push(eventUid);
    }

    // Atualiza último contato e IP público observado pelo servidor
    db.prepare(
      `UPDATE cloud_installations
       SET status = 'online',
           last_contact_at = ?,
           last_source_ip = COALESCE(?, last_source_ip),
           updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, sourceIp ?? null, nowIso, agent.installation_id);
  });

  tx();

  return {
    ack_uids: ackUids,
    deduplicated_count: deduplicatedCount,
    rejected,
    server_time_utc: nowIso,
    recommended_sync_interval_sec: 20,
  };
}

// ============================================================
// CONSULTAS CONSOLIDADAS DO DASHBOARD CLOUD (MULTI-TENANT)
// ============================================================

export function getCloudOverview(scope: TenantScope): CloudOverviewResponse {
  const clients = listCloudClients(scope);
  const installations = listCloudInstallations(scope);

  const filter = buildScopeFilterSql(scope, 'client_id');
  let assetCounts = { total: 0, online: 0, alerta: 0, offline: 0 };
  let incidents24h = 0;

  if (!filter.empty) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'online' THEN 1 ELSE 0 END) AS online,
                SUM(CASE WHEN status = 'alerta' THEN 1 ELSE 0 END) AS alerta,
                SUM(CASE WHEN status = 'offline' THEN 1 ELSE 0 END) AS offline
         FROM cloud_remote_assets
         WHERE ${filter.sql}`,
      )
      .get(...filter.params) as {
      total: number;
      online: number | null;
      alerta: number | null;
      offline: number | null;
    };
    assetCounts = {
      total: Number(row.total ?? 0),
      online: Number(row.online ?? 0),
      alerta: Number(row.alerta ?? 0),
      offline: Number(row.offline ?? 0),
    };

    const since24h = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const incRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM cloud_remote_incidents
         WHERE ${filter.sql} AND lost_at_utc >= ? AND severity IN ('critico', 'alerta')`,
      )
      .get(...filter.params, since24h) as { count: number };
    incidents24h = Number(incRow.count ?? 0);
  }

  return {
    summary: {
      clients_total: clients.length,
      clients_active: clients.filter((c) => c.status === 'ativo').length,
      installations_total: installations.length,
      installations_online: installations.filter((i) => i.status === 'online').length,
      installations_offline: installations.filter((i) => i.status === 'offline').length,
      installations_revoked: installations.filter((i) => i.status === 'revogada').length,
      remote_assets_total: assetCounts.total,
      remote_assets_online: assetCounts.online,
      remote_assets_alerta: assetCounts.alerta,
      remote_assets_offline: assetCounts.offline,
      open_incidents_24h: incidents24h,
    },
    clients,
    server_time_utc: new Date().toISOString(),
  };
}

export function listCloudRemoteAssets(
  scope: TenantScope,
  filters: {
    clientId?: number;
    installationId?: number;
    grupo?: string;
    assetType?: string;
    status?: string;
    search?: string;
  } = {},
): CloudRemoteAsset[] {
  const scopeFilter = buildScopeFilterSql(scope, 'ra.client_id');
  if (scopeFilter.empty) return [];

  const conditions: string[] = [scopeFilter.sql];
  const params: Array<string | number> = [...scopeFilter.params];

  if (filters.clientId && Number.isInteger(filters.clientId) && filters.clientId > 0) {
    if (!isClientAllowed(scope, filters.clientId)) return [];
    conditions.push('ra.client_id = ?');
    params.push(filters.clientId);
  }
  if (
    filters.installationId &&
    Number.isInteger(filters.installationId) &&
    filters.installationId > 0
  ) {
    conditions.push('ra.installation_id = ?');
    params.push(filters.installationId);
  }
  if (filters.grupo && filters.grupo !== 'todos') {
    if (filters.grupo === 'sem_grupo') {
      conditions.push('(ra.grupo_nome IS NULL OR ra.grupo_nome = \'\')');
    } else {
      conditions.push('lower(ra.grupo_nome) = lower(?)');
      params.push(filters.grupo.trim());
    }
  }
  if (filters.assetType && VALID_ASSET_TYPES.includes(filters.assetType as AssetType)) {
    conditions.push('ra.asset_type = ?');
    params.push(filters.assetType);
  }
  if (filters.status && VALID_ASSET_STATUSES.includes(filters.status as AssetStatus)) {
    conditions.push('ra.status = ?');
    params.push(filters.status);
  }
  if (filters.search && filters.search.trim()) {
    const like = `%${filters.search.trim()}%`;
    conditions.push(
      '(ra.name LIKE ? OR ra.ip_address LIKE ? OR COALESCE(ra.mac_address, \'\') LIKE ? OR ra.location LIKE ? OR c.nome LIKE ? OR inst.nome LIKE ?)',
    );
    params.push(like, like, like, like, like, like);
  }

  const rows = db
    .prepare(
      `SELECT ra.*,
              c.nome AS client_name,
              inst.nome AS installation_name,
              inst.installation_uid AS installation_uid
       FROM cloud_remote_assets ra
       JOIN cloud_clients c ON c.id = ra.client_id
       JOIN cloud_installations inst ON inst.id = ra.installation_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY c.nome COLLATE NOCASE ASC, inst.nome COLLATE NOCASE ASC, ra.name COLLATE NOCASE ASC
       LIMIT 500`,
    )
    .all(...params) as Array<
    Omit<CloudRemoteAsset, 'monitoring_enabled'> & { monitoring_enabled: number }
  >;

  return rows.map((r) => ({
    ...r,
    monitoring_enabled: Boolean(r.monitoring_enabled),
  }));
}

export function getCloudRemoteAssetTelemetry(
  remoteAssetId: number,
  scope: TenantScope,
  limit = 60,
): { asset: CloudRemoteAsset; points: CloudRemoteTelemetryPoint[] } | null {
  const scopeFilter = buildScopeFilterSql(scope, 'ra.client_id');
  if (scopeFilter.empty) return null;

  const assetRow = db
    .prepare(
      `SELECT ra.*,
              c.nome AS client_name,
              inst.nome AS installation_name,
              inst.installation_uid AS installation_uid
       FROM cloud_remote_assets ra
       JOIN cloud_clients c ON c.id = ra.client_id
       JOIN cloud_installations inst ON inst.id = ra.installation_id
       WHERE ra.id = ? AND ${scopeFilter.sql}`,
    )
    .get(remoteAssetId, ...scopeFilter.params) as
    | (Omit<CloudRemoteAsset, 'monitoring_enabled'> & { monitoring_enabled: number })
    | undefined;

  if (!assetRow) return null;

  const safeLimit = Math.max(5, Math.min(200, Math.round(limit)));
  const points = db
    .prepare(
      `SELECT id, collected_at_utc, status, ping_ms, packet_loss_pct,
              cpu_usage, memory_usage, temperature_c, network_rx_mbps, network_tx_mbps, uptime_sec
       FROM cloud_remote_telemetry
       WHERE remote_asset_id = ?
       ORDER BY collected_at_utc DESC
       LIMIT ?`,
    )
    .all(remoteAssetId, safeLimit) as CloudRemoteTelemetryPoint[];

  return {
    asset: { ...assetRow, monitoring_enabled: Boolean(assetRow.monitoring_enabled) },
    points: points.reverse(),
  };
}

export function listCloudRemoteIncidents(
  scope: TenantScope,
  filters: {
    clientId?: number;
    installationId?: number;
    severity?: string;
    eventType?: string;
    search?: string;
    limit?: number;
  } = {},
): CloudRemoteIncident[] {
  const scopeFilter = buildScopeFilterSql(scope, 'inc.client_id');
  if (scopeFilter.empty) return [];

  const conditions: string[] = [scopeFilter.sql];
  const params: Array<string | number> = [...scopeFilter.params];

  if (filters.clientId && Number.isInteger(filters.clientId) && filters.clientId > 0) {
    if (!isClientAllowed(scope, filters.clientId)) return [];
    conditions.push('inc.client_id = ?');
    params.push(filters.clientId);
  }
  if (
    filters.installationId &&
    Number.isInteger(filters.installationId) &&
    filters.installationId > 0
  ) {
    conditions.push('inc.installation_id = ?');
    params.push(filters.installationId);
  }
  if (filters.severity && ['critico', 'alerta', 'info'].includes(filters.severity)) {
    conditions.push('inc.severity = ?');
    params.push(filters.severity);
  }
  if (
    filters.eventType &&
    ['ping_loss', 'recovery', 'threshold_alert', 'manual_test'].includes(filters.eventType)
  ) {
    conditions.push('inc.event_type = ?');
    params.push(filters.eventType);
  }
  if (filters.search && filters.search.trim()) {
    const like = `%${filters.search.trim()}%`;
    conditions.push(
      '(inc.asset_name LIKE ? OR inc.ip_address LIKE ? OR inc.details LIKE ? OR c.nome LIKE ? OR inst.nome LIKE ?)',
    );
    params.push(like, like, like, like, like);
  }

  const safeLimit = Math.max(10, Math.min(300, Math.round(filters.limit ?? 150)));
  return db
    .prepare(
      `SELECT inc.*,
              c.nome AS client_name,
              inst.nome AS installation_name
       FROM cloud_remote_incidents inc
       JOIN cloud_clients c ON c.id = inc.client_id
       JOIN cloud_installations inst ON inst.id = inc.installation_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY inc.lost_at_utc DESC, inc.id DESC
       LIMIT ?`,
    )
    .all(...params, safeLimit) as CloudRemoteIncident[];
}
