import type { Request } from 'express';
import type {
  AuditAction,
  AuditLogListResponse,
  AuditLogRecord,
  UserRecord,
} from '../types/models';
import { db } from './db';

export interface AuditContext {
  usuario_id?: number | null;
  usuario_nome?: string;
  ip_origem?: string | null;
}

interface RawAuditRow {
  id: number;
  usuario_id: number | null;
  usuario_nome: string;
  entidade: string;
  entidade_id: number;
  acao: AuditAction;
  dados_anteriores: string | null;
  dados_novos: string | null;
  ip_origem: string | null;
  created_at: string;
}

function safeParseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function extractAuditContext(
  req: Request & { authUser?: UserRecord },
): AuditContext {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp =
    typeof forwarded === 'string' && forwarded.trim()
      ? forwarded.split(',')[0].trim()
      : req.socket.remoteAddress ?? null;
  const cleanIp = rawIp ? rawIp.replace(/^::ffff:/, '') : null;

  if (req.authUser) {
    return {
      usuario_id: req.authUser.id,
      usuario_nome: `${req.authUser.full_name} (${req.authUser.login_id})`,
      ip_origem: cleanIp,
    };
  }

  return {
    usuario_id: null,
    usuario_nome: 'sistema',
    ip_origem: cleanIp,
  };
}

/**
 * Grava um registro imutável de auditoria na tabela `auditoria_logs`.
 * A aplicação não expõe operações de UPDATE ou DELETE nesta tabela.
 */
export function recordAuditLog(params: {
  context?: AuditContext;
  entidade: 'GrupoAtivo' | 'Ativo' | string;
  entidade_id: number;
  acao: AuditAction;
  dados_anteriores?: Record<string, unknown> | null;
  dados_novos?: Record<string, unknown> | null;
}): number {
  const ctx = params.context ?? {};
  const usuarioId = ctx.usuario_id ?? null;
  const usuarioNome = ctx.usuario_nome?.trim() || 'sistema';
  const ipOrigem = ctx.ip_origem ?? null;
  const prevJson =
    params.dados_anteriores !== undefined && params.dados_anteriores !== null
      ? JSON.stringify(params.dados_anteriores)
      : null;
  const nextJson =
    params.dados_novos !== undefined && params.dados_novos !== null
      ? JSON.stringify(params.dados_novos)
      : null;

  const info = db
    .prepare(
      `INSERT INTO auditoria_logs (
         usuario_id, usuario_nome, entidade, entidade_id, acao,
         dados_anteriores, dados_novos, ip_origem, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      usuarioId,
      usuarioNome,
      params.entidade,
      params.entidade_id,
      params.acao,
      prevJson,
      nextJson,
      ipOrigem,
      new Date().toISOString(),
    );

  return Number(info.lastInsertRowid);
}

export interface ListAuditLogsParams {
  entidade?: string;
  acao?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export function listAuditLogs(params: ListAuditLogsParams = {}): AuditLogListResponse {
  const conditions: string[] = [];
  const values: Array<string | number> = [];

  if (params.entidade && params.entidade !== 'todas') {
    conditions.push('entidade = ?');
    values.push(params.entidade);
  }

  if (params.acao && ['CREATE', 'UPDATE', 'DELETE'].includes(params.acao)) {
    conditions.push('acao = ?');
    values.push(params.acao);
  }

  if (params.startDate && /^\d{4}-\d{2}-\d{2}/.test(params.startDate.trim())) {
    const startIso = params.startDate.trim().length === 10
      ? `${params.startDate.trim()}T00:00:00.000Z`
      : params.startDate.trim();
    conditions.push('created_at >= ?');
    values.push(startIso);
  }

  if (params.endDate && /^\d{4}-\d{2}-\d{2}/.test(params.endDate.trim())) {
    const endIso = params.endDate.trim().length === 10
      ? `${params.endDate.trim()}T23:59:59.999Z`
      : params.endDate.trim();
    conditions.push('created_at <= ?');
    values.push(endIso);
  }

  if (params.search && params.search.trim()) {
    const like = `%${params.search.trim()}%`;
    conditions.push(
      '(usuario_nome LIKE ? OR entidade LIKE ? OR COALESCE(dados_anteriores, \'\') LIKE ? OR COALESCE(dados_novos, \'\') LIKE ?)',
    );
    values.push(like, like, like, like);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const pageSize = Math.max(5, Math.min(100, Math.round(Number(params.pageSize) || 25)));
  const page = Math.max(1, Math.round(Number(params.page) || 1));

  const countRow = db
    .prepare(`SELECT COUNT(*) as total FROM auditoria_logs ${whereClause}`)
    .get(...values) as { total: number };
  const total = Number(countRow.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * pageSize;

  const rows = db
    .prepare(
      `SELECT * FROM auditoria_logs
       ${whereClause}
       ORDER BY id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...values, pageSize, offset) as RawAuditRow[];

  const logs: AuditLogRecord[] = rows.map((row) => ({
    id: row.id,
    usuario_id: row.usuario_id,
    usuario_nome: row.usuario_nome,
    entidade: row.entidade,
    entidade_id: row.entidade_id,
    acao: row.acao,
    dados_anteriores: safeParseJson(row.dados_anteriores),
    dados_novos: safeParseJson(row.dados_novos),
    ip_origem: row.ip_origem,
    created_at: row.created_at,
  }));

  return {
    logs,
    total,
    page: safePage,
    pageSize,
    totalPages,
  };
}
