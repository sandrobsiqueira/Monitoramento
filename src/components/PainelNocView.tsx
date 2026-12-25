import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns3,
  History,
  LogOut,
  Maximize2,
  Minimize2,
  Moon,
  Network,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  Sun,
  WifiOff,
} from 'lucide-react';
import type {
  AssetGroup,
  MonitoringSnapshotResponse,
  NetworkAsset,
  UserRecord,
} from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { api } from '../services/api';
import { canManageAssets, roleLabel } from '../utils/validation';
import {
  createChainedPollScheduler,
  getPainelGridClass,
  getVisiblePageNumbers,
  loadPainelColumns,
  loadPainelDockPosition,
  loadPainelPageSize,
  loadPainelSortFaults,
  PAINEL_REFRESH_INTERVAL_MS,
  savePainelColumns,
  savePainelDockPosition,
  savePainelPageSize,
  savePainelSortFaults,
  sortPainelAssets,
  summarizeAssetsByGroup,
  VALID_PAINEL_COLUMNS,
  VALID_PAINEL_PAGE_SIZES,
  type ChainedPollScheduler,
  type PainelColumnOption,
  type PainelDockPosition,
  type PainelKpiFilter,
  type PainelPageSizeOption,
} from '../utils/painelNoc';
import { FailureLogsPanel } from './FailureLogsPanel';
import { GroupSelect } from './GroupIcon';
import pkg from '../../package.json';

const APP_VERSION = pkg.version;
const CURRENT_YEAR = new Date().getFullYear();

interface PainelNocViewProps {
  user: UserRecord;
  snapshot: MonitoringSnapshotResponse | null;
  groups: AssetGroup[];
  loading: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onLogout: () => void;
  onSnapshotUpdated: (snapshot: MonitoringSnapshotResponse) => void;
  onGroupsUpdated: (groups: AssetGroup[]) => void;
  onSessionExpired: () => void;
  onToggleEngine: (running: boolean) => Promise<void>;
  onSelectAsset: (asset: NetworkAsset) => void;
  onPausedChange?: (paused: boolean) => void;
  onRefreshTick?: () => void;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function PainelNocView({
  user,
  snapshot,
  groups,
  loading,
  theme,
  onToggleTheme,
  onLogout,
  onSnapshotUpdated,
  onGroupsUpdated,
  onSessionExpired,
  onToggleEngine,
  onSelectAsset,
  onPausedChange,
  onRefreshTick,
}: PainelNocViewProps) {
  const isDark = theme === 'dark';
  const canOperate = canManageAssets(user.role);

  const [activeTab, setActiveTab] = useState<'live' | 'failures'>('live');
  const [kpiFilter, setKpiFilter] = useState<PainelKpiFilter>('todos');
  const [groupFilter, setGroupFilter] = useState<string>('todos');
  const [search, setSearch] = useState('');
  const [columns, setColumns] = useState<PainelColumnOption>(loadPainelColumns);
  const [pageSize, setPageSize] = useState<PainelPageSizeOption>(loadPainelPageSize);
  const [sortFaultsFirst, setSortFaultsFirst] = useState<boolean>(loadPainelSortFaults);
  const [dockPosition, setDockPosition] = useState<PainelDockPosition>(loadPainelDockPosition);
  const [dockMenuOpen, setDockMenuOpen] = useState(false);
  const dockMenuRef = useRef<HTMLDivElement | null>(null);
  const [page, setPage] = useState(1);
  const [checkingAll, setCheckingAll] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [localPaused, setLocalPaused] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);

  const schedulerRef = useRef<ChainedPollScheduler | null>(null);
  const onSnapshotUpdatedRef = useRef(onSnapshotUpdated);
  onSnapshotUpdatedRef.current = onSnapshotUpdated;
  const onGroupsUpdatedRef = useRef(onGroupsUpdated);
  onGroupsUpdatedRef.current = onGroupsUpdated;
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;
  const onRefreshTickRef = useRef(onRefreshTick);
  onRefreshTickRef.current = onRefreshTick;

