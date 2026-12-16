import type {
  AlertMode,
  AssetType,
  BatchRegisterAssetsPayload,
  BatchRegisterAssetsResponse,
  BatchRegisterErrorItem,
  BatchRegisterSkippedItem,
  InventoryAsset,
  InventoryAssetPayload,
  MonitoringMode,
  SnmpVersion,
} from '../types/models';
import {
  isValidEmail,
  isValidIpv4,
  monitoringModeToAssetType,
  normalizeMacAddress,
  resolveMonitoringMode,
  validateInventoryInput,
} from '../utils/validation';
import { buildDefaultBatchAssetName } from '../utils/batchRegistration';
import { groupExists } from './assetGroupService';
import { recordAuditLog, type AuditContext } from './auditService';
import { db, mapInventoryRow, type RawAssetRow, type RawInventoryRow } from './db';
import { clearAssetRuntime, probeAssetImmediate } from './monitorEngine';

const INVENTORY_SELECT_SQL = `
  SELECT inv.*,
         na.status AS monitoring_status,
         na.last_ping_ms AS last_ping_ms,
         g.nome AS grupo_nome,
         g.cor AS grupo_cor,
         g.icone AS grupo_icone
  FROM inventory_assets inv
  LEFT JOIN network_assets na ON na.id = inv.network_asset_id
  LEFT JOIN grupos_ativos g ON g.id = inv.grupo_id
`;

function queryInventoryById(id: number): InventoryAsset | null {
  const row = db
    .prepare(`${INVENTORY_SELECT_SQL} WHERE inv.id = ?`)
    .get(id) as RawInventoryRow | undefined;
  return row ? mapInventoryRow(row) : null;
}

function buildAuditSnapshot(asset: InventoryAsset): Record<string, unknown> {
  return {
    id: asset.id,
    nome: asset.nome,
    ip_address: asset.ip_address,
    mac_address: asset.mac_address,
    fabricante: asset.fabricante,
    modelo: asset.modelo,
    localizacao: asset.localizacao,
    firmware: asset.firmware,
    asset_type: asset.asset_type,
    monitoring_mode: asset.monitoring_mode,
    grupo_id: asset.grupo_id,
    grupo_nome: asset.grupo?.nome ?? null,
    status_monitoramento: asset.status_monitoramento,
    network_asset_id: asset.network_asset_id,
    snmp_enabled: Boolean(asset.snmp_enabled),
    snmp_version: asset.snmp_version ?? '2c',
    snmp_port: asset.snmp_port ?? 161,
    snmp_community: asset.snmp_enabled ? '********' : null,
  };
}

function parseGroupIdInput(raw: unknown): { value: number | null; error?: string } {
  if (raw === undefined || raw === null || raw === '' || raw === 'sem_grupo') {
    return { value: null };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    return { value: null, error: 'ID do grupo de ativos inválido.' };
  }
  if (!groupExists(num)) {
    return { value: null, error: 'O grupo de ativos selecionado não existe.' };
  }
  return { value: num };
}

export function listInventoryAssets(grupoFilter?: string): InventoryAsset[] {
  if (grupoFilter === 'sem_grupo' || grupoFilter === 'none') {
    const rows = db
      .prepare(`${INVENTORY_SELECT_SQL} WHERE inv.grupo_id IS NULL ORDER BY inv.id DESC`)
      .all() as RawInventoryRow[];
    return rows.map(mapInventoryRow);
  }
  if (grupoFilter && grupoFilter !== 'todos') {
    const id = Number(grupoFilter);
    if (Number.isInteger(id) && id > 0) {
      const rows = db
        .prepare(`${INVENTORY_SELECT_SQL} WHERE inv.grupo_id = ? ORDER BY inv.id DESC`)
        .all(id) as RawInventoryRow[];
      return rows.map(mapInventoryRow);
    }
  }
  const rows = db
    .prepare(`${INVENTORY_SELECT_SQL} ORDER BY inv.id DESC`)
    .all() as RawInventoryRow[];
  return rows.map(mapInventoryRow);
}

