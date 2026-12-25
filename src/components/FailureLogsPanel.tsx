import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCcw,
  Search,
  WifiOff,
} from 'lucide-react';
import type {
  AssetFailureLog,
  AssetGroup,
  FailureEventType,
  NetworkAsset,
} from '../types/models';
import { api } from '../services/api';
import { formatDuration, monitoringModeLabel } from '../utils/validation';
import { GroupBadge, GroupSelect } from './GroupIcon';
import { PaginationBar } from './PaginationBar';

interface FailureLogsPanelProps {
  assets?: NetworkAsset[];
  groups?: AssetGroup[];
  refreshSignal?: number;
}

const FAILURE_EVENT_META: Record<
  FailureEventType,
  { label: string; badgeClass: string }
> = {
  QUEDA: {
    label: 'Queda (Offline)',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
  },
  TIMEOUT: {
    label: 'Timeout ICMP',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
  },
  FALHA_SNMP: {
    label: 'Falha SNMP',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  FALHA_CLIENTE: {
    label: 'Falha Cliente',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  RECUPERACAO: {
    label: 'Recuperação',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
};

export function FailureLogsPanel({
  assets: propAssets,
  groups: propGroups,
  refreshSignal,
}: FailureLogsPanelProps) {
  const [logs, setLogs] = useState<AssetFailureLog[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [fetchedAssets, setFetchedAssets] = useState<NetworkAsset[]>([]);
  const [fetchedGroups, setFetchedGroups] = useState<AssetGroup[]>([]);

  const assetsList = propAssets ?? fetchedAssets;
  const groupsList = propGroups ?? fetchedGroups;

  // Filtros
  const [ativoId, setAtivoId] = useState('todos');
  const [grupoId, setGrupoId] = useState('todos');
  const [tipoMonitoramento, setTipoMonitoramento] = useState('todos');
  const [tipoEvento, setTipoEvento] = useState('todos');
  const [statusFilter, setStatusFilter] = useState('todos');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (propAssets && propGroups) return;
    let active = true;
    async function loadMeta() {
      try {
        const [aRes, gRes] = await Promise.all([
          propAssets ? Promise.resolve(null) : api.listAssets(),
          propGroups ? Promise.resolve(null) : api.listGroups(),
        ]);
        if (!active) return;
        if (aRes) setFetchedAssets(aRes.assets);
        if (gRes) setFetchedGroups(gRes.groups);
      } catch {
        // ignora erro secundário de metadados
      }
    }
    void loadMeta();
    return () => {
      active = false;
    };
  }, [propAssets, propGroups]);

  const loadLogs = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await api.listFailureLogs({
        ativoId,
        grupoId,
        tipoMonitoramento,
        tipoEvento,
        status: statusFilter,
        startDate,
        endDate,
        search: search.trim(),
        page,
        pageSize,
      });
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err: unknown) {
      console.error('[FailureLogsPanel] Falha ao atualizar histórico de falhas:', err);
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Erro ao carregar histórico de falhas.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [
    ativoId,
    grupoId,
    tipoMonitoramento,
    tipoEvento,
    statusFilter,
    startDate,
    endDate,
    search,
    page,
    pageSize,
  ]);

  useEffect(() => {
    void loadLogs(false);
  }, [loadLogs]);

  useEffect(() => {
    if (!refreshSignal || refreshSignal <= 0) return;
    void loadLogs(true);
  }, [refreshSignal, loadLogs]);

  const hasActiveFilters =
    ativoId !== 'todos' ||
    grupoId !== 'todos' ||
    tipoMonitoramento !== 'todos' ||
    tipoEvento !== 'todos' ||
    statusFilter !== 'todos' ||
    Boolean(startDate) ||
    Boolean(endDate) ||
    Boolean(search.trim());

  function resetFilters() {
    setAtivoId('todos');
    setGrupoId('todos');
    setTipoMonitoramento('todos');
    setTipoEvento('todos');
    setStatusFilter('todos');
    setStartDate('');
    setEndDate('');
    setSearch('');
    setPage(1);
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Header & Filtros */}
      <div className="p-4 border-b border-slate-200 bg-slate-50/50 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Histórico de Falhas e Interrupções
            </h2>
            <p className="text-xs text-slate-500">
              Registro consolidado em banco (<span className="font-mono">logs_falhas_ativos</span>) sem duplicações por ciclo, com cálculo automático de duração na recuperação.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Limpar Filtros</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Atualizar</span>
            </button>
          </div>
        </div>

        {/* Linha 1 de filtros: Ativo, Grupo, Período */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div>
            <label htmlFor="fail-asset" className="block text-[11px] font-medium text-slate-600 mb-1">
              Ativo
            </label>
            <select
              id="fail-asset"
              value={ativoId}
              onChange={(e) => {
                setAtivoId(e.target.value);
                setPage(1);
              }}
              className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="todos">Todos os ativos</option>
              {assetsList.map((a) => (
                <option key={a.id} value={String(a.id)}>
                  {a.name} ({a.ip_address})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="fail-group" className="block text-[11px] font-medium text-slate-600 mb-1">
              Grupo
            </label>
            <GroupSelect
              id="fail-group"
              ariaLabel="Filtrar falhas por grupo"
              value={grupoId}
              onChange={(next) => {
                setGrupoId(next);
                setPage(1);
              }}
              groups={groupsList}
              includeAllOption
              allLabel="Todos os grupos"
              noneValue="sem_grupo"
              noneLabel="Sem grupo"
              size="sm"
            />
          </div>

          <div>
            <label htmlFor="fail-start-date" className="block text-[11px] font-medium text-slate-600 mb-1">
              Período — Data inicial
            </label>
            <div className="relative">
              <Calendar
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="fail-start-date"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-[38px] pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 font-mono"
              />
            </div>
          </div>

          <div>
            <label htmlFor="fail-end-date" className="block text-[11px] font-medium text-slate-600 mb-1">
              Período — Data final
            </label>
            <div className="relative">
              <Calendar
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="fail-end-date"
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setPage(1);
                }}
                className="w-full min-h-[38px] pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 font-mono"
              />
            </div>
          </div>
        </div>

        {/* Linha 2 de filtros: Modo, Evento, Situação e Busca */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <select
            aria-label="Filtrar por modo de monitoramento"
            value={tipoMonitoramento}
            onChange={(e) => {
              setTipoMonitoramento(e.target.value);
              setPage(1);
            }}
            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="todos">Todos os modos</option>
            <option value="SNMP_PING">Telemetria SNMP + Ping</option>
            <option value="CLIENTE_PING">Telemetria Cliente + Ping</option>
            <option value="SOMENTE_PING">Somente Ping</option>
          </select>

          <select
            aria-label="Filtrar por tipo de evento"
            value={tipoEvento}
            onChange={(e) => {
              setTipoEvento(e.target.value);
              setPage(1);
            }}
            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="todos">Todos os tipos de falha</option>
            <option value="QUEDA">Queda (Offline)</option>
            <option value="TIMEOUT">Timeout ICMP</option>
            <option value="FALHA_SNMP">Falha SNMP</option>
            <option value="FALHA_CLIENTE">Falha Cliente</option>
          </select>

          <select
            aria-label="Filtrar por situação da falha"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="todos">Todas as situações</option>
            <option value="abertas">Em andamento (ativas)</option>
            <option value="resolvidas">Resolvidas / Recuperadas</option>
          </select>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Buscar ativo, IP ou erro..."
              className="w-full min-h-[38px] pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="m-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="p-8 space-y-3" aria-busy="true">
          <div className="h-10 bg-slate-100 rounded animate-pulse" />
          <div className="h-10 bg-slate-100 rounded animate-pulse" />
          <div className="h-10 bg-slate-100 rounded animate-pulse" />
        </div>
      ) : logs.length === 0 ? (
        <div className="p-10 text-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold text-slate-800">
            Nenhuma falha ou interrupção registrada para este filtro
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Quando algum ativo perder conectividade ICMP, SNMP ou comunicação com o agente cliente, o evento será registrado aqui automaticamente.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Início / Fim</th>
                  <th className="py-3 px-4">Ativo &amp; Grupo</th>
                  <th className="py-3 px-4">Modo</th>
                  <th className="py-3 px-4">Evento</th>
                  <th className="py-3 px-4">Duração</th>
                  <th className="py-3 px-4">Detalhe Técnico</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {logs.map((log) => {
                  const meta = FAILURE_EVENT_META[log.tipo_evento] ?? {
                    label: log.tipo_evento,
                    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                  };
                  const isOpen = log.fim_falha === null;
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap tabular-nums">
                        <div>{new Date(log.inicio_falha).toLocaleString('pt-BR')}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {log.fim_falha
                            ? `Fim: ${new Date(log.fim_falha).toLocaleString('pt-BR')}`
                            : 'Ainda em andamento'}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{log.ativo_nome}</span>
                          <GroupBadge group={log.grupo} size="xs" />
                        </div>
                        <p className="text-xs font-mono text-slate-500 mt-0.5">{log.ativo_ip}</p>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {monitoringModeLabel(log.tipo_monitoramento)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.badgeClass}`}
                        >
                          {log.tipo_evento === 'QUEDA' || log.tipo_evento === 'TIMEOUT' ? (
                            <WifiOff className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs whitespace-nowrap tabular-nums">
                        {isOpen ? (
                          <span className="inline-flex items-center gap-1 text-red-600 font-semibold">
                            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Em andamento</span>
                          </span>
                        ) : (
                          <span className="text-slate-700 font-medium">
                            {formatDuration(log.duracao_segundos)}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 leading-relaxed max-w-md">
                        {log.mensagem_erro}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="lg:hidden divide-y divide-slate-200">
            {logs.map((log) => {
              const meta = FAILURE_EVENT_META[log.tipo_evento] ?? {
                label: log.tipo_evento,
                badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
              };
              return (
                <div key={log.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-sm text-slate-900">
                          {log.ativo_nome}
                        </span>
                        <GroupBadge group={log.grupo} size="xs" />
                      </div>
                      <p className="text-xs font-mono text-slate-500">
                        {log.ativo_ip} · {monitoringModeLabel(log.tipo_monitoramento)}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${meta.badgeClass}`}
                    >
                      {meta.label}
                    </span>
                  </div>
                  <p className="text-xs font-mono text-slate-600 tabular-nums">
                    Início: {new Date(log.inicio_falha).toLocaleString('pt-BR')} ·{' '}
                    {log.fim_falha
                      ? `Duração: ${formatDuration(log.duracao_segundos)}`
                      : 'Em andamento'}
                  </p>
                  <p className="text-xs text-slate-700 leading-relaxed">{log.mensagem_erro}</p>
                </div>
              );
            })}
          </div>

          <PaginationBar
            totalItems={total}
            currentPage={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            itemLabel="registros de falhas"
          />
        </>
      )}
    </div>
  );
}
