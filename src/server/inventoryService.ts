import type { AssetType, InventoryAsset, InventoryAssetPayload } from '../types/models';
import { normalizeMacAddress, validateInventoryInput } from '../utils/validation';
import { db, mapInventoryRow, type RawAssetRow, type RawInventoryRow } from './db';
import { clearAssetRuntime, probeAssetImmediate } from './monitorEngine';

function queryInventoryById(id: number): InventoryAsset | null {
  const row = db
    .prepare(
      `SELECT inv.*, na.status AS monitoring_status, na.last_ping_ms AS last_ping_ms
       FROM inventory_assets inv
       LEFT JOIN network_assets na ON na.id = inv.network_asset_id
       WHERE inv.id = ?`,
    )
    .get(id) as RawInventoryRow | undefined;
  return row ? mapInventoryRow(row) : null;
}

export function listInventoryAssets(): InventoryAsset[] {
  const rows = db
    .prepare(
      `SELECT inv.*, na.status AS monitoring_status, na.last_ping_ms AS last_ping_ms
       FROM inventory_assets inv
       LEFT JOIN network_assets na ON na.id = inv.network_asset_id
       ORDER BY inv.id DESC`,
    )
    .all() as RawInventoryRow[];
  return rows.map(mapInventoryRow);
}

async function syncMonitoringRecord(params: {
  existingNetworkAssetId: number | null;
  nome: string;
  ip_address: string;
  localizacao: string;
  asset_type: AssetType;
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
         SET name = ?, asset_type = ?, ip_address = ?, location = ?, monitoring_enabled = 1
         WHERE id = ?`,
      ).run(
        params.nome,
        params.asset_type,
        params.ip_address,
        params.localizacao,
        existingRow.id,
      );
      if (ipChanged) {
        clearAssetRuntime(existingRow.id);
      }
      await probeAssetImmediate(existingRow.id, { suppressAlerts: true });
      return existingRow.id;
    }

    // Verifica se já existe um ativo de monitoramento com o mesmo IP para evitar duplicação
    const sameIpRow = db
      .prepare('SELECT * FROM network_assets WHERE ip_address = ? LIMIT 1')
      .get(params.ip_address) as RawAssetRow | undefined;

    if (sameIpRow) {
      db.prepare(
        `UPDATE network_assets
         SET name = ?, asset_type = ?, location = ?, monitoring_enabled = 1
         WHERE id = ?`,
      ).run(params.nome, params.asset_type, params.localizacao, sameIpRow.id);
      await probeAssetImmediate(sameIpRow.id, { suppressAlerts: true });
      return sameIpRow.id;
    }

    // Cria novo registro na tabela de monitoramento existente e dispara a primeira verificação real
    const info = db
      .prepare(
        `INSERT INTO network_assets (
           name, asset_type, ip_address, location, alert_mode, alert_email,
           check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
           monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
           temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at
         ) VALUES (?, ?, ?, ?, 'tela', '', 5, 85, 75, 120, 1, 'offline', NULL, NULL, NULL, NULL, NULL, NULL, 100, NULL)`,
      )
      .run(params.nome, params.asset_type, params.ip_address, params.localizacao);

    const newMonitoringId = Number(info.lastInsertRowid);
    await probeAssetImmediate(newMonitoringId, { suppressAlerts: true });
    return newMonitoringId;
  }

  // Monitoramento desativado: mantém vínculo mas pausa coleta contínua se já existia
  if (existingRow) {
    db.prepare(
      `UPDATE network_assets
       SET name = ?, asset_type = ?, ip_address = ?, location = ?, monitoring_enabled = 0
       WHERE id = ?`,
    ).run(
      params.nome,
      params.asset_type,
      params.ip_address,
      params.localizacao,
      existingRow.id,
    );
    return existingRow.id;
  }

  return null;
}

export async function createInventoryAsset(
  payload: InventoryAssetPayload,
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
    localizacao,
    asset_type: assetType,
    status_monitoramento: statusMonitoramento,
  });

  const info = db
    .prepare(
      `INSERT INTO inventory_assets (
         nome, ip_address, mac_address, fabricante, modelo, localizacao, firmware,
         asset_type, status_monitoramento, ultima_verificacao, network_asset_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      statusMonitoramento ? 1 : 0,
      nowIso,
      networkAssetId,
      nowIso,
      nowIso,
    );

  const created = queryInventoryById(Number(info.lastInsertRowid));
  return { asset: created ?? undefined, status: 201 };
}

export async function updateInventoryAsset(
  id: number,
  payload: Partial<InventoryAssetPayload>,
): Promise<{ asset?: InventoryAsset; error?: string; status?: number }> {
  const existing = db
    .prepare('SELECT * FROM inventory_assets WHERE id = ?')
    .get(id) as RawInventoryRow | undefined;
  if (!existing) {
    return { error: 'Ativo de inventário não encontrado.', status: 404 };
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
        : Boolean(existing.status_monitoramento),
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
    localizacao: merged.localizacao.trim(),
    asset_type: merged.asset_type,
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
    nowIso,
    id,
  );

  const updated = queryInventoryById(id);
  return { asset: updated ?? undefined, status: 200 };
}

export function deleteInventoryAsset(
  id: number,
  removeFromMonitoring = false,
): { deleted: boolean; error?: string; status?: number } {
  const existing = db
    .prepare('SELECT * FROM inventory_assets WHERE id = ?')
    .get(id) as RawInventoryRow | undefined;
  if (!existing) {
    return { deleted: false, error: 'Ativo de inventário não encontrado.', status: 404 };
  }

  db.prepare('DELETE FROM inventory_assets WHERE id = ?').run(id);

  if (removeFromMonitoring && existing.network_asset_id) {
    db.prepare('DELETE FROM network_assets WHERE id = ?').run(existing.network_asset_id);
    clearAssetRuntime(existing.network_asset_id);
  }

  return { deleted: true, status: 200 };
}
