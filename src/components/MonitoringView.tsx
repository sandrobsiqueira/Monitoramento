import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  HardDrive,
  Mail,
  MemoryStick,
  Monitor,
  Pause,
  Play,
  Printer,
  Radio,
  RefreshCw,
  Search,
  Server,
  Thermometer,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  ActiveScreenAlert,
  AssetGroup,
  AssetStatus,
  MonitoringSnapshotResponse,
  NetworkAsset,
  UserRole,
} from '../types/models';
import {
  alertModeLabel,
  assetTypeLabel,
  canManageAssets,
  getAssetStatusDisplay,
  statusLabel,
} from '../utils/validation';
import { GroupBadge, GroupIcon, GroupSelect } from './GroupIcon';

interface MonitoringViewProps {
  snapshot: MonitoringSnapshotResponse | null;
  groups: AssetGroup[];
  loading: boolean;
  userRole: UserRole;
  onRefresh: () => Promise<void>;
  onToggleEngine: (running: boolean) => Promise<void>;
  onManualPing: (assetId: number) => Promise<void>;
  onSimulateFault: (assetId: number, offline: boolean) => Promise<void>;
  onDismissAlert: (assetId: number) => Promise<void>;
  onSelectAsset: (asset: NetworkAsset) => void;
  onGoToAssets: () => void;
}

