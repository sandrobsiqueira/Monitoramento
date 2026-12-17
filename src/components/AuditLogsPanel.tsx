import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { AuditAction, AuditLogRecord } from '../types/models';
import { api } from '../services/api';

const ACTION_BADGES: Record<AuditAction, { label: string; className: string }> = {
  CREATE: {
    label: 'CREATE',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  UPDATE: {
    label: 'UPDATE',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  DELETE: {
    label: 'DELETE',
    className: 'bg-red-50 text-red-700 border-red-200',
  },
};

function formatFieldValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Sim' : 'Não';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function summarizeAuditChange(log: AuditLogRecord): string {
  const prev = log.dados_anteriores ?? {};
  const next = log.dados_novos ?? {};
  const nameHint =
    log.entidade === 'ConfiguracaoSMTP'
      ? String(next.host || prev.host || 'Servidor SMTP')
      : String(next.nome ?? prev.nome ?? `#${log.entidade_id}`);

  if (log.acao === 'CREATE') {
    const extra = next.ip_address
      ? ` (${String(next.ip_address)})`
      : next.cidr
        ? ` (${String(next.cidr)})`
        : next.ip_inicial && next.ip_final
          ? ` (${String(next.ip_inicial)} - ${String(next.ip_final)})`
          : '';
    const grp = next.grupo_nome ? ` · Grupo: ${String(next.grupo_nome)}` : '';
    return `Criou ${log.entidade} "${nameHint}"${extra}${grp}`;
  }

  if (log.acao === 'DELETE') {
    const extra = prev.ip_address
      ? ` (${String(prev.ip_address)})`
      : prev.cidr
        ? ` (${String(prev.cidr)})`
        : prev.ip_inicial && prev.ip_final
          ? ` (${String(prev.ip_inicial)} - ${String(prev.ip_final)})`
          : '';
    return `Excluiu ${log.entidade} "${nameHint}"${extra}`;
  }

  // UPDATE: lista exatamente os campos que mudaram
  const keys = Array.from(new Set([...Object.keys(prev), ...Object.keys(next)]));
  const changes: string[] = [];
  for (const key of keys) {
    if (key === 'updated_at' || key === 'id') continue;
    const before = formatFieldValue(prev[key]);
    const after = formatFieldValue(next[key]);
    if (before !== after) {
      changes.push(`${key}: ${before} → ${after}`);
    }
  }
  if (changes.length === 0) {
    return `Atualizou ${log.entidade} "${nameHint}"`;
  }
  return `"${nameHint}" — ${changes.slice(0, 3).join(' · ')}${changes.length > 3 ? ` (+${changes.length - 3})` : ''}`;
}

export function AuditLogsPanel() {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [entidade, setEntidade] = useState('todas');
  const [acao, setAcao] = useState('todas');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  async function loadAudit(targetPage = page) {
    setLoading(true);
    try {
      const res = await api.listAuditLogs({
        entidade,
        acao,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        search: search.trim() || undefined,
        page: targetPage,
        pageSize: 20,
      });
      setLogs(res.logs);
      setTotal(res.total);
      setPage(res.page);
      setTotalPages(res.totalPages);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAudit(1);
  }, [entidade, acao, startDate, endDate]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    void loadAudit(1);
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Cabeçalho informativo + filtros */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-sky-600" aria-hidden="true" />
          <p className="text-xs font-semibold text-slate-800">
            Trilha de Auditoria Imutável (Somente Leitura)
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span>
            Registros encontrados: <strong className="text-slate-800">{total}</strong>
          </span>
          <button
            type="button"
            onClick={() => void loadAudit(page)}
            className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* Filtros */}
      <form
        onSubmit={handleSearchSubmit}
        className="p-4 border-b border-slate-200 bg-slate-50/40 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5"
      >
        <select
          aria-label="Filtrar por entidade"
          value={entidade}
          onChange={(e) => setEntidade(e.target.value)}
          className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
        >
          <option value="todas">Todas as entidades</option>
          <option value="GrupoAtivo">GrupoAtivo</option>
          <option value="Ativo">Ativo</option>
          <option value="FaixaFavorita">FaixaFavorita</option>
          <option value="ConfiguracaoSMTP">ConfiguracaoSMTP</option>
          <option value="BackupSistema">BackupSistema</option>
        </select>

        <select
          aria-label="Filtrar por ação"
          value={acao}
          onChange={(e) => setAcao(e.target.value)}
          className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
        >
          <option value="todas">Todas as ações</option>
          <option value="CREATE">CREATE (Criação)</option>
          <option value="UPDATE">UPDATE (Edição)</option>
          <option value="DELETE">DELETE (Exclusão)</option>
        </select>

        <input
          type="date"
          aria-label="Data inicial"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
        />

        <input
          type="date"
          aria-label="Data final"
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
          className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
        />

        <div className="relative lg:col-span-2 flex gap-2">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar usuário, nome, IP..."
              className="w-full min-h-[38px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
          </div>
          <button
            type="submit"
            className="min-h-[38px] px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 cursor-pointer whitespace-nowrap"
          >
            Filtrar
          </button>
        </div>
      </form>

      {/* Tabela de Auditoria */}
      {loading ? (
        <div className="p-8 space-y-3" aria-busy="true">
          <div className="h-10 bg-slate-100 rounded animate-pulse" />
          <div className="h-10 bg-slate-100 rounded animate-pulse" />
        </div>
      ) : logs.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-500">
          Nenhum registro de auditoria encontrado para os filtros selecionados.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">Data / Hora</th>
                <th className="py-3 px-4">Usuário / Origem</th>
                <th className="py-3 px-4">Entidade</th>
                <th className="py-3 px-4">Ação</th>
                <th className="py-3 px-4">Resumo / Antes e Depois</th>
                <th className="py-3 px-4 text-right">Detalhes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {logs.map((log) => {
                const badge = ACTION_BADGES[log.acao];
                const isExpanded = expandedId === log.id;
                return (
                  <React.Fragment key={log.id}>
                    <tr className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap tabular-nums">
                        {new Date(log.created_at).toLocaleString('pt-BR')}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <p className="font-semibold text-slate-900">{log.usuario_nome}</p>
                        {log.ip_origem && (
                          <p className="text-[11px] font-mono text-slate-500">IP {log.ip_origem}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-semibold text-slate-800">{log.entidade}</span>
                        <span className="ml-1 font-mono text-slate-500">#{log.entidade_id}</span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-700 leading-relaxed max-w-md">
                        {summarizeAuditChange(log)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : log.id)}
                          className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>{isExpanded ? 'Ocultar' : 'Antes / Depois'}</span>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/70">
                        <td colSpan={6} className="px-4 py-3">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                              <p className="text-[11px] font-semibold text-slate-500 uppercase mb-1">
                                Dados Anteriores (Antes)
                              </p>
                              <pre className="p-3 rounded-lg bg-white border border-slate-200 font-mono text-[11px] text-slate-700 overflow-x-auto whitespace-pre-wrap">
                                {log.dados_anteriores
                                  ? JSON.stringify(log.dados_anteriores, null, 2)
                                  : '— (Novo registro)'}
                              </pre>
                            </div>
                            <div>
                              <p className="text-[11px] font-semibold text-slate-500 uppercase mb-1">
                                Dados Novos (Depois)
                              </p>
                              <pre className="p-3 rounded-lg bg-white border border-slate-200 font-mono text-[11px] text-slate-700 overflow-x-auto whitespace-pre-wrap">
                                {log.dados_novos
                                  ? JSON.stringify(log.dados_novos, null, 2)
                                  : '— (Registro excluído)'}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Paginação */}
      {totalPages > 1 && (
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex items-center justify-between text-xs text-slate-600">
          <span>
            Página <strong>{page}</strong> de <strong>{totalPages}</strong>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => void loadAudit(page - 1)}
              className="min-h-[32px] px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Anterior</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => void loadAudit(page + 1)}
              className="min-h-[32px] px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Próxima</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
