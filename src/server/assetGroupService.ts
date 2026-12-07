import type { AssetGroup, AssetGroupPayload } from '../types/models';
import { recordAuditLog, type AuditContext } from './auditService';
import { db, mapAssetGroupRow, type RawAssetGroupRow } from './db';

const ALLOWED_COLORS_REGEX = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_ICON_REGEX = /^[a-z0-9-]{2,32}$/;

export const VALID_GROUP_ICONS = [
  'switch',
  'router',
  'sdwan',
  'access-point',
  'wifi',
  'server',
  'desktop',
  'notebook',
  'monitor',
  'telefone-ip',
  'camera-ip',
  'celular',
] as const;

export function normalizeGroupColor(color?: string): string {
  const trimmed = (color ?? '').trim();
  return ALLOWED_COLORS_REGEX.test(trimmed) ? trimmed.toLowerCase() : '#0284c7';
}

export function normalizeGroupIcon(icone?: string | null): string {
  const trimmed = (icone ?? '').trim().toLowerCase();
  if (!trimmed) return 'network';
  return ALLOWED_ICON_REGEX.test(trimmed) ? trimmed : 'network';
}

export function validateAssetGroupInput(payload: AssetGroupPayload): string | null {
  const nome = (payload.nome ?? '').trim();
  if (nome.length < 2 || nome.length > 60) {
    return 'Informe o nome do grupo (entre 2 e 60 caracteres).';
  }
  const descricao = (payload.descricao ?? '').trim();
  if (descricao.length > 240) {
    return 'A descrição do grupo deve ter no máximo 240 caracteres.';
  }
  if (payload.cor && !ALLOWED_COLORS_REGEX.test(payload.cor.trim())) {
    return 'Cor inválida. Use formato hexadecimal (ex.: #0284c7).';
  }
  if (payload.icone && !ALLOWED_ICON_REGEX.test(payload.icone.trim().toLowerCase())) {
    return 'Identificador de ícone inválido.';
  }
  return null;
}

export function groupExists(grupoId: number): boolean {
  const row = db
    .prepare('SELECT id FROM grupos_ativos WHERE id = ?')
    .get(grupoId) as { id: number } | undefined;
  return Boolean(row);
}

export function getAssetGroupById(id: number): AssetGroup | null {
  const row = db
    .prepare(
      `SELECT g.*,
        (
          (SELECT COUNT(*) FROM inventory_assets inv WHERE inv.grupo_id = g.id)
          +
          (SELECT COUNT(*) FROM network_assets na
           WHERE na.grupo_id = g.id
             AND NOT EXISTS (
               SELECT 1 FROM inventory_assets inv2 WHERE inv2.network_asset_id = na.id
             ))
        ) AS ativos_count
       FROM grupos_ativos g
       WHERE g.id = ?`,
    )
    .get(id) as RawAssetGroupRow | undefined;
  return row ? mapAssetGroupRow(row) : null;
}

export function listAssetGroups(): AssetGroup[] {
  const rows = db
    .prepare(
      `SELECT g.*,
        (
          (SELECT COUNT(*) FROM inventory_assets inv WHERE inv.grupo_id = g.id)
          +
          (SELECT COUNT(*) FROM network_assets na
           WHERE na.grupo_id = g.id
             AND NOT EXISTS (
               SELECT 1 FROM inventory_assets inv2 WHERE inv2.network_asset_id = na.id
             ))
        ) AS ativos_count
       FROM grupos_ativos g
       ORDER BY g.nome COLLATE NOCASE ASC`,
    )
    .all() as RawAssetGroupRow[];
  return rows.map(mapAssetGroupRow);
}

