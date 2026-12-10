import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Battery,
  BatteryCharging,
  CircuitBoard,
  Cpu,
  Fan,
  Gauge,
  HardDrive,
  Info,
  ListFilter,
  MemoryStick,
  Monitor,
  Network,
  RefreshCw,
  Search,
  Thermometer,
  Zap,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  HardwareSensorCategory,
  HardwareSensorType,
  MachineHardwareSnapshot,
  NetworkAsset,
} from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { api } from '../services/api';
import { formatStorageSize } from '../utils/validation';
import { PaginationBar } from './PaginationBar';

interface MachineHardwareViewProps {
  theme: ThemeMode;
  assets: NetworkAsset[];
}

type RefreshIntervalOption = '2000' | '5000' | '10000' | 'paused';
type DashboardTab = 'overview' | 'sensors';

const ALL_CATEGORIES: HardwareSensorCategory[] = [
  'CPU',
  'GPU',
  'RAM',
  'Placa-mãe',
  'Disco',
  'Rede',
  'Bateria',
];

const ALL_SENSOR_TYPES: HardwareSensorType[] = [
  'Temperature',
  'Load',
  'Clock',
  'Voltage',
  'Fan',
  'Power',
  'Data',
  'Throughput',
  'Level',
  'Control',
];

const SENSOR_TYPE_LABELS: Record<HardwareSensorType, string> = {
  Temperature: 'Temperatura',
  Load: 'Carga (%)',
  Clock: 'Clock (MHz)',
  Voltage: 'Voltagem (V)',
  Fan: 'Ventoinha (RPM)',
  Power: 'Potência (W)',
  Data: 'Dados (GB/MB)',
  Throughput: 'Taxa (MB/s)',
  Level: 'Nível (%)',
  Control: 'Controle PWM',
};

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '-';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatGb(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '-';
  const gb = bytes / 1024 ** 3;
  if (gb < 1) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${gb.toFixed(1)} GB`;
}

function formatLinkSpeed(mbps: number | null): string {
  if (mbps === null || !Number.isFinite(mbps) || mbps <= 0) return '-';
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps % 1000 === 0 ? 0 : 1)} Gbps`;
  return `${Math.round(mbps)} Mbps`;
}

function formatSensorValue(val: number | null, unit: string): string {
  if (val === null || !Number.isFinite(val)) return '-';
  const formatted = Number.isInteger(val) ? String(val) : val.toFixed(Math.abs(val) < 10 ? 2 : 1);
  return unit ? `${formatted} ${unit}` : formatted;
}

function barColorByPct(pct: number | null): string {
  if (pct === null) return 'bg-slate-400';
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 75) return 'bg-amber-500';
  return 'bg-sky-500';
}

function tempColorClass(tempC: number | null): string {
  if (tempC === null) return 'text-slate-500';
  if (tempC >= 85) return 'text-red-600';
  if (tempC >= 70) return 'text-amber-600';
  return 'text-emerald-600';
}

