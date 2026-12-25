import React, { useCallback, useEffect, useState } from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileText,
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
import { escapeCsvCell, formatDuration, monitoringModeLabel } from '../utils/validation';
import { GroupBadge, GroupSelect } from './GroupIcon';
import { PaginationBar } from './PaginationBar';

function formatLogDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getEffectiveDowntimeSeconds(
  log: Pick<AssetFailureLog, 'inicio_falha' | 'data_retorno' | 'fim_falha' | 'duracao_segundos'>,
  nowMs: number,
): number | null {
  const retorno = log.data_retorno ?? log.fim_falha;
  if (retorno) {
    if (log.duracao_segundos !== null && Number.isFinite(log.duracao_segundos)) {
      return log.duracao_segundos;
    }
    const startMs = Date.parse(log.inicio_falha);
    const endMs = Date.parse(retorno);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      return Math.max(1, Math.round((endMs - startMs) / 1000));
    }
    return null;
  }
  const startMs = Date.parse(log.inicio_falha);
  if (!Number.isFinite(startMs)) return null;
  return Math.max(0, Math.round((nowMs - startMs) / 1000));
}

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
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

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

  const hasOpenIncident = logs.some((l) => (l.data_retorno ?? l.fim_falha) === null);
  useEffect(() => {
    if (!hasOpenIncident) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasOpenIncident]);

  async function fetchAllFilteredForExport(): Promise<AssetFailureLog[]> {
    const res = await api.listFailureLogs({
      ativoId,
      grupoId,
      tipoMonitoramento,
      tipoEvento,
      status: statusFilter,
      startDate,
      endDate,
      search: search.trim(),
      page: 1,
      pageSize: 100,
    });
    return res.logs;
  }

  async function handleExportFailureCsv() {
    setExporting('csv');
    try {
      const rowsData = await fetchAllFilteredForExport();
      const exportNow = Date.now();
      const headers = [
        'ID',
        'Ativo',
        'IP',
        'Grupo',
        'Modo',
        'Evento',
        'Status',
        'Início da Falha',
        'Retorno da Atividade',
        'Duração (Downtime)',
        'Motivo / Detalhe',
      ];
      const csvRows = rowsData.map((log) => {
        const retorno = log.data_retorno ?? log.fim_falha;
        const isOpen = retorno === null;
        const elapsed = getEffectiveDowntimeSeconds(log, exportNow);
        const durationText = isOpen
          ? elapsed !== null
            ? `${formatDuration(elapsed)} (em andamento)`
            : 'Em andamento'
          : formatDuration(elapsed);
        return [
          log.id,
          log.ativo_nome,
          log.ativo_ip,
          log.grupo?.nome ?? 'Sem grupo',
          monitoringModeLabel(log.tipo_monitoramento),
          FAILURE_EVENT_META[log.tipo_evento]?.label ?? log.tipo_evento,
          isOpen ? 'Em andamento' : 'Resolvido',
          formatLogDateTime(log.inicio_falha),
          retorno ? formatLogDateTime(retorno) : 'Em andamento',
          durationText,
          log.mensagem_erro,
        ];
      });
      const csv = [headers, ...csvRows]
        .map((cols) => cols.map((c) => escapeCsvCell(c)).join(';'))
        .join('\n');
      const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `netpulse_falhas_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao exportar CSV de falhas.');
    } finally {
      setExporting(null);
    }
  }

  async function handleExportFailurePdf() {
    setExporting('pdf');
    try {
      const rowsData = await fetchAllFilteredForExport();
      const exportNow = Date.now();
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      doc.setFontSize(13);
      doc.text('NetPulse Local — Histórico de Falhas e Interrupções', 40, 38);
      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text(`Gerado em: ${formatLogDateTime(new Date().toISOString())} · Registros: ${rowsData.length}`, 40, 54);

      autoTable(doc, {
        startY: 66,
        head: [[
          'Ativo / IP',
          'Grupo',
          'Evento',
          'Início da Falha',
          'Retorno da Atividade',
          'Duração (Downtime)',
          'Motivo / Detalhe',
        ]],
        body: rowsData.map((log) => {
          const retorno = log.data_retorno ?? log.fim_falha;
          const isOpen = retorno === null;
          const elapsed = getEffectiveDowntimeSeconds(log, exportNow);
          const durationText = isOpen
            ? elapsed !== null
              ? `${formatDuration(elapsed)} (ativo)`
              : 'Em andamento'
            : formatDuration(elapsed);
          return [
            `${log.ativo_nome}\n${log.ativo_ip}`,
            log.grupo?.nome ?? 'Sem grupo',
            FAILURE_EVENT_META[log.tipo_evento]?.label ?? log.tipo_evento,
            formatLogDateTime(log.inicio_falha),
            retorno ? formatLogDateTime(retorno) : 'Em andamento',
            durationText,
            log.mensagem_erro,
          ];
        }),
        styles: { fontSize: 8, cellPadding: 5, valign: 'top' },
        headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });

      doc.save(`netpulse_falhas_${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao exportar PDF de falhas.');
    } finally {
      setExporting(null);
    }
  }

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
          <div className="flex flex-wrap items-center gap-2">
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
              disabled={exporting !== null || total === 0}
              onClick={() => void handleExportFailureCsv()}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{exporting === 'csv' ? 'Exportando...' : 'CSV'}</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null || total === 0}
              onClick={() => void handleExportFailurePdf()}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{exporting === 'pdf' ? 'Gerando PDF...' : 'PDF'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadLogs(false)}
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
                  <th className="py-3 px-4">Ativo / IP</th>
                  <th className="py-3 px-4">Evento</th>
                  <th className="py-3 px-4">Início da Falha</th>
                  <th className="py-3 px-4">Retorno da Atividade</th>
                  <th className="py-3 px-4">Duração (Downtime)</th>
                  <th className="py-3 px-4">Motivo / Detalhe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {logs.map((log) => {
                  const meta = FAILURE_EVENT_META[log.tipo_evento] ?? {
                    label: log.tipo_evento,
                    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                  };
                  const retornoIso = log.data_retorno ?? log.fim_falha;
                  const isOpen = retornoIso === null || log.status_incidente === 'EM_ANDAMENTO';
                  const effectiveSeconds = getEffectiveDowntimeSeconds(log, nowMs);
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{log.ativo_nome}</span>
                          <GroupBadge group={log.grupo} size="xs" />
                        </div>
                        <p className="text-xs font-mono text-slate-500 mt-0.5">
                          {log.ativo_ip} · <span className="font-sans">{monitoringModeLabel(log.tipo_monitoramento)}</span>
                        </p>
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
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap tabular-nums">
                        {formatLogDateTime(log.inicio_falha)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {isOpen ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-red-50 text-red-700 border-red-200">
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            <span>Em andamento</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                            <span>{formatLogDateTime(retornoIso)}</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs whitespace-nowrap tabular-nums">
                        {isOpen ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                            <span>{effectiveSeconds !== null ? formatDuration(effectiveSeconds) : 'Em andamento'}</span>
                          </span>
                        ) : (
                          <span className="text-slate-700 font-semibold">
                            {formatDuration(effectiveSeconds)}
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
              const retornoIso = log.data_retorno ?? log.fim_falha;
              const isOpen = retornoIso === null || log.status_incidente === 'EM_ANDAMENTO';
              const effectiveSeconds = getEffectiveDowntimeSeconds(log, nowMs);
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
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
                    <span className="text-slate-600">
                      Início: {formatLogDateTime(log.inicio_falha)}
                    </span>
                    {isOpen ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-sans font-semibold border bg-red-50 text-red-700 border-red-200">
                        Em andamento
                      </span>
                    ) : (
                      <span className="text-emerald-700 font-semibold">
                        Retorno: {formatLogDateTime(retornoIso)}
                      </span>
                    )}
                    <span className={isOpen ? 'text-amber-700 font-semibold' : 'text-slate-700 font-medium'}>
                      Downtime: {effectiveSeconds !== null ? formatDuration(effectiveSeconds) : '—'}
                    </span>
                  </div>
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