export function createAssetGroup(
  payload: AssetGroupPayload,
  auditContext?: AuditContext,
): { group?: AssetGroup; error?: string; status?: number } {
  const err = validateAssetGroupInput(payload);
  if (err) return { error: err, status: 400 };

  const nome = payload.nome.trim();
  const dup = db
    .prepare('SELECT id FROM grupos_ativos WHERE nome = ? COLLATE NOCASE')
    .get(nome) as { id: number } | undefined;
  if (dup) {
    return {
      error: `Já existe um grupo de ativos chamado "${nome}". Escolha outro nome.`,
      status: 409,
    };
  }

  const descricao = (payload.descricao ?? '').trim();
  const cor = normalizeGroupColor(payload.cor);
  const icone = normalizeGroupIcon(payload.icone);
  const nowIso = new Date().toISOString();

  const info = db
    .prepare(
      `INSERT INTO grupos_ativos (nome, descricao, cor, icone, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(nome, descricao, cor, icone, nowIso, nowIso);

  const createdId = Number(info.lastInsertRowid);
  const created = getAssetGroupById(createdId)!;

  recordAuditLog({
    context: auditContext,
    entidade: 'GrupoAtivo',
    entidade_id: createdId,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: {
      id: created.id,
      nome: created.nome,
      descricao: created.descricao,
      cor: created.cor,
      icone: created.icone,
    },
  });

  return { group: created, status: 201 };
}

export function updateAssetGroup(
  id: number,
  payload: Partial<AssetGroupPayload>,
  auditContext?: AuditContext,
): { group?: AssetGroup; error?: string; status?: number } {
  const existing = getAssetGroupById(id);
  if (!existing) {
    return { error: 'Grupo de ativos não encontrado.', status: 404 };
  }

  const merged: AssetGroupPayload = {
    nome: payload.nome !== undefined ? String(payload.nome) : existing.nome,
    descricao: payload.descricao !== undefined ? String(payload.descricao) : existing.descricao,
    cor: payload.cor !== undefined ? String(payload.cor) : existing.cor,
    icone: payload.icone !== undefined ? String(payload.icone) : existing.icone,
  };

  const err = validateAssetGroupInput(merged);
  if (err) return { error: err, status: 400 };

  const nome = merged.nome.trim();
  const dup = db
    .prepare('SELECT id FROM grupos_ativos WHERE nome = ? COLLATE NOCASE AND id != ?')
    .get(nome, id) as { id: number } | undefined;
  if (dup) {
    return {
      error: `Já existe outro grupo de ativos chamado "${nome}".`,
      status: 409,
    };
  }

  const descricao = (merged.descricao ?? '').trim();
  const cor = normalizeGroupColor(merged.cor);
  const icone = normalizeGroupIcon(merged.icone);
  const nowIso = new Date().toISOString();

  db.prepare(
    `UPDATE grupos_ativos
     SET nome = ?, descricao = ?, cor = ?, icone = ?, updated_at = ?
     WHERE id = ?`,
  ).run(nome, descricao, cor, icone, nowIso, id);

  const updated = getAssetGroupById(id)!;

  recordAuditLog({
    context: auditContext,
    entidade: 'GrupoAtivo',
    entidade_id: id,
    acao: 'UPDATE',
    dados_anteriores: {
      id: existing.id,
      nome: existing.nome,
      descricao: existing.descricao,
      cor: existing.cor,
      icone: existing.icone,
    },
    dados_novos: {
      id: updated.id,
      nome: updated.nome,
      descricao: updated.descricao,
      cor: updated.cor,
      icone: updated.icone,
    },
  });

  return { group: updated, status: 200 };
}

export function deleteAssetGroup(
  id: number,
  auditContext?: AuditContext,
): { deleted: boolean; error?: string; status?: number } {
  const existing = getAssetGroupById(id);
  if (!existing) {
    return { deleted: false, error: 'Grupo de ativos não encontrado.', status: 404 };
  }

  const unlinkAndDelete = db.transaction((groupId: number) => {
    db.prepare('UPDATE inventory_assets SET grupo_id = NULL WHERE grupo_id = ?').run(groupId);
    db.prepare('UPDATE network_assets SET grupo_id = NULL WHERE grupo_id = ?').run(groupId);
    db.prepare('DELETE FROM grupos_ativos WHERE id = ?').run(groupId);
  });

  unlinkAndDelete(id);

  recordAuditLog({
    context: auditContext,
    entidade: 'GrupoAtivo',
    entidade_id: id,
    acao: 'DELETE',
    dados_anteriores: {
      id: existing.id,
      nome: existing.nome,
      descricao: existing.descricao,
      cor: existing.cor,
      icone: existing.icone,
      ativos_vinculados: existing.ativos_count,
    },
    dados_novos: null,
  });

  return { deleted: true, status: 200 };
}