function formatMetric(value: number | null, suffix: string): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)}${suffix}`;
}

function formatBandwidth(mbps: number | null): string {
  if (mbps === null || !Number.isFinite(mbps)) return '—';
  if (mbps >= 10) return `${Math.round(mbps)} Mbps`;
  if (mbps >= 1) return `${mbps.toFixed(1)} Mbps`;
  const kbps = Math.round(mbps * 1000);
  return `${kbps} Kbps`;
}

function formatDiskCapacity(gb: number | null | undefined): string {
  if (gb === null || gb === undefined || !Number.isFinite(gb) || gb < 0) return '—';
  if (gb >= 1000) {
    const tb = gb / 1024;
    const formatted = tb >= 10 ? Math.round(tb).toString() : tb.toFixed(1).replace(/\.0$/, '');
    return `${formatted}TB`;
  }
  return `${Math.round(gb)}GB`;
}

function formatLastChecked(iso: string | null): string {
  if (!iso) return 'Aguardando verificação';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatUptime(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function AssetStatusIcon({
  status,
  size = 'md',
}: {
  status: AssetStatus;
  size?: 'sm' | 'md';
}) {
  const display = getAssetStatusDisplay(status);
  const boxClasses =
    size === 'sm' ? 'w-8 h-8 rounded-lg' : 'w-10 h-10 rounded-lg';
  const iconClasses = size === 'sm' ? 'w-4 h-4' : 'w-5 h-5';

  const toneClasses =
    display.tone === 'red'
      ? 'bg-red-50 border-red-200 text-red-600'
      : display.tone === 'yellow'
        ? 'bg-amber-50 border-amber-300 text-amber-600'
        : 'bg-emerald-50 border-emerald-200 text-emerald-600';

  return (
    <span
      role="img"
      aria-label={`Estado: ${display.label}`}
      title={display.description}
      data-status-tone={display.tone}
      className={`${boxClasses} ${toneClasses} border inline-flex items-center justify-center shrink-0`}
    >
      {display.tone === 'red' ? (
        <WifiOff className={iconClasses} aria-hidden="true" />
      ) : display.tone === 'yellow' ? (
        <AlertTriangle className={iconClasses} aria-hidden="true" />
      ) : (
        <CheckCircle2 className={iconClasses} aria-hidden="true" />
      )}
    </span>
  );
}

export function MonitoringView({
  snapshot,
  groups,
  loading,
  userRole,
  onRefresh,
  onToggleEngine,
  onManualPing,
  onSimulateFault,
  onDismissAlert,
  onSelectAsset,
  onGoToAssets,
}: MonitoringViewProps) {
  const [onlyFaults, setOnlyFaults] = useState(false);
  const [groupFilter, setGroupFilter] = useState<string>('todos');
  const [search, setSearch] = useState('');
  const [busyAssetId, setBusyAssetId] = useState<number | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const canOperate = canManageAssets(userRole);

  const selectedGroup = useMemo(
    () => groups.find((g) => String(g.id) === groupFilter) ?? null,
    [groups, groupFilter],
  );

  React.useEffect(() => {
    if (groupFilter !== 'todos' && groupFilter !== 'sem_grupo' && !selectedGroup) {
      setGroupFilter('todos');
    }
  }, [groupFilter, selectedGroup]);

  const allAssets = snapshot?.assets ?? [];

  const selectedGroupAssetCount = useMemo(() => {
    if (groupFilter === 'sem_grupo') return allAssets.filter((a) => !a.grupo_id).length;
    if (selectedGroup) return allAssets.filter((a) => a.grupo_id === selectedGroup.id).length;
    return allAssets.length;
  }, [allAssets, groupFilter, selectedGroup]);

  const faultCount = useMemo(
    () => allAssets.filter((a) => a.status !== 'online').length,
    [allAssets],
  );

  const filteredAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allAssets.filter((asset) => {
      if (onlyFaults && asset.status === 'online') return false;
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
  }, [allAssets, onlyFaults, groupFilter, search]);

  const telemetryAssets = filteredAssets.filter((a) => a.asset_type !== 'periferico');
  const peripheralAssets = filteredAssets.filter((a) => a.asset_type === 'periferico');

  async function handlePing(e: React.MouseEvent, assetId: number) {
    e.stopPropagation();
    setBusyAssetId(assetId);
    try {
      await onManualPing(assetId);
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleToggleFault(e: React.MouseEvent, asset: NetworkAsset) {
    e.stopPropagation();
    setBusyAssetId(asset.id);
    try {
      await onSimulateFault(asset.id, !asset.simulated_fault);
    } finally {
      setBusyAssetId(null);
    }
  }

  async function handleCheckAll() {
    setCheckingAll(true);
    try {
      await onRefresh();
    } finally {
      setCheckingAll(false);
    }
  }

  if (loading && !snapshot) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  const summary = snapshot?.summary ?? {
    total: 0,
    online: 0,
    alerta: 0,
    offline: 0,
    servidores: 0,
    switches: 0,
    perifericos: 0,
  };
  const alerts: ActiveScreenAlert[] = snapshot?.activeAlerts ?? [];

  return (
    <div className="space-y-6">
      {/* Active On-Screen Alert Banner(s) */}
      {alerts.length > 0 && (
        <section aria-label="Alertas ativos na tela" className="space-y-2.5">
          {alerts.map((alert) => {
            const isCrit = alert.severity === 'critico';
            return (
              <div
                key={alert.id}
                role="alert"
                className={`rounded-xl border px-4 py-3.5 flex items-start justify-between gap-4 ${
                  isCrit
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <AlertTriangle
                    className={`w-5 h-5 shrink-0 mt-0.5 ${isCrit ? 'text-red-600' : 'text-amber-600'}`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {isCrit ? 'Alerta Crítico na Tela' : 'Atenção na Telemetria'} — {alert.asset_name}
                    </p>
                    <p className="mt-0.5 text-sm opacity-90">{alert.message}</p>
                    <p className="mt-1 text-xs opacity-75 font-mono tabular-nums">
                      IP {alert.ip_address} · Canal: {alertModeLabel(alert.alert_mode)} · Detectado às{' '}
                      {new Date(alert.started_at).toLocaleTimeString('pt-BR')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`Dispensar alerta de ${alert.asset_name}`}
                  onClick={() => onDismissAlert(alert.asset_id)}
                  className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-black/5 shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </section>
      )}

      {/* KPI Summary Strip */}
      <section aria-label="Resumo operacional" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Ativos Monitorados</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">
            {summary.total}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {summary.servidores} serv. · {summary.switches} sw. · {summary.perifericos} perif.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Operando Normalmente</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-emerald-700 tabular-nums">
            {summary.online}
          </p>
          <p className="mt-1 text-xs text-slate-500">Ping e telemetria nominais</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Em Atenção</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-amber-700 tabular-nums">
            {summary.alerta}
          </p>
          <p className="mt-1 text-xs text-slate-500">CPU, temperatura ou latência alta</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Offline / Perda de Ping</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-red-600 tabular-nums">
            {summary.offline}
          </p>
          <p className="mt-1 text-xs text-slate-500">Registrados no banco local</p>
        </div>
      </section>

      {/* Interactive Toolbar: Filters, Search, and Engine Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="Grupo selecionado no monitoramento"
          className="flex flex-nowrap overflow-x-auto max-w-full items-center gap-1 p-1 bg-slate-100 rounded-lg self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={groupFilter === 'todos' && !onlyFaults}
            onClick={() => {
              setGroupFilter('todos');
              setOnlyFaults(false);
            }}
            className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              groupFilter === 'todos' && !onlyFaults
                ? 'bg-white text-slate-900 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>Todos</span>
            <span className="text-[11px] font-mono tabular-nums opacity-70">({allAssets.length})</span>
          </button>

          {groupFilter === 'sem_grupo' && (
            <button
              type="button"
              role="tab"
              aria-selected={!onlyFaults}
              onClick={() => setOnlyFaults(false)}
              className={`min-h-[36px] px-3 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                !onlyFaults
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900 font-medium'
              }`}
            >
              <span>Sem grupo</span>
              <span className="text-[11px] font-mono tabular-nums opacity-70">
                ({selectedGroupAssetCount})
              </span>
            </button>
          )}

          {selectedGroup && (
            <button
              type="button"
              role="tab"
              aria-selected={!onlyFaults}
              onClick={() => setOnlyFaults(false)}
              className={`min-h-[36px] px-3 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                !onlyFaults
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900 font-medium'
              }`}
            >
              <GroupIcon
                icone={selectedGroup.icone}
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: selectedGroup.cor || '#0284c7' }}
              />
              <span>{selectedGroup.nome}</span>
              <span className="text-[11px] font-mono tabular-nums opacity-70">
                ({selectedGroupAssetCount})
              </span>
            </button>
          )}

          <button
            type="button"
            role="tab"
            aria-selected={onlyFaults}
            onClick={() => setOnlyFaults((prev) => !prev)}
            className={`min-h-[36px] px-3 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              onlyFaults
                ? 'bg-white text-red-600 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900 font-medium'
            }`}
          >
            <span>Com Falha</span>
            <span className="text-[11px] font-mono tabular-nums opacity-75">({faultCount})</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <GroupSelect
            ariaLabel="Filtrar monitoramento por grupo"
            value={groupFilter}
            onChange={(next) => {
              setGroupFilter(next);
              setOnlyFaults(false);
            }}
            groups={groups}
            includeAllOption
            allLabel="Todos os grupos"
            noneValue="sem_grupo"
            noneLabel="Sem grupo"
            className="sm:min-w-[185px]"
          />

          <div className="relative flex-1 sm:w-56">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="monitor-search" className="sr-only">
              Buscar ativo por nome, IP ou local
            </label>
            <input
              id="monitor-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar nome, IP ou setor..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
          </div>

          <div className="flex items-center gap-2">
            {canOperate && (
              <button
                type="button"
                onClick={() => onToggleEngine(!(snapshot?.engineRunning ?? true))}
                className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {snapshot?.engineRunning ? (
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
            )}

            <button
              type="button"
              disabled={checkingAll}
              onClick={() => void handleCheckAll()}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-sky-200 bg-sky-50 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{checkingAll ? 'Verificando...' : 'Verificar Rede Agora'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Visual Status Legend */}
      <div
        aria-label="Legenda de estados dos ativos"
        className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-1 text-xs text-slate-600"
      >
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="font-medium text-slate-500">Estados:</span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
            <span className="font-medium text-slate-800">OK (Conectado)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
            <span className="font-medium text-slate-800">Latência alta</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <WifiOff className="w-4 h-4 text-red-600 shrink-0" aria-hidden="true" />
            <span className="font-medium text-slate-800">Sem ping e sem acesso</span>
          </span>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-medium">
          <Radio className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
          <span>Ping real na rede (ICMP)</span>
        </span>
      </div>

      {/* Empty State */}
      {filteredAssets.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <Server className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
          <h2 className="mt-3 font-display text-base font-semibold text-slate-900">
            Nenhum ativo encontrado para este filtro
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Ajuste a busca ou cadastre novos servidores, switches e periféricos para monitorar.
          </p>
          {canOperate && (
            <button
              type="button"
              onClick={onGoToAssets}
              className="mt-4 min-h-[40px] px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-medium hover:bg-sky-700 cursor-pointer"
            >
              Ir para Cadastro de Ativos
            </button>
          )}
        </div>
      )}

      {/* Section 1: Servidores e Switches (Telemetria Completa) */}
      {telemetryAssets.length > 0 && (
        <section aria-labelledby="heading-telemetry" className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
            <h2 id="heading-telemetry" className="font-display text-base font-semibold text-slate-900">
              Servidores e Switches — Telemetria Completa
            </h2>
            <p className="text-xs text-slate-500">
              Clique em um ativo para abrir gráficos ao vivo de CPU, memória, HD, temperatura, rede e ping
            </p>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {telemetryAssets.map((asset) => {
              const isOffline = asset.status === 'offline';
              const isWarn = asset.status === 'alerta';
              const isBusy = busyAssetId === asset.id;

              return (
                <article
                  key={asset.id}
                  className={`bg-white border rounded-xl p-5 transition-colors ${
                    isOffline
                      ? 'border-red-300'
                      : isWarn
                        ? 'border-amber-300'
                        : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <AssetStatusIcon status={asset.status} size="md" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <GroupBadge group={asset.grupo} size="xs" emptyVariant="pill" />
                          <span>{assetTypeLabel(asset.asset_type)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-700">{asset.ip_address}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{asset.location}</span>
                          {asset.snmp_enabled && (
                            <span
                              title={
                                asset.snmp_status === 'ok'
                                  ? asset.snmp_sys_descr || `SNMP v${asset.snmp_version ?? '2c'} ativo`
                                  : asset.snmp_error || 'SNMP sem resposta'
                              }
                              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold font-mono border ${
                                asset.snmp_status === 'ok'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              SNMP v{asset.snmp_version ?? '2c'}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectAsset(asset)}
                          className="mt-0.5 text-left font-display text-base font-semibold text-slate-900 hover:text-sky-700 transition-colors cursor-pointer"
                        >
                          {asset.name}
                        </button>
                      </div>
                    </div>

                    <span
                      className={`text-xs font-semibold shrink-0 whitespace-nowrap ${
                        isOffline
                          ? 'text-red-600'
                          : isWarn
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {statusLabel(asset.status)}
                    </span>
                  </div>

                  {/* 6 Telemetry Readings: CPU, Memória, HD / Disco, Temperatura, Rede, Ping */}
                  <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <Cpu className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>CPU</span>
                      </p>
                      <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatMetric(asset.cpu_usage, '%')}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <MemoryStick className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>Memória</span>
                      </p>
                      <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatMetric(asset.memory_usage, '%')}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <HardDrive className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>Disk (U/T)</span>
                      </p>
                      <p
                        className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                          asset.disk_status === 'critico'
                            ? 'text-red-600'
                            : asset.disk_status === 'alerta'
                              ? 'text-amber-600'
                              : 'text-slate-900'
                        }`}
                      >
                        {formatMetric(asset.disk_usage_pct ?? null, '%')}
                        {asset.disk_usage_pct !== null && asset.disk_usage_pct !== undefined && (
                          <span className="ml-1 text-[10px] font-sans font-normal text-slate-500">
                            ocupado
                          </span>
                        )}
                      </p>
                      {asset.disk_total_gb !== null && asset.disk_total_gb !== undefined && (
                        <div className="mt-0.5 space-y-0.5 text-[10px] font-mono text-slate-500 tabular-nums leading-tight">
                          <p>
                            Total:{' '}
                            <span className="text-slate-700 font-medium">
                              {formatDiskCapacity(asset.disk_total_gb)}
                            </span>
                          </p>
                          <p>
                            Livre:{' '}
                            <span className="text-emerald-600 font-medium">
                              {formatDiskCapacity(
                                asset.disk_free_gb ??
                                  (asset.disk_used_gb !== null && asset.disk_used_gb !== undefined
                                    ? Math.max(0, asset.disk_total_gb - asset.disk_used_gb)
                                    : null),
                              )}
                            </span>
                          </p>
                        </div>
                      )}
                    </div>

                    <div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <Thermometer className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>Temp.</span>
                      </p>
                      <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatMetric(asset.temperature_c, '°C')}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <Wifi className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>Rede</span>
                      </p>
                      <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatBandwidth(asset.network_rx_mbps)}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <Radio className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        <span>Ping</span>
                      </p>
                      <p
                        className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                          isOffline
                            ? 'text-red-600'
                            : isWarn
                              ? 'text-amber-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {asset.last_ping_ms !== null
                          ? `${asset.last_ping_ms.toFixed(1)} ms`
                          : 'Sem resposta'}
                      </p>
                    </div>
                  </div>

                  {/* Volumes de HD detalhados (quando coletados via Local / SNMP / Agente) */}
                  {asset.disk_volumes && asset.disk_volumes.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {asset.disk_volumes.slice(0, 4).map((vol, vIdx) => {
                        const vCrit = vol.used_pct !== null && vol.used_pct >= 90;
                        const vWarn = vol.used_pct !== null && vol.used_pct >= 80 && vol.used_pct < 90;
                        const chipCls = vCrit
                          ? 'bg-red-50 border-red-200 text-red-700'
                          : vWarn
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : 'bg-slate-50 border-slate-200 text-slate-700';
                        return (
                          <span
                            key={`${vol.name}-${vIdx}`}
                            className={`inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono ${chipCls}`}
                          >
                            <HardDrive className="w-3 h-3 shrink-0 opacity-70" aria-hidden="true" />
                            <span className="truncate max-w-[140px] font-semibold">{vol.name}</span>
                            {vol.used_pct !== null && (
                              <span>
                                <strong>{vol.used_pct.toFixed(0)}%</strong> ocupado
                              </span>
                            )}
                            {vol.total_gb !== null && (
                              <span className="opacity-90">
                                · Total: <strong>{formatDiskCapacity(vol.total_gb)}</strong> · Livre:{' '}
                                <strong className="text-emerald-600">
                                  {formatDiskCapacity(vol.free_gb)}
                                </strong>
                              </span>
                            )}
                            {vol.temperature_c !== null && (
                              <span className="opacity-85">· {vol.temperature_c.toFixed(0)}°C</span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {!isOffline &&
                    asset.cpu_usage === null &&
                    asset.memory_usage === null &&
                    asset.temperature_c === null && (
                      <p
                        className={`mt-2.5 text-[11px] border rounded-lg px-2.5 py-1.5 ${
                          asset.snmp_enabled && asset.snmp_status === 'erro'
                            ? 'text-amber-800 bg-amber-50 border-amber-200'
                            : 'text-slate-500 bg-slate-50 border-slate-200'
                        }`}
                      >
                        {asset.snmp_enabled && asset.snmp_status === 'erro' ? (
                          asset.snmp_error ||
                          'SNMP ativado, mas o dispositivo não respondeu na porta UDP 161.'
                        ) : (
                          <>
                            Ping ICMP ativo. Para exibir CPU, memória, temperatura e tráfego de rede, ative o <strong>SNMP (v1/v2c)</strong> em <strong>Ativos → Editar</strong> ou execute o agente Python (<span className="font-mono">netpulse_local.py --agent</span>).
                          </>
                        )}
                      </p>
                    )}

                  {/* Footer Metadata & Actions */}
                  <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="inline-flex items-center gap-1.5">
                        {asset.alert_mode === 'email' ? (
                          <Mail className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        ) : (
                          <Monitor className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                        )}
                        <span>Alerta: {alertModeLabel(asset.alert_mode)}</span>
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        Verificado: {formatLastChecked(asset.last_checked_at)}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        Perda: {asset.packet_loss_pct}%
                      </span>
                      {formatUptime(asset.snmp_uptime_sec) && (
                        <span className="font-mono tabular-nums text-slate-500">
                          Uptime: {formatUptime(asset.snmp_uptime_sec)}
                        </span>
                      )}
                      {asset.simulated_fault && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-medium">
                          Falha simulada
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectAsset(asset)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                      >
                        Gráficos
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => handlePing(e, asset.id)}
                        aria-label={`Testar ping em ${asset.name}`}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        {isBusy ? 'Testando...' : 'Testar Ping'}
                      </button>
                      {canOperate && (asset.simulated_fault || !isOffline) && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={(e) => handleToggleFault(e, asset)}
                          aria-label={
                            asset.simulated_fault
                              ? `Encerrar falha simulada de ${asset.name}`
                              : `Simular perda de ping em ${asset.name}`
                          }
                          className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50 cursor-pointer whitespace-nowrap ${
                            asset.simulated_fault
                              ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                              : 'border border-red-200 text-red-700 hover:bg-red-50'
                          }`}
                        >
                          {asset.simulated_fault ? 'Encerrar Simulação' : 'Simular Falha'}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Section 2: Periféricos (Somente Ping — Perdas Gravadas no Banco) */}
      {peripheralAssets.length > 0 && (
        <section aria-labelledby="heading-peripherals" className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
            <h2 id="heading-peripherals" className="font-display text-base font-semibold text-slate-900">
              Periféricos — Monitoramento Exclusivo de Ping
            </h2>
            <p className="text-xs text-slate-500">
              Perdas de ping gravam automaticamente a data da falha e o log no banco local
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Periférico</th>
                    <th className="py-3 px-4">Grupo</th>
                    <th className="py-3 px-4">IP / Host</th>
                    <th className="py-3 px-4">Localização</th>
                    <th className="py-3 px-4">Alerta</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Ping / Verificado</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {peripheralAssets.map((asset) => {
                    const isOffline = asset.status === 'offline';
                    const isWarn = asset.status === 'alerta';
                    const isBusy = busyAssetId === asset.id;
                    return (
                      <tr key={asset.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4 font-medium text-slate-900">
                          <div className="flex items-center gap-3">
                            <AssetStatusIcon status={asset.status} size="sm" />
                            <button
                              type="button"
                              onClick={() => onSelectAsset(asset)}
                              className="inline-flex items-center gap-1.5 hover:text-sky-700 cursor-pointer text-left"
                            >
                              <Printer className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                              <span>{asset.name}</span>
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <GroupBadge group={asset.grupo} size="xs" />
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700">
                          {asset.ip_address}
                        </td>
                        <td className="py-3 px-4 text-slate-600">{asset.location}</td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {alertModeLabel(asset.alert_mode)}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex flex-col items-start gap-0.5">
                            <span
                              className={`text-xs font-semibold whitespace-nowrap ${
                                isOffline
                                  ? 'text-red-600'
                                  : isWarn
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                              }`}
                            >
                              {statusLabel(asset.status)}
                            </span>
                            {asset.simulated_fault && (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-medium">
                                Falha simulada
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                          <div className="font-medium text-slate-800">
                            {asset.last_ping_ms !== null
                              ? `${asset.last_ping_ms.toFixed(1)} ms`
                              : 'Sem resposta'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {formatLastChecked(asset.last_checked_at)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => handlePing(e, asset.id)}
                              aria-label={`Testar ping em ${asset.name}`}
                              className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              {isBusy ? 'Testando...' : 'Ping'}
                            </button>
                            {canOperate && (asset.simulated_fault || !isOffline) && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => handleToggleFault(e, asset)}
                                aria-label={
                                  asset.simulated_fault
                                    ? `Encerrar falha simulada de ${asset.name}`
                                    : `Simular perda de ping em ${asset.name}`
                                }
                                className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium disabled:opacity-50 cursor-pointer whitespace-nowrap ${
                                  asset.simulated_fault
                                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                    : 'border border-red-200 text-red-700 hover:bg-red-50'
                                }`}
                              >
                                {asset.simulated_fault ? 'Encerrar Simulação' : 'Simular Queda'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-200">
              {peripheralAssets.map((asset) => {
                const isOffline = asset.status === 'offline';
                const isWarn = asset.status === 'alerta';
                const isBusy = busyAssetId === asset.id;
                return (
                  <div key={asset.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-3 min-w-0">
                        <AssetStatusIcon status={asset.status} size="sm" />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectAsset(asset)}
                              className="font-semibold text-sm text-slate-900 hover:text-sky-700 text-left cursor-pointer truncate"
                            >
                              {asset.name}
                            </button>
                            <GroupBadge group={asset.grupo} size="xs" />
                          </div>
                          <p className="text-xs text-slate-500 truncate">
                            <span className="font-mono text-slate-700">{asset.ip_address}</span> · {asset.location}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold shrink-0 whitespace-nowrap ${
                          isOffline
                            ? 'text-red-600'
                            : isWarn
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {statusLabel(asset.status)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                      <span>Alerta: {alertModeLabel(asset.alert_mode)}</span>
                      <span className="font-mono font-medium tabular-nums">
                        {asset.last_ping_ms !== null
                          ? `${asset.last_ping_ms.toFixed(1)} ms`
                          : 'Sem resposta'}{' '}
                        · {formatLastChecked(asset.last_checked_at)}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => handlePing(e, asset.id)}
                        className="flex-1 min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                      >
                        {isBusy ? 'Testando...' : 'Testar Ping'}
                      </button>
                      {canOperate && (asset.simulated_fault || !isOffline) && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={(e) => handleToggleFault(e, asset)}
                          className={`flex-1 min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-50 cursor-pointer ${
                            asset.simulated_fault
                              ? 'bg-emerald-600 text-white'
                              : 'border border-red-200 text-red-700'
                          }`}
                        >
                          {asset.simulated_fault ? 'Encerrar Simulação' : 'Simular Queda'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