async function syncMonitoringRecord(params: {
  existingNetworkAssetId: number | null;
  nome: string;
  ip_address: string;
  mac_address: string;
  localizacao: string;
  asset_type: AssetType;
  monitoring_mode: MonitoringMode;
  grupo_id: number | null;
  status_monitoramento: boolean;
  snmp_enabled: boolean;
  snmp_version: SnmpVersion;
  snmp_community: string;
  snmp_port: number;
}): Promise<number | null> {
  const existingRow = params.existingNetworkAssetId
    ? (db
        .prepare('SELECT * FROM network_assets WHERE id = ?')
        .get(params.existingNetworkAssetId) as RawAssetRow | undefined)
    : undefined;

  const isSnmp = params.monitoring_mode === 'SNMP_PING' || params.snmp_enabled;
  const isPingOnly = params.monitoring_mode === 'SOMENTE_PING';

  if (params.status_monitoramento) {
    if (existingRow) {
      const ipChanged = existingRow.ip_address !== params.ip_address;
      db.prepare(
        `UPDATE network_assets
         SET name = ?, asset_type = ?, monitoring_mode = ?, ip_address = ?, mac_address = ?,
             location = ?, grupo_id = ?, monitoring_enabled = 1,
             snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?,
             cpu_usage = CASE WHEN ? = 1 THEN NULL ELSE cpu_usage END,
             memory_usage = CASE WHEN ? = 1 THEN NULL ELSE memory_usage END,
             temperature_c = CASE WHEN ? = 1 THEN NULL ELSE temperature_c END,
             network_rx_mbps = CASE WHEN ? = 1 THEN NULL ELSE network_rx_mbps END,
             network_tx_mbps = CASE WHEN ? = 1 THEN NULL ELSE network_tx_mbps END
         WHERE id = ?`,
      ).run(
        params.nome,
        params.asset_type,
        params.monitoring_mode,
        params.ip_address,
        params.mac_address,
        params.localizacao,
        params.grupo_id,
        isSnmp ? 1 : 0,
        params.snmp_version,
        params.snmp_community,
        params.snmp_port,
        isPingOnly ? 1 : 0,
        isPingOnly ? 1 : 0,
        isPingOnly ? 1 : 0,
        isPingOnly ? 1 : 0,
        isPingOnly ? 1 : 0,
        existingRow.id,
      );
      if (ipChanged) {
        clearAssetRuntime(existingRow.id);
      }
      await probeAssetImmediate(existingRow.id, { suppressAlerts: true });
      return existingRow.id;
    }

    const sameIpRow = db
      .prepare('SELECT * FROM network_assets WHERE ip_address = ? LIMIT 1')
      .get(params.ip_address) as RawAssetRow | undefined;

    if (sameIpRow) {
      db.prepare(
        `UPDATE network_assets
         SET name = ?, asset_type = ?, monitoring_mode = ?, mac_address = ?, location = ?,
             grupo_id = ?, monitoring_enabled = 1,
             snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?
         WHERE id = ?`,
      ).run(
        params.nome,
        params.asset_type,
        params.monitoring_mode,
        params.mac_address,
        params.localizacao,
        params.grupo_id,
        isSnmp ? 1 : 0,
        params.snmp_version,
        params.snmp_community,
        params.snmp_port,
        sameIpRow.id,
      );
      await probeAssetImmediate(sameIpRow.id, { suppressAlerts: true });
      return sameIpRow.id;
    }

    const info = db
      .prepare(
        `INSERT INTO network_assets (
           name, asset_type, monitoring_mode, ip_address, mac_address, location, alert_mode, alert_email,
           check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
           monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
           temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at,
           grupo_id, snmp_enabled, snmp_version, snmp_community, snmp_port
         ) VALUES (?, ?, ?, ?, ?, ?, 'tela', '', 5, 85, 75, 120, 1, 'offline', NULL, NULL, NULL, NULL, NULL, NULL, 100, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.nome,
        params.asset_type,
        params.monitoring_mode,
        params.ip_address,
        params.mac_address,
        params.localizacao,
        params.grupo_id,
        isSnmp ? 1 : 0,
        params.snmp_version,
        params.snmp_community,
        params.snmp_port,
      );

    const newMonitoringId = Number(info.lastInsertRowid);
    await probeAssetImmediate(newMonitoringId, { suppressAlerts: true });
    return newMonitoringId;
  }

  if (existingRow) {
    db.prepare(
      `UPDATE network_assets
       SET name = ?, asset_type = ?, monitoring_mode = ?, ip_address = ?, mac_address = ?,
           location = ?, grupo_id = ?, monitoring_enabled = 0,
           snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?
       WHERE id = ?`,
    ).run(
      params.nome,
      params.asset_type,
      params.monitoring_mode,
      params.ip_address,
      params.mac_address,
      params.localizacao,
      params.grupo_id,
      isSnmp ? 1 : 0,
      params.snmp_version,
      params.snmp_community,
      params.snmp_port,
      existingRow.id,
    );
    return existingRow.id;
  }

  return null;
}

export async function createInventoryAsset(
  payload: InventoryAssetPayload,
  auditContext?: AuditContext,
): Promise<{ asset?: InventoryAsset; error?: string; status?: number }> {
  const err = validateInventoryInput({
    nome: payload.nome,
    ip_address: payload.ip_address,
    mac_address: payload.mac_address,
    fabricante: payload.fabricante,
    localizacao: payload.localizacao,
    asset_type: payload.asset_type,
  });
  if (err) return { error: err, status: 400 };

  const parsedGroup = parseGroupIdInput(payload.grupo_id);
  if (parsedGroup.error) return { error: parsedGroup.error, status: 400 };

  const normalizedMac = normalizeMacAddress(payload.mac_address)!;
  const dup = db
    .prepare('SELECT id FROM inventory_assets WHERE mac_address = ?')
    .get(normalizedMac) as { id: number } | undefined;
  if (dup) {
    return {
      error: `Já existe um ativo cadastrado com o endereço MAC ${normalizedMac}. Edite o registro existente.`,
      status: 409,
    };
  }

  const nome = payload.nome.trim();
  const ipAddress = payload.ip_address.trim();
  const fabricante = payload.fabricante.trim();
  const modelo = (payload.modelo ?? '').trim();
  const localizacao = payload.localizacao.trim();
  const firmware = payload.firmware && payload.firmware.trim() ? payload.firmware.trim() : null;
  const monitoringMode = resolveMonitoringMode({
    monitoring_mode: payload.monitoring_mode,
    snmp_enabled: payload.snmp_enabled,
    asset_type: payload.asset_type,
  });
  const assetType: AssetType = monitoringModeToAssetType(monitoringMode, payload.asset_type);
  const snmpEnabled = monitoringMode === 'SNMP_PING';
  const snmpVersion: SnmpVersion = payload.snmp_version === '1' ? '1' : '2c';
  const snmpCommunity = String(payload.snmp_community ?? 'public').trim() || 'public';
  const rawSnmpPort = Number(payload.snmp_port ?? 161);
  const snmpPort =
    Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535 ? rawSnmpPort : 161;
  const statusMonitoramento = Boolean(payload.status_monitoramento);
  const nowIso = new Date().toISOString();

  const networkAssetId = await syncMonitoringRecord({
    existingNetworkAssetId: null,
    nome,
    ip_address: ipAddress,
    mac_address: normalizedMac,
    localizacao,
    asset_type: assetType,
    monitoring_mode: monitoringMode,
    grupo_id: parsedGroup.value,
    status_monitoramento: statusMonitoramento,
    snmp_enabled: snmpEnabled,
    snmp_version: snmpVersion,
    snmp_community: snmpCommunity,
    snmp_port: snmpPort,
  });

  const info = db
    .prepare(
      `INSERT INTO inventory_assets (
         nome, ip_address, mac_address, fabricante, modelo, localizacao, firmware,
         asset_type, monitoring_mode, status_monitoramento, ultima_verificacao,
         network_asset_id, grupo_id, snmp_enabled, snmp_version, snmp_community, snmp_port,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nome,
      ipAddress,
      normalizedMac,
      fabricante,
      modelo,
      localizacao,
      firmware,
      assetType,
      monitoringMode,
      statusMonitoramento ? 1 : 0,
      nowIso,
      networkAssetId,
      parsedGroup.value,
      snmpEnabled ? 1 : 0,
      snmpVersion,
      snmpCommunity,
      snmpPort,
      nowIso,
      nowIso,
    );

  const created = queryInventoryById(Number(info.lastInsertRowid))!;

  recordAuditLog({
    context: auditContext,
    entidade: 'Ativo',
    entidade_id: created.id,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: buildAuditSnapshot(created),
  });

  return { asset: created, status: 201 };
}

export async function updateInventoryAsset(
  id: number,
  payload: Partial<InventoryAssetPayload>,
  auditContext?: AuditContext,
): Promise<{ asset?: InventoryAsset; error?: string; status?: number }> {
  const existing = queryInventoryById(id);
  if (!existing) {
    return { error: 'Ativo de inventário não encontrado.', status: 404 };
  }

  let nextGrupoId = existing.grupo_id;
  if (payload.grupo_id !== undefined) {
    const parsedGroup = parseGroupIdInput(payload.grupo_id);
    if (parsedGroup.error) return { error: parsedGroup.error, status: 400 };
    nextGrupoId = parsedGroup.value;
  }

  const monitoringMode = resolveMonitoringMode({
    monitoring_mode: payload.monitoring_mode ?? existing.monitoring_mode,
    snmp_enabled:
      payload.monitoring_mode !== undefined
        ? payload.monitoring_mode === 'SNMP_PING'
        : payload.snmp_enabled !== undefined
          ? payload.snmp_enabled
          : existing.snmp_enabled,
    asset_type: payload.asset_type ?? existing.asset_type,
  });
  const nextAssetType = monitoringModeToAssetType(
    monitoringMode,
    payload.asset_type ?? existing.asset_type,
  );
  const snmpEnabled = monitoringMode === 'SNMP_PING';
  const snmpVersion: SnmpVersion =
    (payload.snmp_version ?? existing.snmp_version) === '1' ? '1' : '2c';
  const snmpCommunity =
    String(payload.snmp_community ?? existing.snmp_community ?? 'public').trim() || 'public';
  const rawSnmpPort = Number(payload.snmp_port ?? existing.snmp_port ?? 161);
  const snmpPort =
    Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535 ? rawSnmpPort : 161;

  const merged = {
    nome: payload.nome !== undefined ? String(payload.nome) : existing.nome,
    ip_address: payload.ip_address !== undefined ? String(payload.ip_address) : existing.ip_address,
    mac_address:
      payload.mac_address !== undefined ? String(payload.mac_address) : existing.mac_address,
    fabricante: payload.fabricante !== undefined ? String(payload.fabricante) : existing.fabricante,
    modelo: payload.modelo !== undefined ? String(payload.modelo) : existing.modelo,
    localizacao:
      payload.localizacao !== undefined ? String(payload.localizacao) : existing.localizacao,
    firmware:
      payload.firmware !== undefined
        ? payload.firmware && payload.firmware.trim()
          ? payload.firmware.trim()
          : null
        : existing.firmware,
    asset_type: nextAssetType,
    monitoring_mode: monitoringMode,
    status_monitoramento:
      payload.status_monitoramento !== undefined
        ? Boolean(payload.status_monitoramento)
        : existing.status_monitoramento,
  };

  const err = validateInventoryInput(merged);
  if (err) return { error: err, status: 400 };

  const normalizedMac = normalizeMacAddress(merged.mac_address)!;
  const dup = db
    .prepare('SELECT id FROM inventory_assets WHERE mac_address = ? AND id != ?')
    .get(normalizedMac, id) as { id: number } | undefined;
  if (dup) {
    return {
      error: `O endereço MAC ${normalizedMac} já está em uso por outro ativo.`,
      status: 409,
    };
  }

  const nowIso = new Date().toISOString();
  const networkAssetId = await syncMonitoringRecord({
    existingNetworkAssetId: existing.network_asset_id,
    nome: merged.nome.trim(),
    ip_address: merged.ip_address.trim(),
    mac_address: normalizedMac,
    localizacao: merged.localizacao.trim(),
    asset_type: merged.asset_type,
    monitoring_mode: merged.monitoring_mode,
    grupo_id: nextGrupoId,
    status_monitoramento: merged.status_monitoramento,
    snmp_enabled: snmpEnabled,
    snmp_version: snmpVersion,
    snmp_community: snmpCommunity,
    snmp_port: snmpPort,
  });

  db.prepare(
    `UPDATE inventory_assets
     SET nome = ?,
         ip_address = ?,
         mac_address = ?,
         fabricante = ?,
         modelo = ?,
         localizacao = ?,
         firmware = ?,
         asset_type = ?,
         monitoring_mode = ?,
         status_monitoramento = ?,
         network_asset_id = ?,
         grupo_id = ?,
         snmp_enabled = ?,
         snmp_version = ?,
         snmp_community = ?,
         snmp_port = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    merged.nome.trim(),
    merged.ip_address.trim(),
    normalizedMac,
    merged.fabricante.trim(),
    merged.modelo.trim(),
    merged.localizacao.trim(),
    merged.firmware,
    merged.asset_type,
    merged.monitoring_mode,
    merged.status_monitoramento ? 1 : 0,
    networkAssetId,
    nextGrupoId,
    snmpEnabled ? 1 : 0,
    snmpVersion,
    snmpCommunity,
    snmpPort,
    nowIso,
    id,
  );

  const updated = queryInventoryById(id)!;

  recordAuditLog({
    context: auditContext,
    entidade: 'Ativo',
    entidade_id: id,
    acao: 'UPDATE',
    dados_anteriores: buildAuditSnapshot(existing),
    dados_novos: buildAuditSnapshot(updated),
  });

  return { asset: updated, status: 200 };
}

export function deleteInventoryAsset(
  id: number,
  removeFromMonitoring = false,
  auditContext?: AuditContext,
): { deleted: boolean; error?: string; status?: number } {
  const existing = queryInventoryById(id);
  if (!existing) {
    return { deleted: false, error: 'Ativo de inventário não encontrado.', status: 404 };
  }

  db.prepare('DELETE FROM inventory_assets WHERE id = ?').run(id);

  if (removeFromMonitoring && existing.network_asset_id) {
    db.prepare('DELETE FROM network_assets WHERE id = ?').run(existing.network_asset_id);
    clearAssetRuntime(existing.network_asset_id);
  }

  recordAuditLog({
    context: auditContext,
    entidade: 'Ativo',
    entidade_id: id,
    acao: 'DELETE',
    dados_anteriores: buildAuditSnapshot(existing),
    dados_novos: null,
  });

  return { deleted: true, status: 200 };
}

export async function createInventoryAssetsBatch(
  payload: BatchRegisterAssetsPayload,
  auditContext?: AuditContext,
): Promise<{ result?: BatchRegisterAssetsResponse; error?: string; status?: number }> {
  const dispositivos = Array.isArray(payload.dispositivos) ? payload.dispositivos : [];
  if (dispositivos.length === 0) {
    return { error: 'Selecione ao menos um dispositivo para cadastro em lote.', status: 400 };
  }
  if (dispositivos.length > 500) {
    return {
      error: 'O limite máximo por operação de cadastro em lote é de 500 dispositivos.',
      status: 400,
    };
  }

  const parsedGroup = parseGroupIdInput(payload.grupo_id);
  if (parsedGroup.error) {
    return { error: parsedGroup.error, status: 400 };
  }

  const monitoringMode = resolveMonitoringMode({
    monitoring_mode: payload.tipo_monitoramento,
  });
  const assetType: AssetType = monitoringModeToAssetType(monitoringMode);
  const isSnmp = monitoringMode === 'SNMP_PING';
  const snmpVersion: SnmpVersion = payload.snmp_config?.version === '1' ? '1' : '2c';
  const snmpCommunity = String(payload.snmp_config?.community ?? 'public').trim() || 'public';
  const rawSnmpPort = Number(payload.snmp_config?.port ?? 161);
  const snmpPort =
    Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535 ? rawSnmpPort : 161;

  const alertMode: AlertMode =
    payload.tipo_alerta === 'ambos' || payload.tipo_alerta === 'email'
      ? payload.tipo_alerta
      : 'tela';
  const alertEmail = String(payload.alert_email ?? '').trim();
  if ((alertMode === 'ambos' || alertMode === 'email') && alertEmail && !isValidEmail(alertEmail)) {
    return { error: 'E-mail de alerta inválido.', status: 400 };
  }

  const localizacao = String(payload.localizacao ?? '').trim() || 'Não informado';
  const statusMonitoramento = payload.monitoramento_ativo !== false;
  const nowIso = new Date().toISOString();

  const createdIds: number[] = [];
  const createdNetworkIds: number[] = [];
  const ignorados: BatchRegisterSkippedItem[] = [];
  const erros: BatchRegisterErrorItem[] = [];

  const runBatchTx = db.transaction(() => {
    const findInvByMacOrIpStmt = db.prepare(
      'SELECT id, nome, ip_address, mac_address FROM inventory_assets WHERE mac_address = ? OR ip_address = ? LIMIT 1',
    );
    const findNetByIpOrMacStmt = db.prepare(
      'SELECT * FROM network_assets WHERE ip_address = ? OR mac_address = ? LIMIT 1',
    );
    const updateNetStmt = db.prepare(
      `UPDATE network_assets
       SET name = ?, asset_type = ?, monitoring_mode = ?, ip_address = ?, mac_address = ?,
           location = ?, alert_mode = ?, alert_email = ?, grupo_id = ?, monitoring_enabled = 1,
           snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?
       WHERE id = ?`,
    );
    const insertNetStmt = db.prepare(
      `INSERT INTO network_assets (
         name, asset_type, monitoring_mode, ip_address, mac_address, location, alert_mode, alert_email,
         check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
         monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
         temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at,
         grupo_id, snmp_enabled, snmp_version, snmp_community, snmp_port
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 5, 85, 75, 120, 1, 'offline', NULL, NULL, NULL, NULL, NULL, NULL, 100, NULL, ?, ?, ?, ?, ?)`,
    );
    const insertInvStmt = db.prepare(
      `INSERT INTO inventory_assets (
         nome, ip_address, mac_address, fabricante, modelo, localizacao, firmware,
         asset_type, monitoring_mode, status_monitoramento, ultima_verificacao,
         network_asset_id, grupo_id, snmp_enabled, snmp_version, snmp_community, snmp_port,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const seenMacsInBatch = new Set<string>();
    const seenIpsInBatch = new Set<string>();

    for (const rawItem of dispositivos) {
      const ipAddress = String(rawItem?.ip ?? '').trim();
      const rawMac = String(rawItem?.mac ?? '').trim();
      const normalizedMac = normalizeMacAddress(rawMac);
      const fabricante = String(rawItem?.fabricante ?? '').trim() || 'Desconhecido';
      const modelo = String(rawItem?.modelo ?? '').trim();
      const firmware =
        rawItem?.firmware && String(rawItem.firmware).trim()
          ? String(rawItem.firmware).trim()
          : null;
      const customNome = String(rawItem?.nome ?? '').trim();
      const nome =
        customNome ||
        buildDefaultBatchAssetName({
          hostname: rawItem?.hostname,
          fabricante,
          ip_address: ipAddress,
        });

      if (!isValidIpv4(ipAddress)) {
        erros.push({
          ip: ipAddress,
          mac: rawMac,
          nome,
          erro: 'Endereço IPv4 inválido.',
        });
        continue;
      }

      if (!normalizedMac) {
        erros.push({
          ip: ipAddress,
          mac: rawMac,
          nome,
          erro: 'Endereço MAC inválido.',
        });
        continue;
      }

      if (seenMacsInBatch.has(normalizedMac) || seenIpsInBatch.has(ipAddress)) {
        ignorados.push({
          ip: ipAddress,
          mac: normalizedMac,
          nome,
          motivo: 'Duplicado dentro do mesmo lote.',
        });
        continue;
      }

      const existingInv = findInvByMacOrIpStmt.get(normalizedMac, ipAddress) as
        | { id: number; nome: string; ip_address: string; mac_address: string }
        | undefined;
      if (existingInv) {
        ignorados.push({
          ip: ipAddress,
          mac: normalizedMac,
          nome,
          motivo: `Já cadastrado no inventário (${existingInv.nome}).`,
        });
        continue;
      }

      seenMacsInBatch.add(normalizedMac);
      seenIpsInBatch.add(ipAddress);

      let networkAssetId: number | null = null;
      if (statusMonitoramento) {
        const existingNet = findNetByIpOrMacStmt.get(ipAddress, normalizedMac) as
          | RawAssetRow
          | undefined;
        if (existingNet) {
          updateNetStmt.run(
            nome,
            assetType,
            monitoringMode,
            ipAddress,
            normalizedMac,
            localizacao,
            alertMode,
            alertEmail,
            parsedGroup.value,
            isSnmp ? 1 : 0,
            snmpVersion,
            snmpCommunity,
            snmpPort,
            existingNet.id,
          );
          networkAssetId = existingNet.id;
        } else {
          const netInfo = insertNetStmt.run(
            nome,
            assetType,
            monitoringMode,
            ipAddress,
            normalizedMac,
            localizacao,
            alertMode,
            alertEmail,
            parsedGroup.value,
            isSnmp ? 1 : 0,
            snmpVersion,
            snmpCommunity,
            snmpPort,
          );
          networkAssetId = Number(netInfo.lastInsertRowid);
        }
        createdNetworkIds.push(networkAssetId);
      }

      const invInfo = insertInvStmt.run(
        nome,
        ipAddress,
        normalizedMac,
        fabricante,
        modelo,
        localizacao,
        firmware,
        assetType,
        monitoringMode,
        statusMonitoramento ? 1 : 0,
        nowIso,
        networkAssetId,
        parsedGroup.value,
        isSnmp ? 1 : 0,
        snmpVersion,
        snmpCommunity,
        snmpPort,
        nowIso,
        nowIso,
      );
      createdIds.push(Number(invInfo.lastInsertRowid));
    }
  });

  runBatchTx();

  const cadastrados: InventoryAsset[] = [];
  for (const id of createdIds) {
    const asset = queryInventoryById(id);
    if (asset) cadastrados.push(asset);
  }

  if (cadastrados.length > 0) {
    recordAuditLog({
      context: auditContext,
      entidade: 'Ativo',
      entidade_id: cadastrados[0].id,
      acao: 'CREATE',
      dados_anteriores: null,
      dados_novos: {
        operacao: 'CADASTRO_LOTE',
        quantidade_cadastrados: cadastrados.length,
        quantidade_ignorados: ignorados.length,
        quantidade_erros: erros.length,
        grupo_id: parsedGroup.value,
        localizacao,
        tipo_monitoramento: monitoringMode,
        tipo_alerta: alertMode,
        monitoramento_ativo: statusMonitoramento,
        snmp_config: isSnmp
          ? { version: snmpVersion, port: snmpPort, community: '********' }
          : null,
        ativos: cadastrados.map((a) => ({
          id: a.id,
          nome: a.nome,
          ip_address: a.ip_address,
          mac_address: a.mac_address,
        })),
      },
    });
  }

  // Dispara sondagem inicial em segundo plano sem bloquear a resposta do lote
  if (createdNetworkIds.length > 0) {
    void Promise.allSettled(
      createdNetworkIds.slice(0, 64).map((netId) =>
        probeAssetImmediate(netId, { suppressAlerts: true }),
      ),
    );
  }

  return {
    status: 201,
    result: {
      cadastrados,
      ignorados,
      erros,
      resumo: {
        total_enviados: dispositivos.length,
        total_cadastrados: cadastrados.length,
        total_ignorados: ignorados.length,
        total_erros: erros.length,
      },
    },
  };
}
