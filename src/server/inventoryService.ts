import crypto from 'crypto';
import type { AssetType, InventoryAsset, InventoryAssetPayload } from '../types/models';
import { normalizeMacAddress, validateInventoryInput } from '../utils/validation';
import { groupExists } from './assetGroupService';
import { enqueueFullAssetsSnapshot } from './agent/cloudAgentService';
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
    grupo_id: asset.grupo_id,
    grupo_nome: asset.grupo?.nome ?? null,
    status_monitoramento: asset.status_monitoramento,
    network_asset_id: asset.network_asset_id,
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
  grupo_id: number | null;
  status_monitoramento: boolean;
}): Promise<number | null> {
  const existingRow = params.existingNetworkAssetId
    ? (db
        .prepare('SELECT * FROM network_assets WHERE id = ?')
        .get(params.existingNetworkAssetId) as RawAssetRow | undefined)
    : undefined;

  if (params.status_monitoramento) {
    if (existingRow) {
      const ipChanged = existingRow.ip_address !== params.ip_address;
      db.prepare(
        `UPDATE network_assets
         SET name = ?, asset_type = ?, ip_address = ?, mac_address = ?, location = ?, grupo_id = ?, monitoring_enabled = 1
         WHERE id = ?`,
      ).run(
        params.nome,
        params.asset_type,
        params.ip_address,
        params.mac_address,
        params.localizacao,
        params.grupo_id,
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
         SET name = ?, asset_type = ?, mac_address = ?, location = ?, grupo_id = ?, monitoring_enabled = 1
         WHERE id = ?`,
      ).run(
        params.nome,
        params.asset_type,
        params.mac_address,
        params.localizacao,
        params.grupo_id,
        sameIpRow.id,
      );
      await probeAssetImmediate(sameIpRow.id, { suppressAlerts: true });
      return sameIpRow.id;
    }

    const info = db
      .prepare(
        `INSERT INTO network_assets (
           asset_uid, name, asset_type, ip_address, mac_address, location, alert_mode, alert_email,
           check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
           monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
           temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at, grupo_id
         ) VALUES (?, ?, ?, ?, ?, ?, 'tela', '', 5, 85, 75, 120, 1, 'offline', NULL, NULL, NULL, NULL, NULL, NULL, 100, NULL, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.nome,
        params.asset_type,
        params.ip_address,
        params.mac_address,
        params.localizacao,
        params.grupo_id,
      );

    const newMonitoringId = Number(info.lastInsertRowid);
    await probeAssetImmediate(newMonitoringId, { suppressAlerts: true });
    return newMonitoringId;
  }

  if (existingRow) {
    db.prepare(
      `UPDATE network_assets
       SET name = ?, asset_type = ?, ip_address = ?, mac_address = ?, location = ?, grupo_id = ?, monitoring_enabled = 0
       WHERE id = ?`,
    ).run(
      params.nome,
      params.asset_type,
      params.ip_address,
      params.mac_address,
      params.localizacao,
      params.grupo_id,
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
  const assetType: AssetType = payload.asset_type ?? 'servidor';
  const statusMonitoramento = Boolean(payload.status_monitoramento);
  const nowIso = new Date().toISOString();

  const networkAssetId = await syncMonitoringRecord({
    existingNetworkAssetId: null,
    nome,
    ip_address: ipAddress,
    mac_address: normalizedMac,
    localizacao,
    asset_type: assetType,
    grupo_id: parsedGroup.value,
    status_monitoramento: statusMonitoramento,
  });

  const linkedNetUid = networkAssetId
    ? (
        db
          .prepare('SELECT asset_uid FROM network_assets WHERE id = ?')
          .get(networkAssetId) as { asset_uid?: string } | undefined
      )?.asset_uid ?? null
    : null;
  const invUid = linkedNetUid || crypto.randomUUID();

  const info = db
    .prepare(
      `INSERT INTO inventory_assets (
         asset_uid, nome, ip_address, mac_address, fabricante, modelo, localizacao, firmware,
         asset_type, status_monitoramento, ultima_verificacao, network_asset_id, grupo_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      invUid,
      nome,
      ipAddress,
      normalizedMac,
      fabricante,
      modelo,
      localizacao,
      firmware,
      assetType,
      statusMonitoramento ? 1 : 0,
      nowIso,
      networkAssetId,
      parsedGroup.value,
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

  try {
    enqueueFullAssetsSnapshot();
  } catch {
    // ignore
  }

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
    asset_type: (payload.asset_type ?? existing.asset_type) as AssetType,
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
    grupo_id: nextGrupoId,
    status_monitoramento: merged.status_monitoramento,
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
         status_monitoramento = ?,
         network_asset_id = ?,
         grupo_id = ?,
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
    merged.status_monitoramento ? 1 : 0,
    networkAssetId,
    nextGrupoId,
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

  try {
    enqueueFullAssetsSnapshot();
  } catch {
    // ignore
  }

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

  try {
    enqueueFullAssetsSnapshot();
  } catch {
    // ignore
  }

  return { deleted: true, status: 200 };
}