  const fetchLiveCycle = async (forceProbe: boolean): Promise<void> => {
    const [freshSnapshot, freshGroups] = await Promise.all([
      forceProbe && canOperate ? api.checkAllAssetsNow() : api.getMonitoringSnapshot(),
      api.listGroups().catch((err) => {
        console.error('[Painel NOC] Erro transitório ao atualizar grupos:', err);
        return null;
      }),
    ]);

    onSnapshotUpdatedRef.current(freshSnapshot);
    if (freshGroups) {
      onGroupsUpdatedRef.current(freshGroups.groups);
    }
    setLastSyncAt(freshSnapshot.serverTime ?? new Date().toISOString());
    setRefreshSignal((n) => n + 1);
    onRefreshTickRef.current?.();
  };

  useEffect(() => {
    const scheduler = createChainedPollScheduler(
      () => fetchLiveCycle(false),
      {
        intervalMs: PAINEL_REFRESH_INTERVAL_MS,
        onError: (err) => {
          console.error('[Painel NOC] Falha na atualização automática em tempo real:', err);
          if (err instanceof Error && err.message.includes('Sessão')) {
            onSessionExpiredRef.current();
          }
        },
      },
    );
    schedulerRef.current = scheduler;
    scheduler.start();

    return () => {
      scheduler.stop();
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null;
      }
    };
  }, [user.id]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  useEffect(() => {
    if (!dockMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dockMenuRef.current && !dockMenuRef.current.contains(e.target as Node)) {
        setDockMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDockMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [dockMenuOpen]);

  const allAssets = snapshot?.assets ?? [];
  const summary = snapshot?.summary ?? {
    total: 0,
    online: 0,
    alerta: 0,
    offline: 0,
    servidores: 0,
    switches: 0,
    perifericos: 0,
    byGroup: [],
  };
  const groupSummary = useMemo(
    () =>
      summary.byGroup && summary.byGroup.length > 0
        ? summary.byGroup
        : summarizeAssetsByGroup(allAssets, groups),
    [summary.byGroup, allAssets, groups],
  );
  const faultCount = summary.alerta + summary.offline;
  const engineRunning = snapshot?.engineRunning ?? true;
  const isPaused = localPaused || !engineRunning;

  const filteredAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = allAssets.filter((asset) => {
      if (kpiFilter === 'online' && asset.status !== 'online') return false;
      if (kpiFilter === 'alerta' && asset.status !== 'alerta') return false;
      if (kpiFilter === 'offline' && asset.status !== 'offline') return false;
      if (kpiFilter === 'falha' && asset.status === 'online') return false;

      if (groupFilter === 'sem_grupo' && asset.grupo_id) return false;
      if (
        groupFilter !== 'todos' &&
        groupFilter !== 'sem_grupo' &&
        String(asset.grupo_id ?? '') !== groupFilter
      ) {
        return false;
      }

      if (!q) return true;
      return (
        asset.name.toLowerCase().includes(q) ||
        asset.ip_address.toLowerCase().includes(q) ||
        asset.location.toLowerCase().includes(q) ||
        (asset.grupo?.nome.toLowerCase().includes(q) ?? false)
      );
    });
    return sortPainelAssets(list, sortFaultsFirst);
  }, [allAssets, kpiFilter, groupFilter, search, sortFaultsFirst]);