export function MachineHardwareView({ theme, assets }: MachineHardwareViewProps) {
  const isDark = theme === 'dark';
  const [data, setData] = useState<MachineHardwareSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedAtivoId, setSelectedAtivoId] = useState<string>('local');
  const [refreshInterval, setRefreshInterval] = useState<RefreshIntervalOption>('2000');
  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');

  // Sensors Table state
  const [sensorSearch, setSensorSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('todas');
  const [typeFilter, setTypeFilter] = useState<string>('todos');
  const [sensorPage, setSensorPage] = useState(1);
  const [sensorPageSize, setSensorPageSize] = useState(25);

  const remoteCandidateAssets = useMemo(
    () =>
      assets.filter(
        (a) =>
          a.monitoring_mode === 'CLIENTE_PING' ||
          a.telemetry_source === 'agente' ||
          a.telemetry_source === 'local',
      ),
    [assets],
  );

  const fetchHardware = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const ativoNum = selectedAtivoId === 'local' ? null : Number(selectedAtivoId);
        const snap = await api.getMachineHardware(ativoNum);
        setData(snap);
        setError(null);
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os dados de hardware da máquina.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedAtivoId],
  );

  useEffect(() => {
    setLoading(true);
    void fetchHardware(false);
  }, [fetchHardware]);

  useEffect(() => {
    if (refreshInterval === 'paused') return;
    const ms = Number(refreshInterval);
    if (!Number.isFinite(ms) || ms < 1000) return;
    const timer = setInterval(() => {
      void fetchHardware(false);
    }, ms);
    return () => clearInterval(timer);
  }, [refreshInterval, fetchHardware]);

  // Reset pagination when filters change
  useEffect(() => {
    setSensorPage(1);
  }, [sensorSearch, categoryFilter, typeFilter, selectedAtivoId]);

  const filteredSensors = useMemo(() => {
    const list = data?.all_sensors ?? [];
    const term = sensorSearch.trim().toLowerCase();
    return list.filter((s) => {
      if (categoryFilter !== 'todas' && s.categoria !== categoryFilter) return false;
      if (typeFilter !== 'todos' && s.tipo !== typeFilter) return false;
      if (term) {
        const hay = `${s.hardware} ${s.categoria} ${s.nome} ${s.tipo} ${s.unidade}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [data?.all_sensors, sensorSearch, categoryFilter, typeFilter]);

  const paginatedSensors = useMemo(() => {
    const start = (sensorPage - 1) * sensorPageSize;
    return filteredSensors.slice(start, start + sensorPageSize);
  }, [filteredSensors, sensorPage, sensorPageSize]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of data?.all_sensors ?? []) {
      counts.set(s.categoria, (counts.get(s.categoria) ?? 0) + 1);
    }
    return counts;
  }, [data?.all_sensors]);

  // Chart theming
  const gridStroke = isDark ? '#1e293b' : '#e2e8f0';
  const axisTickColor = isDark ? '#94a3b8' : '#64748b';
  const tooltipStyle = {
    backgroundColor: isDark ? '#0f172a' : '#ffffff',
    borderColor: isDark ? '#334155' : '#e2e8f0',
    borderRadius: '0.5rem',
    fontSize: '12px',
    color: isDark ? '#f1f5f9' : '#0f172a',
  };

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <RefreshCw className="w-6 h-6 text-sky-600 animate-spin mx-auto mb-3" />
        <p className="text-sm font-medium text-slate-700">
          Coletando sensores de hardware da máquina em tempo real...
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Verificando LibreHardwareMonitor (porta 8085 / WMI) e telemetria nativa do sistema.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Real-Time Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                <Cpu className="w-5 h-5 text-sky-600" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 truncate">
                    {data?.host.hostname ?? 'Host Local'}
                  </h2>
                  {data?.lhm_active ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      LibreHardwareMonitor Ativo
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                      <span className="w-2 h-2 rounded-full bg-amber-500" />
                      {data?.host.is_remote ? 'Telemetria Remota' : 'Modo Básico (psutil / SO)'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {data?.host.os ?? '-'} · Arquitetura: <span className="font-mono">{data?.host.arch ?? '-'}</span> ·
                  Uptime: <strong className="text-slate-700 font-mono">{formatUptime(data?.host.uptime_sec ?? 0)}</strong> ·
                  Sensores: <strong className="text-slate-700 font-mono">{data?.all_sensors.length ?? 0}</strong>
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {remoteCandidateAssets.length > 0 && (
              <select
                aria-label="Selecionar máquina monitorada"
                value={selectedAtivoId}
                onChange={(e) => setSelectedAtivoId(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
              >
                <option value="local">Host Local (Esta Máquina)</option>
                {remoteCandidateAssets.map((a) => (
                  <option key={a.id} value={String(a.id)}>
                    {a.name} ({a.ip_address})
                  </option>
                ))}
              </select>
            )}

            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1">
              <Activity className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              <select
                aria-label="Intervalo de atualização"
                value={refreshInterval}
                onChange={(e) => setRefreshInterval(e.target.value as RefreshIntervalOption)}
                className="min-h-[28px] bg-transparent border-0 text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
              >
                <option value="2000">Atualizar: 2s</option>
                <option value="5000">Atualizar: 5s</option>
                <option value="10000">Atualizar: 10s</option>
                <option value="paused">Pausado</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => void fetchHardware(true)}
              disabled={refreshing}
              className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Atualizar Agora</span>
            </button>
          </div>
        </div>

        {/* Discreet hint when LibreHardwareMonitor is not running locally */}
        {data && !data.lhm_active && !data.host.is_remote && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              <strong>LibreHardwareMonitor não detectado na porta {data.lhm_port}:</strong> exibindo telemetria nativa do sistema operacional. Para liberar temperaturas reais de CPU/GPU/SMART, rotações de ventoinhas (Fans) e voltagens da placa-mãe, execute o{' '}
              <span className="font-mono font-semibold">LibreHardwareMonitor</span> como administrador e ative{' '}
              <span className="font-mono">Options → Remote Web Server → Run</span> (porta{' '}
              <span className="font-mono">{data.lhm_port}</span>).
            </p>
          </div>
        )}

        {error && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {/* Sub-navigation Tabs */}
        <div className="mt-4 pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-1 gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                activeTab === 'overview'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Gauge className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Visão Geral &amp; Gráficos</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('sensors')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                activeTab === 'sensors'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ListFilter className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Todos os Sensores ({data?.all_sensors.length ?? 0})</span>
            </button>
          </div>

          <span className="text-[11px] text-slate-400 font-mono tabular-nums">
            Última coleta:{' '}
            {data?.host.collected_at
              ? new Date(data.host.collected_at).toLocaleTimeString('pt-BR')
              : '-'}
          </span>
        </div>
      </div>

      {/* TAB 1: OVERVIEW + LIVE CHARTS + SUBSYSTEM CARDS */}
      {data && activeTab === 'overview' && (
        <div className="space-y-6">
          {/* Live Real-Time Charts (60-point sliding window) */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* Chart 1: CPU & RAM (%) */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Uso de CPU (%) e RAM (%)
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  {data.history.length}/60 pts
                </span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.history}>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisTickColor }} minTickGap={24} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: axisTickColor }} unit="%" width={38} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Line
                      type="monotone"
                      dataKey="cpu_pct"
                      name="CPU %"
                      stroke="#0ea5e9"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="ram_pct"
                      name="RAM %"
                      stroke="#8b5cf6"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 2: Temperatures (CPU, GPU, Disk °C) */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Temperaturas (CPU, GPU e Discos)
                </h3>
                <span className="text-[11px] font-mono text-slate-400">°C</span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.history}>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisTickColor }} minTickGap={24} />
                    <YAxis tick={{ fontSize: 10, fill: axisTickColor }} unit="°" width={36} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Line
                      type="monotone"
                      dataKey="cpu_temp_c"
                      name="CPU °C"
                      stroke="#ef4444"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="gpu_temp_c"
                      name="GPU °C"
                      stroke="#f59e0b"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="disk_temp_c"
                      name="Disco °C"
                      stroke="#10b981"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 3: Network Traffic (Mbps) & Disk Activity (MB/s) */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Rede (Mbps) &amp; Disco (MB/s)
                </h3>
                <span className="text-[11px] font-mono text-slate-400">Tempo Real</span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.history}>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisTickColor }} minTickGap={24} />
                    <YAxis tick={{ fontSize: 10, fill: axisTickColor }} width={40} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Line
                      type="monotone"
                      dataKey="net_rx_mbps"
                      name="Rx Mbps"
                      stroke="#06b6d4"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="net_tx_mbps"
                      name="Tx Mbps"
                      stroke="#6366f1"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="disk_read_mbps"
                      name="Disk R MB/s"
                      stroke="#10b981"
                      strokeWidth={1.75}
                      strokeDasharray="4 2"
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="disk_write_mbps"
                      name="Disk W MB/s"
                      stroke="#f97316"
                      strokeWidth={1.75}
                      strokeDasharray="4 2"
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Row 1: CPU + Cores & RAM / Virtual Memory */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* CPU + Núcleos */}
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                    <Cpu className="w-4 h-4 text-sky-600" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900">CPU &amp; Núcleos</h3>
                    <p className="text-xs text-slate-500 truncate" title={data.cpu.model}>
                      {data.cpu.model}
                    </p>
                  </div>
                </div>
                <span className="text-xl font-bold font-mono tabular-nums text-sky-600 shrink-0">
                  {data.cpu.total_load_pct !== null ? `${data.cpu.total_load_pct}%` : '-'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500 flex items-center gap-1">
                    <Thermometer className="w-3 h-3" /> Temperatura
                  </div>
                  <div className={`text-sm font-bold font-mono mt-0.5 ${tempColorClass(data.cpu.temp_c)}`}>
                    {data.cpu.temp_c !== null ? `${data.cpu.temp_c} °C` : '-'}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500 flex items-center gap-1">
                    <Gauge className="w-3 h-3" /> Clock
                  </div>
                  <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                    {data.cpu.clock_mhz !== null ? `${data.cpu.clock_mhz} MHz` : '-'}
                  </div>
                  {data.cpu.max_clock_mhz !== null && (
                    <div className="text-[10px] text-slate-400 font-mono">
                      Máx: {data.cpu.max_clock_mhz} MHz
                    </div>
                  )}
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500 flex items-center gap-1">
                    <Zap className="w-3 h-3" /> Consumo
                  </div>
                  <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                    {data.cpu.power_w !== null ? `${data.cpu.power_w} W` : '-'}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500">Núcleos / Threads</div>
                  <div className="text-sm font-bold font-mono text-slate-900 mt-0.5">
                    {data.cpu.cores_physical !== null
                      ? `${data.cpu.cores_physical}C / ${data.cpu.cores_logical}T`
                      : `${data.cpu.cores_logical} threads`}
                  </div>
                </div>
              </div>

              {data.cpu.cores.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    Carga e Temperatura por Núcleo
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-52 overflow-y-auto pr-1">
                    {data.cpu.cores.map((core) => (
                      <div
                        key={core.index}
                        className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 space-y-1"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-slate-700 truncate">{core.name}</span>
                          <span className="font-mono font-bold text-slate-900 tabular-nums">
                            {core.load_pct !== null ? `${core.load_pct}%` : '-'}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${barColorByPct(core.load_pct)}`}
                            style={{ width: `${Math.min(100, Math.max(0, core.load_pct ?? 0))}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
                          <span>{core.temp_c !== null ? `${core.temp_c}°C` : '—'}</span>
                          <span>{core.clock_mhz !== null ? `${core.clock_mhz} MHz` : ''}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* RAM / Memória Virtual */}
            <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                    <MemoryStick className="w-4 h-4 text-sky-600" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">RAM &amp; Memória Virtual</h3>
                    <p className="text-xs text-slate-500">
                      {data.memory.modules_summary ||
                        (data.memory.speed_mhz ? `DDR @ ${data.memory.speed_mhz} MHz` : 'Memória Física e Swap/Pagefile')}
                    </p>
                  </div>
                </div>
                <span className="text-xl font-bold font-mono tabular-nums text-sky-600">
                  {data.memory.ram_percent}%
                </span>
              </div>

              {/* RAM Física */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">Memória Física (RAM)</span>
                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                    {data.memory.ram_percent}%
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${barColorByPct(data.memory.ram_percent)}`}
                    style={{ width: `${Math.min(100, Math.max(0, data.memory.ram_percent))}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] font-mono">
                  <div>
                    <span className="text-slate-500 block">Usada</span>
                    <strong className="text-slate-900">{formatGb(data.memory.ram_used_bytes)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Livre</span>
                    <strong className="text-emerald-600">{formatGb(data.memory.ram_free_bytes)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Total</span>
                    <strong className="text-slate-900">{formatGb(data.memory.ram_total_bytes)}</strong>
                  </div>
                </div>
              </div>

              {/* Memória Virtual / Swap */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">Memória Virtual / Pagefile</span>
                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                    {data.memory.virtual_percent !== null ? `${data.memory.virtual_percent}%` : '-'}
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${barColorByPct(data.memory.virtual_percent)}`}
                    style={{ width: `${Math.min(100, Math.max(0, data.memory.virtual_percent ?? 0))}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] font-mono">
                  <div>
                    <span className="text-slate-500 block">Usada</span>
                    <strong className="text-slate-900">{formatGb(data.memory.virtual_used_bytes)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Livre</span>
                    <strong className="text-emerald-600">{formatGb(data.memory.virtual_free_bytes)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Total</span>
                    <strong className="text-slate-900">{formatGb(data.memory.virtual_total_bytes)}</strong>
                  </div>
                </div>
              </div>
            </section>
          </div>

          {/* Row 2: GPUs / VRAM & Discos / SMART */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* GPUs / VRAM */}
            <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                  <Monitor className="w-4 h-4 text-sky-600" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GPUs &amp; VRAM</h3>
                  <p className="text-xs text-slate-500">
                    {data.gpus.length > 0
                      ? `${data.gpus.length} adaptador(es) gráfico(s) detectado(s)`
                      : 'Nenhum adaptador gráfico reportado'}
                  </p>
                </div>
              </div>

              {data.gpus.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500 text-center">
                  Nenhuma GPU com sensores disponível no momento.
                </div>
              ) : (
                <div className="space-y-3">
                  {data.gpus.map((gpu, idx) => (
                    <div
                      key={`${gpu.name}-${idx}`}
                      className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 truncate" title={gpu.name}>
                          {gpu.name}
                        </span>
                        <span className={`text-xs font-mono font-bold shrink-0 ${tempColorClass(gpu.temp_c)}`}>
                          {gpu.temp_c !== null ? `${gpu.temp_c} °C` : '-'}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                        <div>
                          <span className="text-slate-500 block">Uso GPU</span>
                          <strong className="text-slate-900">
                            {gpu.load_pct !== null ? `${gpu.load_pct}%` : '-'}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Clock Core</span>
                          <strong className="text-slate-900">
                            {gpu.core_clock_mhz !== null ? `${gpu.core_clock_mhz} MHz` : '-'}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Fan / Energia</span>
                          <strong className="text-slate-900">
                            {gpu.fan_rpm !== null
                              ? `${gpu.fan_rpm} RPM`
                              : gpu.fan_pct !== null
                                ? `${gpu.fan_pct}%`
                                : gpu.power_w !== null
                                  ? `${gpu.power_w} W`
                                  : '-'}
                          </strong>
                        </div>
                      </div>

                      {(gpu.vram_total_bytes !== null || gpu.vram_used_bytes !== null) && (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-slate-500">VRAM</span>
                            <span className="font-mono text-slate-700">
                              {gpu.vram_used_bytes !== null ? formatGb(gpu.vram_used_bytes) : '—'} /{' '}
                              {gpu.vram_total_bytes !== null ? formatGb(gpu.vram_total_bytes) : '—'}
                              {gpu.vram_percent !== null ? ` (${gpu.vram_percent}%)` : ''}
                            </span>
                          </div>
                          {gpu.vram_percent !== null && (
                            <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${barColorByPct(gpu.vram_percent)}`}
                                style={{ width: `${Math.min(100, Math.max(0, gpu.vram_percent))}%` }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Discos / SMART */}
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                    <HardDrive className="w-4 h-4 text-sky-600" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Discos &amp; SMART (Disk U/T)</h3>
                    <p className="text-xs text-slate-500">
                      {data.disks.total_bytes !== null
                        ? `Livre: ${formatStorageSize(data.disks.free_bytes)} / Total: ${formatStorageSize(data.disks.total_bytes)}`
                        : 'Partições e atividade de leitura/escrita'}
                    </p>
                  </div>
                </div>
                <div className="text-right font-mono">
                  <span className="text-base font-bold text-slate-900">
                    {data.disks.percent !== null ? `${data.disks.percent}%` : '-'}
                  </span>
                  {(data.disks.read_mbps !== null || data.disks.write_mbps !== null) && (
                    <div className="text-[11px] text-slate-500">
                      R: {data.disks.read_mbps ?? 0} · W: {data.disks.write_mbps ?? 0} MB/s
                    </div>
                  )}
                </div>
              </div>

              {data.disks.partitions.length > 0 && (
                <div className="space-y-2">
                  {data.disks.partitions.map((p) => (
                    <div
                      key={p.mount}
                      className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-slate-900">{p.mount}</span>
                          {p.fstype && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-[10px] font-mono text-slate-700">
                              {p.fstype}
                            </span>
                          )}
                          {p.temp_c !== null && p.temp_c !== undefined && (
                            <span className={`text-[11px] font-mono font-semibold ${tempColorClass(p.temp_c)}`}>
                              {p.temp_c}°C
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-slate-700 tabular-nums">
                          <strong>{p.percent}%</strong> · Livre {formatStorageSize(p.free_bytes)} /{' '}
                          {formatStorageSize(p.total_bytes)}
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${barColorByPct(p.percent)}`}
                          style={{ width: `${Math.min(100, Math.max(0, p.percent))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {data.disks.physical.length > 0 && (
                <div className="pt-1">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    Unidades Físicas / SMART
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {data.disks.physical.map((d, idx) => (
                      <div
                        key={`${d.name}-${idx}`}
                        className="rounded-lg border border-slate-200 px-3 py-2 text-xs flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-800 truncate" title={d.model}>
                            {d.name}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500">
                            R: {d.read_mbps ?? 0} MB/s · W: {d.write_mbps ?? 0} MB/s
                          </p>
                        </div>
                        <div className="text-right font-mono shrink-0 space-y-0.5">
                          {d.temp_c !== null && (
                            <span className={`block text-[11px] font-bold ${tempColorClass(d.temp_c)}`}>
                              {d.temp_c} °C
                            </span>
                          )}
                          {d.health_pct !== null && (
                            <span className="block text-[11px] text-emerald-600 font-semibold">
                              SMART {d.health_pct}%
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Row 3: Motherboard / Fans / Voltages, Network & Battery */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Placa-mãe / Fans / Voltagens */}
            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                  <CircuitBoard className="w-4 h-4 text-sky-600" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900">Placa-mãe, Ventoinhas &amp; Voltagens</h3>
                  <p className="text-xs text-slate-500 truncate">
                    {[data.motherboard.manufacturer, data.motherboard.model, data.motherboard.chipset]
                      .filter(Boolean)
                      .join(' · ') || 'Sensores SuperIO / Chipset'}
                  </p>
                </div>
              </div>

              {data.motherboard.temperatures.length === 0 &&
              data.motherboard.fans.length === 0 &&
              data.motherboard.voltages.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500">
                  Sensores de ventoinhas (RPM), voltagens (Vcore/+3.3V/+5V/+12V) e VRM ficam disponíveis automaticamente quando o{' '}
                  <strong>LibreHardwareMonitor</strong> está ativo na porta {data.lhm_port}.
                </div>
              ) : (
                <div className="space-y-3.5">
                  {data.motherboard.temperatures.length > 0 && (
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                        Temperaturas da Placa
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {data.motherboard.temperatures.slice(0, 9).map((t, i) => (
                          <div
                            key={`${t.name}-${i}`}
                            className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 flex items-center justify-between text-xs"
                          >
                            <span className="text-slate-600 truncate mr-1">{t.name}</span>
                            <span className={`font-mono font-bold ${tempColorClass(t.value_c)}`}>
                              {t.value_c}°C
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {data.motherboard.fans.length > 0 && (
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5 flex items-center gap-1">
                        <Fan className="w-3 h-3" /> Ventoinhas (Fans)
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {data.motherboard.fans.map((f, i) => (
                          <div
                            key={`${f.name}-${i}`}
                            className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 flex items-center justify-between text-xs"
                          >
                            <span className="text-slate-600 truncate mr-1">{f.name}</span>
                            <span className="font-mono font-bold text-slate-900">
                              {f.rpm !== null ? `${f.rpm} RPM` : f.pwm_pct !== null ? `${f.pwm_pct}%` : '-'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {data.motherboard.voltages.length > 0 && (
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                        Voltagens (V)
                      </p>
                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="w-full text-xs">
                          <thead className="bg-slate-50 text-slate-500">
                            <tr>
                              <th className="text-left px-2.5 py-1.5 font-semibold">Linha</th>
                              <th className="text-right px-2.5 py-1.5 font-semibold">Atual</th>
                              <th className="text-right px-2.5 py-1.5 font-semibold">Mín</th>
                              <th className="text-right px-2.5 py-1.5 font-semibold">Máx</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 font-mono">
                            {data.motherboard.voltages.slice(0, 10).map((v, i) => (
                              <tr key={`${v.name}-${i}`}>
                                <td className="px-2.5 py-1.5 font-sans text-slate-700">{v.name}</td>
                                <td className="px-2.5 py-1.5 text-right font-semibold text-slate-900">
                                  {v.value_v.toFixed(3)} V
                                </td>
                                <td className="px-2.5 py-1.5 text-right text-slate-500">
                                  {v.min_v !== null ? `${v.min_v.toFixed(3)} V` : '-'}
                                </td>
                                <td className="px-2.5 py-1.5 text-right text-slate-500">
                                  {v.max_v !== null ? `${v.max_v.toFixed(3)} V` : '-'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Rede & Bateria */}
            <div className="lg:col-span-6 space-y-5">
              {/* Interfaces de Rede */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                      <Network className="w-4 h-4 text-sky-600" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Interfaces de Rede</h3>
                      <p className="text-xs text-slate-500">
                        {data.network.interfaces.length} interface(s) ativa(s)
                      </p>
                    </div>
                  </div>
                  <div className="text-right font-mono text-xs">
                    <span className="text-sky-600 font-semibold">↓ {data.network.total_rx_mbps} Mbps</span>
                    <span className="mx-1.5 text-slate-300">|</span>
                    <span className="text-indigo-500 font-semibold">↑ {data.network.total_tx_mbps} Mbps</span>
                  </div>
                </div>

                {data.network.interfaces.length === 0 ? (
                  <p className="text-xs text-slate-500">Nenhuma interface IPv4 ativa encontrada.</p>
                ) : (
                  <div className="space-y-2">
                    {data.network.interfaces.map((nic) => (
                      <div
                        key={`${nic.name}-${nic.ip}`}
                        className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-900 truncate">{nic.name}</span>
                            {nic.link_speed_mbps !== null && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono font-semibold text-emerald-700">
                                {formatLinkSpeed(nic.link_speed_mbps)}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                            IP: {nic.ip ?? '-'} {nic.mac ? `· MAC: ${nic.mac}` : ''}
                          </p>
                        </div>
                        <div className="font-mono text-[11px] sm:text-right shrink-0">
                          <span className="text-sky-600 font-semibold">↓ {nic.rx_mbps} Mbps</span>
                          <span className="mx-1.5 text-slate-300">·</span>
                          <span className="text-indigo-500 font-semibold">↑ {nic.tx_mbps} Mbps</span>
                          {(nic.total_rx_bytes !== null || nic.total_tx_bytes !== null) && (
                            <div className="text-[10px] text-slate-400">
                              Total: ↓ {formatStorageSize(nic.total_rx_bytes)} / ↑{' '}
                              {formatStorageSize(nic.total_tx_bytes)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Bateria */}
              <section className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center shrink-0">
                      {data.battery.present && data.battery.status.toLowerCase().includes('carreg') ? (
                        <BatteryCharging className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <Battery className="w-4 h-4 text-sky-600" aria-hidden="true" />
                      )}
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Bateria / Energia</h3>
                      <p className="text-xs text-slate-500">
                        {data.battery.present
                          ? data.battery.status
                          : 'Sem bateria detectada (Desktop / Servidor AC)'}
                      </p>
                    </div>
                  </div>
                  {data.battery.present && data.battery.percent !== null && (
                    <span className="text-lg font-bold font-mono text-emerald-600 tabular-nums">
                      {data.battery.percent}%
                    </span>
                  )}
                </div>

                {data.battery.present && (
                  <div className="mt-3 space-y-2.5">
                    <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500"
                        style={{ width: `${Math.min(100, Math.max(0, data.battery.percent ?? 0))}%` }}
                      />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                      <div>
                        <span className="text-slate-500 block">Autonomia</span>
                        <strong className="text-slate-900">
                          {data.battery.estimated_minutes !== null
                            ? `${Math.floor(data.battery.estimated_minutes / 60)}h ${data.battery.estimated_minutes % 60}m`
                            : '-'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Voltagem</span>
                        <strong className="text-slate-900">
                          {data.battery.voltage_v !== null ? `${data.battery.voltage_v} V` : '-'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Taxa</span>
                        <strong className="text-slate-900">
                          {data.battery.charge_rate_w !== null ? `${data.battery.charge_rate_w} W` : '-'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Desgaste</span>
                        <strong className="text-slate-900">
                          {data.battery.wear_level_pct !== null ? `${data.battery.wear_level_pct}%` : '-'}
                        </strong>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SEARCHABLE TABLE OF ALL SENSORS */}
      {data && activeTab === 'sensors' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Todos os Sensores Expostos ({filteredSensors.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Pesquise e filtre todos os sensores lidos em tempo real ({data.sensor_source_detail}).
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={sensorSearch}
                    onChange={(e) => setSensorSearch(e.target.value)}
                    placeholder="Buscar sensor, hardware ou unidade..."
                    className="w-full sm:w-64 min-h-[36px] pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                  />
                </div>

                <select
                  aria-label="Filtrar por tipo de sensor"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
                >
                  <option value="todos">Todos os Tipos</option>
                  {ALL_SENSOR_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {SENSOR_TYPE_LABELS[t]} ({t})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Category Quick Filter Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCategoryFilter('todas')}
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                  categoryFilter === 'todas'
                    ? 'bg-sky-600 text-white border-sky-600'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Todas ({data.all_sensors.length})
              </button>
              {ALL_CATEGORIES.map((cat) => {
                const count = categoryCounts.get(cat) ?? 0;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                      categoryFilter === cat
                        ? 'bg-sky-600 text-white border-sky-600'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {cat} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="text-left px-4 py-2.5 font-semibold">Hardware</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Categoria</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Sensor</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Tipo</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Atual</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Mínimo</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Máximo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedSensors.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      Nenhum sensor encontrado com os filtros selecionados.
                    </td>
                  </tr>
                ) : (
                  paginatedSensors.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-slate-800 max-w-[220px] truncate" title={s.hardware}>
                        {s.hardware}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                          {s.categoria}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 font-medium">{s.nome}</td>
                      <td className="px-4 py-2.5 text-slate-500 font-mono text-[11px]">{s.tipo}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatSensorValue(s.valor_atual, s.unidade)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                        {formatSensorValue(s.valor_min, s.unidade)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                        {formatSensorValue(s.valor_max, s.unidade)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <PaginationBar
            totalItems={filteredSensors.length}
            currentPage={sensorPage}
            pageSize={sensorPageSize}
            onPageChange={setSensorPage}
            onPageSizeChange={(size) => {
              setSensorPageSize(size);
              setSensorPage(1);
            }}
            itemLabel="sensores"
            pageSizeOptions={[15, 25, 50, 100]}
          />
        </section>
      )}
    </div>
  );
}
