import type {
  ScanFavoriteRange,
  ScanFavoriteRangePayload,
  ScanFavoriteType,
} from '../types/models';
import { validateScanFavoriteInput } from '../utils/validation';
import { recordAuditLog, type AuditContext } from './auditService';
import { db, mapScanFavoriteRow, type RawScanFavoriteRow } from './db';

function queryFavoriteById(id: number): ScanFavoriteRange | null {
  const row = db
    .prepare('SELECT * FROM faixas_varredura_favoritas WHERE id = ?')
    .get(id) as RawScanFavoriteRow | undefined;
  return row ? mapScanFavoriteRow(row) : null;
}

function buildFavoriteAuditSnapshot(fav: ScanFavoriteRange): Record<string, unknown> {
  return {
    id: fav.id,
    nome: fav.nome,
    tipo: fav.tipo,
    cidr: fav.cidr,
    ip_inicial: fav.ip_inicial,
    ip_final: fav.ip_final,
    descricao: fav.descricao,
  };
}

export function listScanFavorites(): ScanFavoriteRange[] {
  const rows = db
    .prepare('SELECT * FROM faixas_varredura_favoritas ORDER BY nome COLLATE NOCASE ASC')
    .all() as RawScanFavoriteRow[];
  return rows.map(mapScanFavoriteRow);
}

export function createScanFavorite(
  payload: ScanFavoriteRangePayload,
  auditContext?: AuditContext,
): { favorite?: ScanFavoriteRange; error?: string; status?: number } {
  const normalizedTipo = String(payload.tipo ?? '').toUpperCase() as ScanFavoriteType;
  const normalizedPayload: ScanFavoriteRangePayload = {
    nome: String(payload.nome ?? '').trim(),
    tipo: normalizedTipo,
    cidr: normalizedTipo === 'CIDR' ? String(payload.cidr ?? '').trim() : null,
    ip_inicial: normalizedTipo === 'FAIXA' ? String(payload.ip_inicial ?? '').trim() : null,
    ip_final: normalizedTipo === 'FAIXA' ? String(payload.ip_final ?? '').trim() : null,
    descricao: String(payload.descricao ?? '').trim(),
  };

  const err = validateScanFavoriteInput(normalizedPayload);
  if (err) return { error: err, status: 400 };

  const dup = db
    .prepare('SELECT id FROM faixas_varredura_favoritas WHERE lower(nome) = lower(?)')
    .get(normalizedPayload.nome) as { id: number } | undefined;
  if (dup) {
    return {
      error: `Já existe uma faixa favorita com o nome "${normalizedPayload.nome}".`,
      status: 409,
    };
  }

  const nowIso = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO faixas_varredura_favoritas (nome, tipo, cidr, ip_inicial, ip_final, descricao, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      normalizedPayload.nome,
      normalizedPayload.tipo,
      normalizedPayload.cidr,
      normalizedPayload.ip_inicial,
      normalizedPayload.ip_final,
      normalizedPayload.descricao ?? '',
      nowIso,
      nowIso,
    );

  const created = queryFavoriteById(Number(info.lastInsertRowid))!;

  recordAuditLog({
    context: auditContext,
    entidade: 'FaixaFavorita',
    entidade_id: created.id,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: buildFavoriteAuditSnapshot(created),
  });

  return { favorite: created, status: 201 };
}

export function updateScanFavorite(
  id: number,
  payload: Partial<ScanFavoriteRangePayload>,
  auditContext?: AuditContext,
): { favorite?: ScanFavoriteRange; error?: string; status?: number } {
  const existing = queryFavoriteById(id);
  if (!existing) {
    return { error: 'Faixa favorita não encontrada.', status: 404 };
  }

  const nextTipo = (
    payload.tipo !== undefined ? String(payload.tipo).toUpperCase() : existing.tipo
  ) as ScanFavoriteType;

  const merged: ScanFavoriteRangePayload = {
    nome: payload.nome !== undefined ? String(payload.nome).trim() : existing.nome,
    tipo: nextTipo,
    cidr:
      nextTipo === 'CIDR'
        ? payload.cidr !== undefined
          ? String(payload.cidr ?? '').trim()
          : (existing.cidr ?? '')
        : null,
    ip_inicial:
      nextTipo === 'FAIXA'
        ? payload.ip_inicial !== undefined
          ? String(payload.ip_inicial ?? '').trim()
          : (existing.ip_inicial ?? '')
        : null,
    ip_final:
      nextTipo === 'FAIXA'
        ? payload.ip_final !== undefined
          ? String(payload.ip_final ?? '').trim()
          : (existing.ip_final ?? '')
        : null,
    descricao:
      payload.descricao !== undefined ? String(payload.descricao).trim() : existing.descricao,
  };

  const err = validateScanFavoriteInput(merged);
  if (err) return { error: err, status: 400 };

  const dup = db
    .prepare('SELECT id FROM faixas_varredura_favoritas WHERE lower(nome) = lower(?) AND id != ?')
    .get(merged.nome, id) as { id: number } | undefined;
  if (dup) {
    return {
      error: `Já existe outra faixa favorita com o nome "${merged.nome}".`,
      status: 409,
    };
  }

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE faixas_varredura_favoritas
     SET nome = ?, tipo = ?, cidr = ?, ip_inicial = ?, ip_final = ?, descricao = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    merged.nome,
    merged.tipo,
    merged.cidr,
    merged.ip_inicial,
    merged.ip_final,
    merged.descricao ?? '',
    nowIso,
    id,
  );

  const updated = queryFavoriteById(id)!;

  recordAuditLog({
    context: auditContext,
    entidade: 'FaixaFavorita',
    entidade_id: id,
    acao: 'UPDATE',
    dados_anteriores: buildFavoriteAuditSnapshot(existing),
    dados_novos: buildFavoriteAuditSnapshot(updated),
  });

  return { favorite: updated, status: 200 };
}

export function deleteScanFavorite(
  id: number,
  auditContext?: AuditContext,
): { deleted: boolean; error?: string; status?: number } {
  const existing = queryFavoriteById(id);
  if (!existing) {
    return { deleted: false, error: 'Faixa favorita não encontrada.', status: 404 };
  }

  db.prepare('DELETE FROM faixas_varredura_favoritas WHERE id = ?').run(id);

  recordAuditLog({
    context: auditContext,
    entidade: 'FaixaFavorita',
    entidade_id: id,
    acao: 'DELETE',
    dados_anteriores: buildFavoriteAuditSnapshot(existing),
    dados_novos: null,
  });

  return { deleted: true, status: 200 };
}