  const totalItems = filteredAssets.length;
  const numericPageSize = pageSize === 'all' ? Math.max(1, totalItems) : pageSize;
  const totalPages = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(totalItems / numericPageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    setPage(1);
  }, [kpiFilter, groupFilter, search, pageSize]);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const paginatedAssets = useMemo(() => {
    if (pageSize === 'all') return filteredAssets;
    const startIdx = (safePage - 1) * pageSize;
    return filteredAssets.slice(startIdx, startIdx + pageSize);
  }, [filteredAssets, pageSize, safePage]);

  const startItemIndex = totalItems === 0 ? 0 : pageSize === 'all' ? 1 : (safePage - 1) * pageSize + 1;
  const endItemIndex =
    totalItems === 0 ? 0 : pageSize === 'all' ? totalItems : Math.min(safePage * pageSize, totalItems);

  const visiblePages = useMemo(
    () => getVisiblePageNumbers(safePage, totalPages),
    [safePage, totalPages],
  );

  function handleColumnsChange(next: PainelColumnOption) {
    setColumns(next);
    savePainelColumns(next);
  }

  function handlePageSizeChange(next: PainelPageSizeOption) {
    setPageSize(next);
    savePainelPageSize(next);
  }

  function handleToggleSortFaults() {
    setSortFaultsFirst((prev) => {
      const next = !prev;
      savePainelSortFaults(next);
      return next;
    });
  }

  function handleChangeDockPosition(next: PainelDockPosition) {
    setDockPosition(next);
    savePainelDockPosition(next);
    setDockMenuOpen(false);
  }

  const dockOptions: Array<{
    id: PainelDockPosition;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'left', label: 'Esquerda', Icon: PanelLeft },
    { id: 'top', label: 'Em cima (Superior)', Icon: PanelTop },
    { id: 'right', label: 'Direita', Icon: PanelRight },
    { id: 'bottom', label: 'Embaixo (Inferior)', Icon: PanelBottom },
  ];
  const ActiveDockIcon =
    dockOptions.find((opt) => opt.id === dockPosition)?.Icon ?? PanelLeft;
  const isHorizontalDock = dockPosition === 'top' || dockPosition === 'bottom';
  const bodyLayoutClass =
    dockPosition === 'right'
      ? 'flex-1 flex flex-col lg:flex-row-reverse min-h-0'
      : dockPosition === 'top'
        ? 'flex-1 flex flex-col min-h-0'
        : dockPosition === 'bottom'
          ? 'flex-1 flex flex-col-reverse min-h-0'
          : 'flex-1 flex flex-col lg:flex-row min-h-0';
  const dockAsideClass =
    dockPosition === 'top'
      ? 'w-full bg-white border-b border-slate-200 flex flex-col lg:flex-row lg:items-stretch shrink-0'
      : dockPosition === 'bottom'
        ? 'w-full bg-white border-t border-slate-200 flex flex-col lg:flex-row lg:items-stretch shrink-0 sticky bottom-0 z-20'
        : dockPosition === 'right'
          ? 'w-full lg:w-64 bg-white border-b lg:border-b-0 lg:border-l border-slate-200 flex flex-col shrink-0 lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)]'
          : 'w-full lg:w-64 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col shrink-0 lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)]';
  const kpiGridClass = isHorizontalDock
    ? 'flex-1 p-2.5 sm:px-4 grid grid-cols-2 lg:grid-cols-4 gap-2.5 items-stretch'
    : 'flex-1 overflow-y-auto p-3 sm:p-4 grid grid-cols-2 lg:grid-cols-1 gap-3 content-start';
  const kpiCardPadding = isHorizontalDock ? 'p-2.5 sm:px-3.5 sm:py-2.5' : 'p-3.5';
  const kpiNumberClass = isHorizontalDock
    ? 'mt-0.5 font-display text-2xl font-bold tabular-nums leading-none'
    : 'mt-1 font-display text-3xl font-bold tabular-nums leading-none';
  const kpiSubtitleClass = isHorizontalDock
    ? 'mt-1 text-[11px] text-slate-500 truncate'
    : 'mt-2 text-[11px] text-slate-500 truncate';
  const dockActionsClass = isHorizontalDock
    ? 'p-2.5 sm:px-3 border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-row lg:flex-col justify-center gap-2 shrink-0 lg:w-44'
    : 'p-3 border-t border-slate-200 space-y-2 shrink-0';

  async function handleTogglePause() {
    const scheduler = schedulerRef.current;
    if (!isPaused) {
      scheduler?.pause();
      setLocalPaused(true);
      onPausedChange?.(true);
      return;
    }

    setLocalPaused(false);
    onPausedChange?.(false);
    if (canOperate && !engineRunning) {
      try {
        await onToggleEngine(true);
      } catch (err) {
        console.error('[Painel NOC] Erro ao retomar motor de coleta no servidor:', err);
      }
    }
    scheduler?.resume();
  }

  async function handleRefreshAction() {
    const scheduler = schedulerRef.current;
    setCheckingAll(true);
    try {
      if (scheduler) {
        await scheduler.triggerNow(() => fetchLiveCycle(canOperate));
      } else {
        await fetchLiveCycle(canOperate);
      }
    } catch (err) {
      console.error('[Painel NOC] Erro ao executar verificação imediata:', err);
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleToggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignora restrições do navegador
    }
  }

  function handleSelectKpiCard(target: PainelKpiFilter) {
    setActiveTab('live');
    setKpiFilter((prev) => (prev === target && target !== 'todos' ? 'todos' : target));
  }

  function handleSelectGroupFromCard(grupoId: number | null) {
    const nextValue = grupoId === null ? 'sem_grupo' : String(grupoId);
    setActiveTab('live');
    setGroupFilter((prev) => (prev === nextValue ? 'todos' : nextValue));
  }

  const gridColsClass = getPainelGridClass(columns);
  const compactDensity = columns === 5 || columns === 6;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* A. Cabeçalho Superior Fixo */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 flex items-stretch shrink-0">
        {/* Esquerda: Bloco de marca alinhado à coluna fixa de KPIs */}
        <div className="w-56 lg:w-64 px-5 flex items-center gap-3 bg-[#288697] dark:bg-[#0f4c5c] border-r border-slate-200/30 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-sky-600/90 flex items-center justify-center shrink-0 shadow-xs">
            <Network className="w-4 h-4 text-white" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <span className="font-display text-base font-bold tracking-tight text-white block leading-tight truncate">
              NetPulse Local
            </span>
          </div>
        </div>

        {/* Direita: Título + indicador ao vivo */}
        <div className="flex-1 min-w-0 px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="font-display text-base sm:text-lg font-bold text-slate-900 truncate">
              Monitoramento em Tempo Real
            </h1>
            {!isPaused ? (
              <span
                title={
                  lastSyncAt
                    ? `Atualização automática a cada 5s · Última sincronização: ${formatShortTime(lastSyncAt)}`
                    : 'Atualização automática a cada 5s'
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-700 whitespace-nowrap shrink-0"
              >
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                <span>Ao vivo</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-700 whitespace-nowrap shrink-0">
                <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
                <span>Pausado</span>
              </span>
            )}
          </div>

          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500 shrink-0">
            <span className="font-medium text-slate-700 truncate max-w-[180px]">{user.full_name}</span>
            <span aria-hidden="true">·</span>
            <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-600">
              {roleLabel(user.role)}
            </span>
          </div>
        </div>
      </header>

      {/* Corpo Principal: Barra de Indicadores (Esquerda / Cima / Direita / Baixo) + Área de Monitoramento */}
      <div className={bodyLayoutClass}>
        {/* B. Barra de Indicadores / Alarmes (Reposicionável) */}
        <aside
          aria-label="Indicadores de Monitoramento"
          className={dockAsideClass}
        >
          <div className={kpiGridClass}>
            {/* KPI 1: Ativos Monitorados */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => handleSelectKpiCard('todos')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSelectKpiCard('todos');
                }
              }}
              aria-pressed={kpiFilter === 'todos'}
              className={`w-full text-left rounded-xl border border-slate-200 border-l-4 border-l-sky-600 bg-white ${kpiCardPadding} transition-all cursor-pointer hover:border-slate-300 ${
                kpiFilter === 'todos' ? 'ring-2 ring-sky-500/35 shadow-xs' : ''
              }`}
            >
              <p className="text-xs font-medium text-slate-500">Ativos Monitorados</p>
              <p className={`${kpiNumberClass} text-slate-900`}>
                {summary.total}
              </p>
              <div
                className={`${
                  isHorizontalDock ? 'mt-1 max-h-10 overflow-y-auto' : 'mt-2'
                } flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 leading-snug`}
              >
                {groupSummary.length === 0 ? (
                  <span>Nenhum ativo cadastrado</span>
                ) : (
                  groupSummary.map((item, idx) => {
                    const filterKey = item.grupo_id === null ? 'sem_grupo' : String(item.grupo_id);
                    const isSelected = groupFilter === filterKey;
                    return (
                      <React.Fragment key={filterKey}>
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-slate-300 select-none">
                            ·
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectGroupFromCard(item.grupo_id);
                          }}
                          title={
                            isSelected
                              ? `Remover filtro do grupo ${item.nome}`
                              : `Filtrar grade por ${item.nome}`
                          }
                          aria-pressed={isSelected}
                          className={`inline-flex items-center gap-1 rounded px-1 -mx-1 py-0.2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'text-sky-700 font-semibold bg-sky-50'
                              : 'hover:text-sky-700 hover:bg-slate-100'
                          }`}
                        >
                          {item.cor && (
                            <span
                              aria-hidden="true"
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: item.cor }}
                            />
                          )}
                          <span className="tabular-nums font-medium">{item.count}</span>
                          <span>{item.nome}</span>
                        </button>
                      </React.Fragment>
                    );
                  })
                )}
              </div>
            </div>

            {/* KPI 2: Operando Normalmente */}
            <button
              type="button"
              onClick={() => handleSelectKpiCard('online')}
              aria-pressed={kpiFilter === 'online'}
              className={`w-full text-left rounded-xl border border-slate-200 border-l-4 border-l-emerald-500 bg-white ${kpiCardPadding} transition-all cursor-pointer hover:border-emerald-300 ${
                kpiFilter === 'online' ? 'ring-2 ring-emerald-500/35 shadow-xs' : ''
              }`}
            >
              <p className="text-xs font-medium text-slate-500">Operando Normalmente</p>
              <p className={`${kpiNumberClass} text-emerald-500`}>
                {summary.online}
              </p>
              <p className={kpiSubtitleClass}>Ping e telemetria nominais</p>
            </button>

            {/* KPI 3: Em Atenção */}
            <button
              type="button"
              onClick={() => handleSelectKpiCard('alerta')}
              aria-pressed={kpiFilter === 'alerta'}
              className={`w-full text-left rounded-xl border border-l-4 border-l-amber-500 ${kpiCardPadding} transition-all cursor-pointer ${
                summary.alerta > 0
                  ? 'bg-amber-50 border-amber-300 shadow-xs'
                  : 'bg-white border-slate-200 hover:border-amber-300'
              } ${kpiFilter === 'alerta' ? 'ring-2 ring-amber-500/45' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-600">Em Atenção</p>
                {summary.alerta > 0 && (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden="true" />
                )}
              </div>
              <p className={`${kpiNumberClass} text-amber-500`}>
                {summary.alerta}
              </p>
              <p className={kpiSubtitleClass}>
                CPU, temperatura ou latência alta
              </p>
            </button>

            {/* KPI 4: Offline / Perda de Ping */}
            <button
              type="button"
              onClick={() => handleSelectKpiCard('offline')}
              aria-pressed={kpiFilter === 'offline'}
              className={`w-full text-left rounded-xl border border-l-4 border-l-red-500 ${kpiCardPadding} transition-all cursor-pointer ${
                summary.offline > 0
                  ? 'bg-red-50 border-red-400 shadow-xs'
                  : 'bg-white border-slate-200 hover:border-red-300'
              } ${kpiFilter === 'offline' ? 'ring-2 ring-red-500/45' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-600">Offline / Perda de Ping</p>
                {summary.offline > 0 && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-600 text-[9px] font-bold uppercase tracking-wide text-white animate-pulse">
                    Alerta
                  </span>
                )}
              </div>
              <p className={`${kpiNumberClass} text-red-500`}>
                {summary.offline}
              </p>
              <p className={kpiSubtitleClass}>Registrados no banco local</p>
            </button>
          </div>

          {/* Controles da Barra de Indicadores: Tema + Encerrar Sessão */}
          <div className={dockActionsClass}>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-pressed={isDark}
              aria-label={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
              className="flex-1 lg:flex-none w-full min-h-[36px] flex items-center justify-between px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className="flex items-center gap-2">
                {isDark ? (
                  <Moon className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
                ) : (
                  <Sun className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
                )}
                <span>{isDark ? 'Tema Escuro' : 'Tema Claro'}</span>
              </span>
              <span
                aria-hidden="true"
                className={`w-8 h-4 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
                  isDark ? 'bg-sky-600 justify-end' : 'bg-slate-300 justify-start'
                }`}
              >
                <span className="w-3 h-3 rounded-full bg-white shadow-xs block" />
              </span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="flex-1 lg:flex-none w-full min-h-[36px] flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Encerrar Sessão</span>
            </button>
          </div>
        </aside>

        {/* Área Principal de Monitoramento à Direita */}
        <div className="flex-1 min-w-0 flex flex-col">
          <main className="flex-1 p-3 sm:p-4 lg:p-5 space-y-4">
            {/* C. Barra de Ferramentas Superior (1 linha limpa e responsiva) */}
            <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex flex-wrap items-center gap-2">
              {/* Abas */}
              <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('live')}
                  className={`min-h-[34px] px-3 py-1 text-xs rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                    activeTab === 'live'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900 font-medium'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5 text-sky-600" aria-hidden="true" />
                  <span>Monitoramento ao Vivo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('failures')}
                  className={`min-h-[34px] px-3 py-1 text-xs rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                    activeTab === 'failures'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900 font-medium'
                  }`}
                >
                  <History className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                  <span>Histórico de Falhas e Interrupções</span>
                </button>
              </div>

              {activeTab === 'live' && (
                <>
                  {/* Filtros Rápidos: Todos (N) | Com Falha (N) */}
                  <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg shrink-0">
                    <button
                      type="button"
                      onClick={() => setKpiFilter('todos')}
                      className={`min-h-[34px] px-2.5 py-1 text-xs rounded-md cursor-pointer whitespace-nowrap transition-colors ${
                        kpiFilter === 'todos'
                          ? 'bg-white text-slate-900 shadow-xs font-semibold'
                          : 'text-slate-600 hover:text-slate-900 font-medium'
                      }`}
                    >
                      Todos ({summary.total})
                    </button>
                    <button
                      type="button"
                      onClick={() => setKpiFilter('falha')}
                      className={`min-h-[34px] px-2.5 py-1 text-xs rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                        kpiFilter === 'falha'
                          ? 'bg-white text-red-700 shadow-xs font-semibold'
                          : 'text-slate-600 hover:text-slate-900 font-medium'
                      }`}
                    >
                      <span>Com Falha</span>
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono font-bold tabular-nums ${
                          faultCount > 0
                            ? 'bg-red-600 text-white'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {faultCount}
                      </span>
                    </button>
                  </div>

                  {/* Dropdown de Grupo */}
                  <GroupSelect
                    id="painel-group-filter"
                    ariaLabel="Filtrar por grupo"
                    groups={groups}
                    value={groupFilter}
                    onChange={setGroupFilter}
                    includeAllOption
                    allLabel="Todos os grupos"
                    noneValue="sem_grupo"
                    noneLabel="Sem grupo"
                    size="sm"
                    className="min-w-[160px]"
                  />

                  {/* Busca Rápida */}
                  <div className="relative flex-1 min-w-[170px]">
                    <Search
                      className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <label htmlFor="painel-search" className="sr-only">
                      Buscar nome, IP ou setor
                    </label>
                    <input
                      id="painel-search"
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Buscar nome, IP ou setor..."
                      className="w-full min-h-[36px] pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  {/* Ordenação: Falhas no topo */}
                  <button
                    type="button"
                    onClick={handleToggleSortFaults}
                    aria-pressed={sortFaultsFirst}
                    title="Fixar ativos Offline e Em Atenção no topo da grade"
                    className={`min-h-[36px] px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                      sortFaultsFirst
                        ? 'bg-sky-50 border-sky-200 text-sky-700'
                        : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden 2xl:inline">Falhas no topo</span>
                  </button>
                </>
              )}

              {/* Botões de Ação */}
              <div className="flex items-center gap-1.5 ml-auto shrink-0">
                <button
                  type="button"
                  onClick={() => void handleTogglePause()}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  {!isPaused ? (
                    <>
                      <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Pausar Coleta</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Retomar Coleta</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={checkingAll}
                  onClick={() => void handleRefreshAction()}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{checkingAll ? 'Verificando...' : 'Verificar Rede Agora'}</span>
                </button>

                {/* Seletor de Posição da Barra de Indicadores (Esquerda / Cima / Direita / Baixo) */}
                <div ref={dockMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setDockMenuOpen((v) => !v)}
                    aria-haspopup="menu"
                    aria-expanded={dockMenuOpen}
                    aria-label="Posição da barra de indicadores"
                    title="Posição da barra de indicadores (Esquerda, Em cima, Direita, Embaixo)"
                    className={`min-h-[36px] w-9 flex items-center justify-center rounded-lg border transition-colors cursor-pointer shrink-0 ${
                      dockMenuOpen
                        ? 'border-sky-300 bg-sky-50 text-sky-700'
                        : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    <ActiveDockIcon className="w-4 h-4" aria-hidden="true" />
                  </button>

                  {dockMenuOpen && (
                    <div
                      role="menu"
                      aria-label="Escolher posição da barra de indicadores"
                      className="absolute right-0 mt-1.5 w-48 rounded-xl border border-slate-200 bg-white shadow-lg p-1.5 z-40 space-y-0.5"
                    >
                      <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        Posição da Barra
                      </p>
                      {dockOptions.map(({ id, label, Icon }) => {
                        const active = dockPosition === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={() => handleChangeDockPosition(id)}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-sky-50 text-sky-700 font-semibold'
                                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>{label}</span>
                            </span>
                            {active && <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleToggleFullscreen()}
                  aria-label={isFullscreen ? 'Sair de Tela Cheia' : 'Abrir em Tela Cheia'}
                  title={isFullscreen ? 'Sair de Tela Cheia' : 'Tela Cheia (Fullscreen)'}
                  className="min-h-[36px] w-9 flex items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer shrink-0"
                >
                  {isFullscreen ? (
                    <Minimize2 className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {/* Conteúdo da Aba Selecionada */}
            {activeTab === 'failures' ? (
              <FailureLogsPanel
                assets={allAssets}
                groups={groups}
                refreshSignal={refreshSignal}
              />
            ) : loading && !snapshot ? (
              <div className={`grid ${gridColsClass} gap-2`}>
                {Array.from({ length: 12 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-12 rounded-lg bg-white border border-slate-200 animate-pulse"
                  />
                ))}
              </div>
            ) : paginatedAssets.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                <Server className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
                <h2 className="mt-3 font-display text-base font-semibold text-slate-900">
                  Nenhum ativo encontrado para este filtro
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Ajuste o filtro de status, grupo ou busca rápida para visualizar os ativos monitorados.
                </p>
                {(kpiFilter !== 'todos' || groupFilter !== 'todos' || search.trim() !== '') && (
                  <button
                    type="button"
                    onClick={() => {
                      setKpiFilter('todos');
                      setGroupFilter('todos');
                      setSearch('');
                    }}
                    className="mt-4 min-h-[36px] px-4 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-700 hover:bg-sky-100 cursor-pointer"
                  >
                    Limpar Filtros
                  </button>
                )}
              </div>
            ) : (
              /* Grade Multi-Colunas de Faixas Ultracompactas (NOC) */
              <div
                aria-label="Grade de ativos em tempo real"
                className={`grid ${gridColsClass} gap-2`}
              >
                {paginatedAssets.map((asset) => {
                  const isOffline = asset.status === 'offline';
                  const isWarn = asset.status === 'alerta';

                  const stripToneClass = isOffline
                    ? 'border-red-400 border-l-4 border-l-red-500 bg-red-500/15 hover:bg-red-500/20'
                    : isWarn
                      ? 'border-amber-300 border-l-4 border-l-amber-500 bg-amber-500/10 hover:bg-amber-500/15'
                      : 'border-slate-200 bg-white hover:border-sky-300 hover:bg-slate-50/70';

                  return (
                    <div
                      key={asset.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectAsset(asset)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectAsset(asset);
                        }
                      }}
                      title={`${asset.name} (${asset.ip_address}) — ${asset.location} · Clique para abrir telemetria`}
                      className={`group rounded-lg border ${stripToneClass} ${
                        compactDensity ? 'px-2 py-1.5 gap-2' : 'px-3 py-2 gap-2.5'
                      } flex items-center justify-between transition-colors cursor-pointer select-none min-w-0`}
                    >
                      {/* Ícone de Status + Nome + IP + Setor */}
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {/* Ícone de Status */}
                        <span
                          className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 border ${
                            isOffline
                              ? 'bg-red-500/20 border-red-400 text-red-500 animate-pulse'
                              : isWarn
                                ? 'bg-amber-500/20 border-amber-400 text-amber-500'
                                : 'bg-emerald-50 border-emerald-200 text-emerald-600'
                          }`}
                          aria-hidden="true"
                        >
                          {isOffline ? (
                            <WifiOff className="w-3.5 h-3.5" />
                          ) : isWarn ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                        </span>

                        {/* Nome, IP e Setor em 1 linha limpa */}
                        <div className="min-w-0 flex-1 grid grid-cols-12 items-center gap-x-2">
                          <div className="col-span-5 min-w-0 flex items-center gap-1.5">
                            <span className="font-semibold text-xs text-slate-900 truncate">
                              {asset.name}
                            </span>
                            {isOffline && (
                              <span className="px-1.5 py-0.2 rounded bg-red-600 text-[9px] font-bold uppercase tracking-wide text-white shrink-0">
                                OFFLINE
                              </span>
                            )}
                          </div>
                          <span className="col-span-4 font-mono text-[11px] text-slate-600 truncate tabular-nums">
                            {asset.ip_address}
                          </span>
                          <span className="col-span-3 text-[11px] text-slate-500 truncate">
                            {asset.location || '—'}
                          </span>
                        </div>
                      </div>

                      {/* Ping + Hora da última coleta + Botão discreto de Telemetria */}
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right font-mono tabular-nums leading-tight">
                          <div
                            className={`text-xs font-semibold ${
                              isOffline
                                ? 'text-red-600'
                                : isWarn
                                  ? 'text-amber-600'
                                  : 'text-slate-900'
                            }`}
                          >
                            {asset.last_ping_ms !== null
                              ? `${asset.last_ping_ms.toFixed(1)} ms`
                              : 'Sem ping'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {formatShortTime(asset.last_checked_at)}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectAsset(asset);
                          }}
                          aria-label={`Abrir telemetria de ${asset.name}`}
                          title="Abrir telemetria completa"
                          className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-sky-600 hover:bg-sky-50 border border-transparent hover:border-sky-200 transition-colors cursor-pointer shrink-0"
                        >
                          <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </main>

          {/* 5. Rodapé e Paginação */}
          <footer className="mt-auto border-t border-slate-200 bg-white px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <span>© {CURRENT_YEAR} Desenvolvido por Sandro B. Siqueira</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-mono text-[11px] text-slate-400">v{APP_VERSION}</span>
            </div>

            {activeTab === 'live' && (
              <div className="flex flex-wrap items-center gap-3">
                {/* Seletor compacto de Colunas no rodapé */}
                <div className="inline-flex items-center gap-1.5">
                  <Columns3 className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  <label htmlFor="painel-columns-footer" className="text-[11px] font-medium text-slate-600">
                    Colunas:
                  </label>
                  <select
                    id="painel-columns-footer"
                    value={String(columns)}
                    onChange={(e) => {
                      const val = e.target.value;
                      handleColumnsChange(val === 'auto' ? 'auto' : (Number(val) as PainelColumnOption));
                    }}
                    className="min-h-[28px] px-2 py-0.5 rounded-md border border-slate-300 bg-white text-xs font-mono font-semibold text-slate-800 cursor-pointer"
                  >
                    {VALID_PAINEL_COLUMNS.map((opt) => (
                      <option key={`f-${String(opt)}`} value={String(opt)}>
                        {opt === 'auto' ? 'Auto' : String(opt)}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Seletor de Itens por Página (incluindo "Todos") */}
                <div className="inline-flex items-center gap-1.5">
                  <label htmlFor="painel-pagesize-footer" className="text-[11px] font-medium text-slate-600">
                    Exibir:
                  </label>
                  <select
                    id="painel-pagesize-footer"
                    value={String(pageSize)}
                    onChange={(e) => {
                      const val = e.target.value;
                      handlePageSizeChange(
                        val === 'all' ? 'all' : (Number(val) as PainelPageSizeOption),
                      );
                    }}
                    className="min-h-[28px] px-2 py-0.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-800 cursor-pointer"
                  >
                    {VALID_PAINEL_PAGE_SIZES.map((opt) => (
                      <option key={`ps-${String(opt)}`} value={String(opt)}>
                        {opt === 'all' ? 'Todos' : `${opt} por página`}
                      </option>
                    ))}
                  </select>
                </div>

                <span className="text-[11px] text-slate-500 tabular-nums hidden sm:inline">
                  {totalItems === 0
                    ? '0 ativos'
                    : `Mostrando ${startItemIndex}–${endItemIndex} de ${totalItems}`}
                </span>

                {/* Paginação Numerada */}
                <nav aria-label="Paginação do Painel" className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Anterior</span>
                  </button>

                  {visiblePages.map((item, idx) =>
                    item === 'ellipsis' ? (
                      <span key={`el-${idx}`} className="px-1.5 text-slate-400">
                        …
                      </span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setPage(item)}
                        aria-current={item === safePage ? 'page' : undefined}
                        className={`min-h-[30px] min-w-[30px] px-2 py-1 rounded-md text-xs font-mono font-semibold cursor-pointer transition-colors ${
                          item === safePage
                            ? 'bg-sky-600 text-white shadow-xs'
                            : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {item}
                      </button>
                    ),
                  )}

                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="min-h-[30px] px-2.5 py-1 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Próxima</span>
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </nav>
              </div>
            )}
          </footer>
        </div>
      </div>
    </div>
  );
}
