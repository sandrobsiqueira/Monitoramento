import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BatteryCharging,
  CircuitBoard,
  Cloud,
  CloudOff,
  Cpu,
  Fan,
  Gauge,
  HardDrive,
  Loader2,
  MemoryStick,
  Monitor,
  Network,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Thermometer,
  Zap,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  HostHardwareHistoryPoint,
  HostHardwareSnapshot,
  LocalAgentStatusResponse,
} from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { api } from '../services/api';

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function sourceLabel(snap: HostHardwareSnapshot): string {
  switch (snap.source) {
    case 'librehardwaremonitor_lib':
      return `LibreHardwareMonitorLib ${snap.lhm_version ? `v${snap.lhm_version}` : ''}`.trim();
    case 'librehardwaremonitor_http':
      return 'LibreHardwareMonitor Web Server';
    case 'windows_cim':
      return 'Windows CIM Nativo (fallback)';
    default:
      return 'Sensores Nativos Linux';
  }
}

function pctTone(pct: number | null): string {
  if (pct === null) return 'bg-slate-300';
  if (pct >= 85) return 'bg-red-500';
  if (pct >= 65) return 'bg-amber-500';
  return 'bg-sky-500';
}

function tempTone(temp: number | null): string {
  if (temp === null) return 'text-slate-500';
  if (temp >= 85) return 'text-red-600';
  if (temp >= 70) return 'text-amber-600';
  return 'text-emerald-600';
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

export interface HostHardwareDashboardProps {
  snapshot: HostHardwareSnapshot;
  history?: HostHardwareHistoryPoint[];
  theme: ThemeMode;
  onRefresh?: () => void;
  refreshing?: boolean;
  headerBadge?: string;
}

export function HostHardwareDashboard({
  snapshot,
  history = [],
  theme,
  onRefresh,
  refreshing = false,
  headerBadge,
}: HostHardwareDashboardProps) {
  const isDark = theme === 'dark';
  const [sensorSearch, setSensorSearch] = useState('');
  const [sensorTypeFilter, setSensorTypeFilter] = useState('todos');

  const sensorTypes = useMemo(() => {
    const set = new Set<string>();
    for (const s of snapshot.sensors) {
      if (s.sensor_type) set.add(s.sensor_type);
    }
    return Array.from(set).sort();
  }, [snapshot.sensors]);

  const filteredSensors = useMemo(() => {
    const q = sensorSearch.trim().toLowerCase();
    return snapshot.sensors.filter((s) => {
      if (sensorTypeFilter !== 'todos' && s.sensor_type !== sensorTypeFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.hardware_name.toLowerCase().includes(q) ||
        s.hardware_type.toLowerCase().includes(q) ||
        s.sensor_type.toLowerCase().includes(q)
      );
    });
  }, [snapshot.sensors, sensorSearch, sensorTypeFilter]);

  return (
    <div className="space-y-5">
      {/* Banner Técnico da Máquina & LibreHardwareMonitor */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="w-5 h-5 text-sky-600" aria-hidden="true" />
            <h2 className="text-base font-bold text-slate-900">{snapshot.hostname}</h2>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
              {sourceLabel(snapshot)}
            </span>
            {headerBadge && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                {headerBadge}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            {snapshot.os_platform} {snapshot.os_release} ({snapshot.arch}) · Uptime:{' '}
            <strong className="font-mono text-slate-700">{formatUptime(snapshot.uptime_sec)}</strong>
            {' · '}
            <strong className="font-mono text-slate-700">{snapshot.sensor_count}</strong> sensores lidos
            {' · '}Atualizado em {new Date(snapshot.collected_at_utc).toLocaleTimeString('pt-BR')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold ${
              snapshot.is_admin
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
            title={
              snapshot.is_admin
                ? 'Coletor com privilégios elevados (leitura total de temperaturas, ventoinhas, voltagens e SMART).'
                : 'Para ler temperaturas de placa-mãe, ventoinhas e SMART, execute o NetPulse Client Agent instalado com privilégio elevado.'
            }
          >
            {snapshot.is_admin ? (
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{snapshot.is_admin ? 'Acesso Total (Admin)' : 'Modo Padrão (Sensores básicos)'}</span>
          </span>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Atualizar Sensores</span>
            </button>
          )}
        </div>
      </div>

      {/* Cards Principais: CPU + Memória + GPU */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* CPU */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Processador (CPU)
              </p>
              <h3 className="text-sm font-bold text-slate-900 truncate" title={snapshot.cpu.name}>
                {snapshot.cpu.name}
              </h3>
              <p className="text-[11px] text-slate-500">{snapshot.cpu.cores} threads lógicas</p>
            </div>
            <Cpu className="w-5 h-5 text-sky-600 shrink-0" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <p className="text-[11px] text-slate-500">Carga Total</p>
              <p className="text-xl font-bold font-mono text-slate-900 tabular-nums">
                {snapshot.cpu.load_pct !== null ? `${snapshot.cpu.load_pct.toFixed(1)}%` : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <p className="text-[11px] text-slate-500 flex items-center gap-1">
                <Thermometer className="w-3 h-3" /> Temperatura
              </p>
              <p className={`text-xl font-bold font-mono tabular-nums ${tempTone(snapshot.cpu.temperature_c)}`}>
                {snapshot.cpu.temperature_c !== null ? `${snapshot.cpu.temperature_c.toFixed(1)}°C` : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-2.5">
              <p className="text-[10px] text-slate-500 flex items-center gap-1">
                <Gauge className="w-3 h-3" /> Clock Médio
              </p>
              <p className="text-xs font-bold font-mono text-slate-800">
                {snapshot.cpu.clock_mhz !== null ? `${Math.round(snapshot.cpu.clock_mhz)} MHz` : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-2.5">
              <p className="text-[10px] text-slate-500 flex items-center gap-1">
                <Zap className="w-3 h-3" /> Potência / Volt
              </p>
              <p className="text-xs font-bold font-mono text-slate-800">
                {snapshot.cpu.power_w !== null ? `${snapshot.cpu.power_w.toFixed(1)}W` : '—'}
                {snapshot.cpu.voltage_v !== null ? ` · ${snapshot.cpu.voltage_v.toFixed(2)}V` : ''}
              </p>
            </div>
          </div>

          {snapshot.cpu.core_loads.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <p className="text-[11px] font-medium text-slate-500">Carga por Núcleo / Thread</p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 max-h-32 overflow-y-auto pr-1">
                {snapshot.cpu.core_loads.slice(0, 12).map((core) => (
                  <div key={core.name} className="space-y-0.5">
                    <div className="flex justify-between text-[10px] text-slate-500">
                      <span className="truncate">{core.name.replace(/^CPU\s*/i, '')}</span>
                      <span className="font-mono tabular-nums">{core.value.toFixed(0)}%</span>
                    </div>
                    <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pctTone(core.value)}`}
                        style={{ width: `${Math.min(100, Math.max(0, core.value))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* MEMÓRIA RAM */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Memória RAM
              </p>
              <h3 className="text-sm font-bold text-slate-900">
                {snapshot.memory.total_gb.toFixed(1)} GB Instalados
              </h3>
              <p className="text-[11px] text-slate-500">
                Disponível: {snapshot.memory.available_gb.toFixed(2)} GB
              </p>
            </div>
            <MemoryStick className="w-5 h-5 text-violet-600 shrink-0" />
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-bold font-mono text-slate-900 tabular-nums">
                {snapshot.memory.used_pct.toFixed(1)}%
              </span>
              <span className="text-xs font-mono text-slate-600">
                {snapshot.memory.used_gb.toFixed(2)} / {snapshot.memory.total_gb.toFixed(2)} GB
              </span>
            </div>
            <div className="h-2.5 w-full bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${pctTone(snapshot.memory.used_pct)}`}
                style={{ width: `${Math.min(100, snapshot.memory.used_pct)}%` }}
              />
            </div>
          </div>

          {snapshot.memory.virtual_total_gb !== null && (
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3 text-xs flex justify-between">
              <span className="text-slate-500">Memória Virtual (Commit)</span>
              <span className="font-mono font-semibold text-slate-800">
                {snapshot.memory.virtual_used_gb?.toFixed(1) ?? '—'} /{' '}
                {snapshot.memory.virtual_total_gb.toFixed(1)} GB
              </span>
            </div>
          )}

          {/* Bateria (se houver) */}
          {snapshot.battery && snapshot.battery.present && (
            <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-700/70 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-emerald-900 dark:text-emerald-100">
                <span className="flex items-center gap-1.5">
                  <BatteryCharging className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>Bateria ({snapshot.battery.status})</span>
                </span>
                <span className="font-mono font-bold text-sm text-emerald-950 dark:text-white tabular-nums">
                  {snapshot.battery.charge_pct !== null ? `${snapshot.battery.charge_pct.toFixed(0)}%` : '—'}
                </span>
              </div>
              {snapshot.battery.charge_pct !== null && (
                <div className="h-1.5 w-full bg-emerald-200/70 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 dark:bg-emerald-400"
                    style={{ width: `${Math.min(100, Math.max(0, snapshot.battery.charge_pct))}%` }}
                  />
                </div>
              )}
              {snapshot.battery.voltage_v !== null && (
                <p className="text-[11px] font-mono text-emerald-800 dark:text-emerald-200">
                  Tensão: {snapshot.battery.voltage_v.toFixed(2)}V
                  {snapshot.battery.power_w !== null ? ` · ${snapshot.battery.power_w.toFixed(1)}W` : ''}
                </p>
              )}
            </div>
          )}
        </div>

        {/* GPUs */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Placas de Vídeo (GPU)
              </p>
              <h3 className="text-sm font-bold text-slate-900">
                {snapshot.gpus.length} adaptador(es) detectado(s)
              </h3>
            </div>
            <Monitor className="w-5 h-5 text-emerald-600 shrink-0" />
          </div>

          {snapshot.gpus.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">
              Nenhuma GPU dedicada com sensores reportada neste host.
            </p>
          ) : (
            <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
              {snapshot.gpus.map((gpu, idx) => (
                <div
                  key={`${gpu.name}-${idx}`}
                  className="rounded-lg bg-slate-50 border border-slate-100 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-slate-900 truncate" title={gpu.name}>
                      {gpu.name}
                    </p>
                    <span className={`text-xs font-mono font-bold ${tempTone(gpu.temperature_c)}`}>
                      {gpu.temperature_c !== null ? `${gpu.temperature_c.toFixed(0)}°C` : '—'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono text-slate-600">
                    <div>Carga: {gpu.load_pct !== null ? `${gpu.load_pct.toFixed(0)}%` : '—'}</div>
                    <div>
                      VRAM:{' '}
                      {gpu.memory_used_mb !== null && gpu.memory_total_mb !== null
                        ? `${Math.round(gpu.memory_used_mb)}/${Math.round(gpu.memory_total_mb)}M`
                        : '—'}
                    </div>
                    <div>
                      {gpu.power_w !== null
                        ? `${gpu.power_w.toFixed(0)}W`
                        : gpu.core_clock_mhz !== null
                          ? `${Math.round(gpu.core_clock_mhz)}MHz`
                          : '—'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Gráficos em Tempo Real (quando histórico disponível) */}
      {history.length > 1 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
            <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-sky-600" />
              <span>Uso de CPU, RAM e GPU (%)</span>
            </h3>
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#334155' : '#e2e8f0'} />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} />
                  <Tooltip />
                  <Line type="monotone" dataKey="cpu_load_pct" name="CPU (%)" stroke="#0284c7" dot={false} />
                  <Line type="monotone" dataKey="memory_used_pct" name="RAM (%)" stroke="#8b5cf6" dot={false} />
                  <Line type="monotone" dataKey="gpu_load_pct" name="GPU (%)" stroke="#10b981" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
            <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Thermometer className="w-4 h-4 text-amber-600" />
              <span>Temperaturas CPU/GPU (°C) e Rede (Mbps)</span>
            </h3>
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#334155' : '#e2e8f0'} />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 10 }} />
                  <Tooltip />
                  <Line type="monotone" dataKey="cpu_temp_c" name="CPU (°C)" stroke="#ef4444" dot={false} />
                  <Line type="monotone" dataKey="gpu_temp_c" name="GPU (°C)" stroke="#f59e0b" dot={false} />
                  <Line type="monotone" dataKey="net_rx_mbps" name="Rede Rx (Mbps)" stroke="#06b6d4" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Armazenamento + Placa-mãe/Fans + Interfaces de Rede */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Armazenamento */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <HardDrive className="w-4 h-4 text-sky-600" />
            <span>Armazenamento &amp; Discos</span>
          </h3>
          {snapshot.storage.length === 0 ? (
            <p className="text-xs text-slate-500">Nenhum volume/disco reportado.</p>
          ) : (
            <div className="space-y-3">
              {snapshot.storage.map((d, i) => (
                <div key={`${d.name}-${i}`} className="rounded-lg bg-slate-50 border border-slate-100 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900 truncate">{d.name}</span>
                    <span className="font-mono text-[11px] text-slate-600">
                      {d.used_pct !== null ? `${d.used_pct.toFixed(0)}%` : d.mount}
                    </span>
                  </div>
                  {d.used_pct !== null && (
                    <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pctTone(d.used_pct)}`}
                        style={{ width: `${Math.min(100, d.used_pct)}%` }}
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-500">
                    {d.total_gb !== null && (
                      <span>
                        {d.used_gb?.toFixed(0)}/{d.total_gb.toFixed(0)} GB (livre {d.free_gb?.toFixed(0)} GB)
                      </span>
                    )}
                    {d.temperature_c !== null && (
                      <span className={tempTone(d.temperature_c)}>Temp: {d.temperature_c.toFixed(0)}°C</span>
                    )}
                    {d.health_pct !== null && <span>Saúde: {d.health_pct.toFixed(0)}%</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Placa-mãe, Temperaturas, Fans & Voltagens */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <CircuitBoard className="w-4 h-4 text-sky-600" />
            <span>Placa-mãe &amp; Refrigeração</span>
          </h3>
          <div>
            <p className="text-sm font-bold text-slate-900">{snapshot.motherboard.name}</p>
            {snapshot.motherboard.manufacturer && (
              <p className="text-xs text-slate-500">{snapshot.motherboard.manufacturer}</p>
            )}
          </div>
          {snapshot.motherboard.fans.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                <Fan className="w-3.5 h-3.5" /> Ventoinhas (RPM)
              </p>
              <div className="grid grid-cols-2 gap-1.5 text-xs font-mono">
                {snapshot.motherboard.fans.map((f) => (
                  <div key={f.name} className="rounded bg-slate-50 border border-slate-100 px-2 py-1 flex justify-between">
                    <span className="truncate text-slate-600">{f.name}</span>
                    <span className="font-semibold text-slate-900">{f.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {snapshot.motherboard.temperatures.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-slate-500">Temperaturas Placa-mãe</p>
              <div className="grid grid-cols-2 gap-1.5 text-xs font-mono">
                {snapshot.motherboard.temperatures.slice(0, 6).map((t) => (
                  <div key={t.name} className="rounded bg-slate-50 border border-slate-100 px-2 py-1 flex justify-between">
                    <span className="truncate text-slate-600">{t.name}</span>
                    <span className={`font-semibold ${tempTone(t.value)}`}>{t.value}°C</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {snapshot.motherboard.fans.length === 0 && snapshot.motherboard.temperatures.length === 0 && (
            <p className="text-xs text-slate-500">
              {snapshot.is_admin
                ? 'Chipset/EC sem sensores expostos nesta placa.'
                : 'Sensores SuperIO/Fans requerem execução com privilégio elevado (configurado automaticamente no Instalador do Cliente).'}
            </p>
          )}
        </div>

        {/* Interfaces de Rede */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Network className="w-4 h-4 text-sky-600" />
            <span>Interfaces de Rede do Host</span>
          </h3>
          <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
            {snapshot.networks.map((n, i) => (
              <div key={`${n.name}-${i}`} className="rounded-lg bg-slate-50 border border-slate-100 p-3 space-y-1">
                <p className="text-xs font-bold text-slate-900 truncate">{n.name}</p>
                <p className="text-[11px] font-mono text-slate-500">
                  {n.ip_address || 'Sem IPv4'} {n.mac_address ? `· ${n.mac_address}` : ''}
                </p>
                <p className="text-[11px] font-mono text-slate-700">
                  ↓ {n.rx_mbps !== null ? `${n.rx_mbps.toFixed(2)} Mbps` : '—'} · ↑{' '}
                  {n.tx_mbps !== null ? `${n.tx_mbps.toFixed(2)} Mbps` : '—'}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Tabela Completa de Todos os Sensores LibreHardwareMonitor */}
      {snapshot.sensors.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Todos os Sensores Detectados ({filteredSensors.length} / {snapshot.sensors.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Leitura direta via LibreHardwareMonitorLib (atual, mínimo e máximo)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={sensorSearch}
                  onChange={(e) => setSensorSearch(e.target.value)}
                  placeholder="Filtrar sensor ou hardware..."
                  className="min-h-[34px] pl-8 pr-3 py-1 rounded-lg border border-slate-200 text-xs"
                />
              </div>
              <select
                value={sensorTypeFilter}
                onChange={(e) => setSensorTypeFilter(e.target.value)}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 text-xs"
              >
                <option value="todos">Tipo: Todos</option>
                {sensorTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 px-4 font-semibold">Componente</th>
                  <th className="py-2 px-4 font-semibold">Sensor</th>
                  <th className="py-2 px-4 font-semibold">Tipo</th>
                  <th className="py-2 px-4 font-semibold text-right">Atual</th>
                  <th className="py-2 px-4 font-semibold text-right">Mín</th>
                  <th className="py-2 px-4 font-semibold text-right">Máx</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSensors.slice(0, 150).map((s, idx) => (
                  <tr key={`${s.identifier}-${idx}`} className="hover:bg-slate-50/70">
                    <td className="py-2 px-4">
                      <span className="font-medium text-slate-900">{s.hardware_name}</span>
                      <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                        ({s.hardware_type})
                      </span>
                    </td>
                    <td className="py-2 px-4 text-slate-700">{s.name}</td>
                    <td className="py-2 px-4 font-mono text-[11px] text-slate-500">{s.sensor_type}</td>
                    <td className="py-2 px-4 font-mono font-semibold text-slate-900 text-right tabular-nums">
                      {s.value !== null ? `${s.value} ${s.unit}` : '—'}
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-500 text-right tabular-nums">
                      {s.min !== null ? `${s.min} ${s.unit}` : '—'}
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-500 text-right tabular-nums">
                      {s.max !== null ? `${s.max} ${s.unit}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function ClientSystemMonitorDashboard({
  snapshot,
  history,
  theme,
  agentStatus,
  refreshing,
  syncing,
  onRefresh,
  onQuickSync,
  onOpenServerConfig,
}: {
  snapshot: HostHardwareSnapshot;
  history: HostHardwareHistoryPoint[];
  theme: ThemeMode;
  agentStatus: LocalAgentStatusResponse | null;
  refreshing: boolean;
  syncing: boolean;
  onRefresh: () => void;
  onQuickSync: () => void;
  onOpenServerConfig?: () => void;
}) {
  const isDark = theme === 'dark';
  const [sensorSearch, setSensorSearch] = useState('');
  const [sensorTypeFilter, setSensorTypeFilter] = useState('todos');

  const tooltipStyle = {
    backgroundColor: isDark ? '#0f172a' : '#ffffff',
    borderColor: isDark ? '#334155' : '#e2e8f0',
    color: isDark ? '#f1f5f9' : '#0f172a',
    borderRadius: '8px',
    fontSize: '11px',
  };
  const axisTickColor = isDark ? '#94a3b8' : '#64748b';
  const gridStroke = isDark ? '#1e293b' : '#e2e8f0';

  const sensorTypes = useMemo(() => {
    const set = new Set<string>();
    for (const s of snapshot.sensors) {
      if (s.sensor_type) set.add(s.sensor_type);
    }
    return Array.from(set).sort();
  }, [snapshot.sensors]);

  const filteredSensors = useMemo(() => {
    const q = sensorSearch.trim().toLowerCase();
    return snapshot.sensors.filter((s) => {
      if (sensorTypeFilter !== 'todos' && s.sensor_type !== sensorTypeFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.hardware_name.toLowerCase().includes(q) ||
        s.hardware_type.toLowerCase().includes(q) ||
        s.sensor_type.toLowerCase().includes(q)
      );
    });
  }, [snapshot.sensors, sensorSearch, sensorTypeFilter]);

  return (
    <div className="space-y-3">
      {/* Barra Compacta de Identificação do Equipamento + Status de Coleta/Envio */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-sky-600 shrink-0" aria-hidden="true" />
            <span className="text-sm font-bold text-slate-900">{snapshot.hostname}</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
              {sourceLabel(snapshot)}
            </span>
          </div>
          <span className="text-xs text-slate-500">
            {snapshot.os_platform} {snapshot.os_release} ({snapshot.arch}) · Uptime:{' '}
            <strong className="font-mono text-slate-700">{formatUptime(snapshot.uptime_sec)}</strong>
            {' · '}
            <strong className="font-mono text-slate-700">{snapshot.sensor_count}</strong> sensores
            {' · '}
            <span className="font-mono">
              {new Date(snapshot.collected_at_utc).toLocaleTimeString('pt-BR')}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {agentStatus && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenServerConfig}
                title={
                  agentStatus.configured
                    ? `Conectado a ${agentStatus.client_name || agentStatus.cloud_url} (${agentStatus.sync_status})`
                    : 'Clique para conectar a um Servidor Local ou Cloud'
                }
                className={`h-8 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  agentStatus.configured && agentStatus.sync_status === 'sincronizado'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : agentStatus.sync_status === 'falha_autenticacao'
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {agentStatus.configured ? (
                  <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <CloudOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="max-w-[190px] truncate">
                  {agentStatus.configured
                    ? agentStatus.client_name || agentStatus.cloud_url
                    : 'Servidor não configurado'}
                </span>
              </button>
              {agentStatus.configured && (
                <button
                  type="button"
                  onClick={onQuickSync}
                  disabled={syncing}
                  title="Enviar telemetria agora"
                  aria-label="Enviar telemetria agora"
                  className="h-8 w-8 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center justify-center cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          )}

          <span
            className={`h-8 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 ${
              snapshot.is_admin
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
            title={
              snapshot.is_admin
                ? 'Coletor com privilégios elevados (leitura total de temperaturas, ventoinhas, voltagens e SMART).'
                : 'Execute como Administrador (configurado automaticamente na instalação) para leitura completa de sensores.'
            }
          >
            {snapshot.is_admin ? (
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{snapshot.is_admin ? 'Sensores Completos' : 'Modo Padrão'}</span>
          </span>

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="h-8 px-3 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* Linha 1 (Full HD 4 Colunas): CPU · Memória RAM & Bateria · GPU · Armazenamento */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* 1. CPU */}
        <section className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Processador (CPU)
              </p>
              <h2 className="text-xs font-bold text-slate-900 truncate" title={snapshot.cpu.name}>
                {snapshot.cpu.name}
              </h2>
              <p className="text-[11px] text-slate-500">{snapshot.cpu.cores} threads lógicas</p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-xl font-bold font-mono text-slate-900 tabular-nums leading-none">
                {snapshot.cpu.load_pct !== null ? `${snapshot.cpu.load_pct.toFixed(1)}%` : '—'}
              </p>
              <p className="text-[10px] text-slate-400 mt-0.5">carga</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
              <p className="text-[10px] text-slate-500 flex items-center gap-1">
                <Thermometer className="w-3 h-3 shrink-0" /> Temp
              </p>
              <p className={`text-xs font-bold font-mono tabular-nums mt-0.5 ${tempTone(snapshot.cpu.temperature_c)}`}>
                {snapshot.cpu.temperature_c !== null ? `${snapshot.cpu.temperature_c.toFixed(1)}°C` : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
              <p className="text-[10px] text-slate-500 flex items-center gap-1">
                <Gauge className="w-3 h-3 shrink-0" /> Clock
              </p>
              <p className="text-xs font-bold font-mono text-slate-800 tabular-nums mt-0.5">
                {snapshot.cpu.clock_mhz !== null ? `${Math.round(snapshot.cpu.clock_mhz)} MHz` : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5">
              <p className="text-[10px] text-slate-500 flex items-center gap-1">
                <Zap className="w-3 h-3 shrink-0" /> Energia
              </p>
              <p className="text-xs font-bold font-mono text-slate-800 tabular-nums mt-0.5 truncate">
                {snapshot.cpu.power_w !== null ? `${snapshot.cpu.power_w.toFixed(1)}W` : '—'}
                {snapshot.cpu.voltage_v !== null ? ` · ${snapshot.cpu.voltage_v.toFixed(2)}V` : ''}
              </p>
            </div>
          </div>

          {snapshot.cpu.core_loads.length > 0 && (
            <div className="space-y-1">
              <div className="grid grid-cols-2 gap-x-2.5 gap-y-1 max-h-[108px] overflow-y-auto pr-1">
                {snapshot.cpu.core_loads.slice(0, 16).map((core) => (
                  <div key={core.name} className="space-y-0.5">
                    <div className="flex justify-between text-[10px] text-slate-500 leading-none">
                      <span className="truncate">{core.name.replace(/^CPU\s*/i, '')}</span>
                      <span className="font-mono tabular-nums">{core.value.toFixed(0)}%</span>
                    </div>
                    <div className="h-1 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pctTone(core.value)}`}
                        style={{ width: `${Math.min(100, Math.max(0, core.value))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 2. Memória RAM & Bateria */}
        <section className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col justify-between gap-2.5">
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Memória RAM
                </p>
                <h2 className="text-xs font-bold text-slate-900">
                  {snapshot.memory.total_gb.toFixed(1)} GB Instalados
                </h2>
                <p className="text-[11px] text-slate-500">
                  Disponível: <span className="font-mono text-emerald-600 font-medium">{snapshot.memory.available_gb.toFixed(2)} GB</span>
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-xl font-bold font-mono text-slate-900 tabular-nums leading-none">
                  {snapshot.memory.used_pct.toFixed(1)}%
                </p>
                <p className="text-[10px] font-mono text-slate-500 mt-0.5">
                  {snapshot.memory.used_gb.toFixed(1)}/{snapshot.memory.total_gb.toFixed(1)} GB
                </p>
              </div>
            </div>

            <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${pctTone(snapshot.memory.used_pct)}`}
                style={{ width: `${Math.min(100, snapshot.memory.used_pct)}%` }}
              />
            </div>

            {snapshot.memory.virtual_total_gb !== null && (
              <div className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5 text-[11px] flex items-center justify-between">
                <span className="text-slate-500">Memória Virtual (Commit)</span>
                <span className="font-mono font-semibold text-slate-800 tabular-nums">
                  {snapshot.memory.virtual_used_gb?.toFixed(1) ?? '—'} / {snapshot.memory.virtual_total_gb.toFixed(1)} GB
                </span>
              </div>
            )}
          </div>

          {snapshot.battery && snapshot.battery.present && (
            <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-700/70 px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-emerald-900 dark:text-emerald-100">
                <span className="flex items-center gap-1.5 truncate">
                  <BatteryCharging className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="truncate">Bateria ({snapshot.battery.status})</span>
                </span>
                <span className="font-mono font-bold text-emerald-950 dark:text-white tabular-nums">
                  {snapshot.battery.charge_pct !== null ? `${snapshot.battery.charge_pct.toFixed(0)}%` : '—'}
                </span>
              </div>
              {snapshot.battery.charge_pct !== null && (
                <div className="h-1.5 w-full bg-emerald-200/70 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 dark:bg-emerald-400"
                    style={{ width: `${Math.min(100, Math.max(0, snapshot.battery.charge_pct))}%` }}
                  />
                </div>
              )}
              {snapshot.battery.voltage_v !== null && (
                <p className="text-[10px] font-mono text-emerald-800 dark:text-emerald-200">
                  Tensão: {snapshot.battery.voltage_v.toFixed(2)}V
                  {snapshot.battery.power_w !== null ? ` · ${snapshot.battery.power_w.toFixed(1)}W` : ''}
                </p>
              )}
            </div>
          )}
        </section>

        {/* 3. Placas de Vídeo (GPU) */}
        <section className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Placas de Vídeo (GPU)
              </p>
              <h2 className="text-xs font-bold text-slate-900">
                {snapshot.gpus.length} adaptador(es)
              </h2>
            </div>
            <Monitor className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>

          {snapshot.gpus.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">Nenhuma GPU com sensores reportada.</p>
          ) : (
            <div className="space-y-2 max-h-[178px] overflow-y-auto pr-1">
              {snapshot.gpus.map((gpu, idx) => (
                <div
                  key={`${gpu.name}-${idx}`}
                  className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-2 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-slate-900 truncate" title={gpu.name}>
                      {gpu.name}
                    </p>
                    <span className={`text-xs font-mono font-bold shrink-0 ${tempTone(gpu.temperature_c)}`}>
                      {gpu.temperature_c !== null ? `${gpu.temperature_c.toFixed(0)}°C` : '—'}
                    </span>
                  </div>
                  {gpu.load_pct !== null && (
                    <div className="h-1 w-full bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pctTone(gpu.load_pct)}`}
                        style={{ width: `${Math.min(100, Math.max(0, gpu.load_pct))}%` }}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-600">
                    <span>Carga: {gpu.load_pct !== null ? `${gpu.load_pct.toFixed(0)}%` : '—'}</span>
                    <span>
                      VRAM:{' '}
                      {gpu.memory_used_mb !== null && gpu.memory_total_mb !== null
                        ? `${Math.round(gpu.memory_used_mb)}/${Math.round(gpu.memory_total_mb)}M`
                        : '—'}
                    </span>
                    <span>
                      {gpu.power_w !== null
                        ? `${gpu.power_w.toFixed(0)}W`
                        : gpu.core_clock_mhz !== null
                          ? `${Math.round(gpu.core_clock_mhz)}MHz`
                          : '—'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 4. Armazenamento & Discos */}
        <section className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Armazenamento &amp; Discos
              </p>
              <h2 className="text-xs font-bold text-slate-900">
                {snapshot.storage.length} unidade(s)
              </h2>
            </div>
            <HardDrive className="w-4 h-4 text-sky-600 shrink-0" />
          </div>

          {snapshot.storage.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">Nenhum volume/disco reportado.</p>
          ) : (
            <div className="space-y-2 max-h-[178px] overflow-y-auto pr-1">
              {snapshot.storage.map((d, i) => (
                <div
                  key={`${d.name}-${i}`}
                  className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900 truncate" title={d.name}>
                      {d.name}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-slate-700 shrink-0 tabular-nums">
                      {d.used_pct !== null ? `${d.used_pct.toFixed(0)}% ocupado` : d.mount || '—'}
                    </span>
                  </div>
                  {d.used_pct !== null && (
                    <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pctTone(d.used_pct)}`}
                        style={{ width: `${Math.min(100, d.used_pct)}%` }}
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] font-mono text-slate-500">
                    {d.total_gb !== null && (
                      <span>
                        Total: <strong className="text-slate-700">{formatDiskCapacity(d.total_gb)}</strong> · Livre:{' '}
                        <strong className="text-emerald-600">{formatDiskCapacity(d.free_gb)}</strong>
                      </span>
                    )}
                    <span className="flex items-center gap-2">
                      {d.temperature_c !== null && (
                        <span className={tempTone(d.temperature_c)}>{d.temperature_c.toFixed(0)}°C</span>
                      )}
                      {d.health_pct !== null && <span>Saúde {d.health_pct.toFixed(0)}%</span>}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Linha 2 (Full HD 12 Colunas): Gráfico 1 (4) · Gráfico 2 (4) · Placa-Mãe/Fans (2) · Rede (2) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-sky-600" />
              <span>Uso de CPU, RAM e GPU (%)</span>
            </h3>
            <div className="flex items-center gap-2 text-[10px] font-mono">
              <span className="text-sky-600">● CPU</span>
              <span className="text-violet-500">● RAM</span>
              <span className="text-emerald-500">● GPU</span>
            </div>
          </div>
          <div className="h-[170px] w-full">
            {history.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history} margin={{ top: 4, right: 6, left: -22, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisTickColor }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: axisTickColor }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Line type="monotone" dataKey="cpu_load_pct" name="CPU (%)" stroke="#0284c7" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="memory_used_pct" name="RAM (%)" stroke="#8b5cf6" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="gpu_load_pct" name="GPU (%)" stroke="#10b981" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                Coletando histórico em tempo real...
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Thermometer className="w-3.5 h-3.5 text-amber-600" />
              <span>Temperaturas (°C) &amp; Rede (Mbps)</span>
            </h3>
            <div className="flex items-center gap-2 text-[10px] font-mono">
              <span className="text-red-500">● CPU</span>
              <span className="text-amber-500">● GPU</span>
              <span className="text-cyan-500">● Rx</span>
            </div>
          </div>
          <div className="h-[170px] w-full">
            {history.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history} margin={{ top: 4, right: 6, left: -22, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisTickColor }} />
                  <YAxis tick={{ fontSize: 10, fill: axisTickColor }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Line type="monotone" dataKey="cpu_temp_c" name="CPU (°C)" stroke="#ef4444" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="gpu_temp_c" name="GPU (°C)" stroke="#f59e0b" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="net_rx_mbps" name="Rede Rx (Mbps)" stroke="#06b6d4" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                Coletando histórico em tempo real...
              </div>
            )}
          </div>
        </div>

        {/* Placa-mãe & Refrigeração */}
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <CircuitBoard className="w-3.5 h-3.5 text-sky-600 shrink-0" />
            <span className="truncate">Placa-mãe &amp; Fans</span>
          </h3>
          <div className="space-y-2 max-h-[170px] overflow-y-auto pr-1">
            <div>
              <p className="text-xs font-bold text-slate-900 truncate" title={snapshot.motherboard.name}>
                {snapshot.motherboard.name}
              </p>
              {snapshot.motherboard.manufacturer && (
                <p className="text-[10px] text-slate-500 truncate">{snapshot.motherboard.manufacturer}</p>
              )}
            </div>

            {snapshot.motherboard.fans.length > 0 && (
              <div className="space-y-1">
                <p className="text-[10px] font-semibold text-slate-500 flex items-center gap-1">
                  <Fan className="w-3 h-3" /> Ventoinhas (RPM)
                </p>
                {snapshot.motherboard.fans.map((f) => (
                  <div
                    key={f.name}
                    className="rounded bg-slate-50 border border-slate-100 px-2 py-1 text-[11px] font-mono flex justify-between gap-1"
                  >
                    <span className="truncate text-slate-600">{f.name}</span>
                    <span className="font-semibold text-slate-900 shrink-0">{f.value}</span>
                  </div>
                ))}
              </div>
            )}

            {snapshot.motherboard.temperatures.length > 0 && (
              <div className="space-y-1">
                <p className="text-[10px] font-semibold text-slate-500">Temperaturas</p>
                {snapshot.motherboard.temperatures.slice(0, 6).map((t) => (
                  <div
                    key={t.name}
                    className="rounded bg-slate-50 border border-slate-100 px-2 py-1 text-[11px] font-mono flex justify-between gap-1"
                  >
                    <span className="truncate text-slate-600">{t.name}</span>
                    <span className={`font-semibold shrink-0 ${tempTone(t.value)}`}>{t.value}°C</span>
                  </div>
                ))}
              </div>
            )}

            {snapshot.motherboard.fans.length === 0 && snapshot.motherboard.temperatures.length === 0 && (
              <p className="text-[11px] text-slate-500 leading-snug">
                {snapshot.is_admin
                  ? 'Sem sensores SuperIO expostos nesta placa.'
                  : 'Requer execução elevada para sensores de ventoinha.'}
              </p>
            )}
          </div>
        </div>

        {/* Interfaces de Rede */}
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Network className="w-3.5 h-3.5 text-sky-600 shrink-0" />
            <span className="truncate">Rede do Host</span>
          </h3>
          <div className="space-y-1.5 max-h-[170px] overflow-y-auto pr-1">
            {snapshot.networks.map((n, i) => (
              <div
                key={`${n.name}-${i}`}
                className="rounded-lg bg-slate-50 border border-slate-100 px-2.5 py-1.5 space-y-0.5"
              >
                <p className="text-[11px] font-bold text-slate-900 truncate" title={n.name}>
                  {n.name}
                </p>
                <p className="text-[10px] font-mono text-slate-500 truncate">
                  {n.ip_address || 'Sem IPv4'}
                </p>
                <p className="text-[10px] font-mono text-slate-700 tabular-nums">
                  ↓ {n.rx_mbps !== null ? `${n.rx_mbps.toFixed(1)}` : '—'} · ↑{' '}
                  {n.tx_mbps !== null ? `${n.tx_mbps.toFixed(1)}` : '—'} Mbps
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Linha 3: Sensores LibreHardwareMonitor (tabela compacta com rolagem interna para caber em Full HD) */}
      {snapshot.sensors.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-3.5 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Sensores LibreHardwareMonitor
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                ({filteredSensors.length} / {snapshot.sensors.length})
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={sensorSearch}
                  onChange={(e) => setSensorSearch(e.target.value)}
                  placeholder="Filtrar sensor ou hardware..."
                  className="h-7 pl-8 pr-2.5 rounded-lg border border-slate-200 text-xs w-52"
                />
              </div>
              <select
                value={sensorTypeFilter}
                onChange={(e) => setSensorTypeFilter(e.target.value)}
                className="h-7 px-2 rounded-lg border border-slate-200 text-xs"
              >
                <option value="todos">Tipo: Todos</option>
                {sensorTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto max-h-[190px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-1.5 px-3 font-semibold">Componente</th>
                  <th className="py-1.5 px-3 font-semibold">Sensor</th>
                  <th className="py-1.5 px-3 font-semibold">Tipo</th>
                  <th className="py-1.5 px-3 font-semibold text-right">Atual</th>
                  <th className="py-1.5 px-3 font-semibold text-right">Mín</th>
                  <th className="py-1.5 px-3 font-semibold text-right">Máx</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSensors.slice(0, 150).map((s, idx) => (
                  <tr key={`${s.identifier}-${idx}`} className="hover:bg-slate-50/70">
                    <td className="py-1.5 px-3">
                      <span className="font-medium text-slate-900">{s.hardware_name}</span>
                      <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                        ({s.hardware_type})
                      </span>
                    </td>
                    <td className="py-1.5 px-3 text-slate-700">{s.name}</td>
                    <td className="py-1.5 px-3 font-mono text-[11px] text-slate-500">{s.sensor_type}</td>
                    <td className="py-1.5 px-3 font-mono font-semibold text-slate-900 text-right tabular-nums">
                      {s.value !== null ? `${s.value} ${s.unit}` : '—'}
                    </td>
                    <td className="py-1.5 px-3 font-mono text-slate-500 text-right tabular-nums">
                      {s.min !== null ? `${s.min} ${s.unit}` : '—'}
                    </td>
                    <td className="py-1.5 px-3 font-mono text-slate-500 text-right tabular-nums">
                      {s.max !== null ? `${s.max} ${s.unit}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function HostHardwareView({
  theme,
  clientAgentMode = false,
  onOpenServerConfig,
}: {
  theme: ThemeMode;
  clientAgentMode?: boolean;
  onOpenServerConfig?: () => void;
}) {
  const [snapshot, setSnapshot] = useState<HostHardwareSnapshot | null>(null);
  const [history, setHistory] = useState<HostHardwareHistoryPoint[]>([]);
  const [agentStatus, setAgentStatus] = useState<LocalAgentStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const fetchData = useCallback(async (force = false) => {
    if (force) setRefreshing(true);
    try {
      const [hwRes, agRes] = await Promise.all([
        force ? api.refreshHostHardware() : api.getHostHardware(),
        clientAgentMode ? api.getLocalAgentStatus().catch(() => null) : Promise.resolve(null),
      ]);
      setSnapshot(hwRes.snapshot);
      setHistory(hwRes.history);
      if (agRes) setAgentStatus(agRes);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [clientAgentMode]);

  useEffect(() => {
    void fetchData(false);
    const timer = setInterval(() => {
      void fetchData(false);
    }, 5000);
    return () => clearInterval(timer);
  }, [fetchData]);

  async function handleQuickSync() {
    setSyncing(true);
    try {
      const res = await api.syncLocalAgentNow();
      setAgentStatus(res.status);
    } finally {
      setSyncing(false);
    }
  }

  if (loading || !snapshot) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>Lendo sensores de hardware via LibreHardwareMonitor...</span>
      </div>
    );
  }

  if (clientAgentMode) {
    return (
      <ClientSystemMonitorDashboard
        snapshot={snapshot}
        history={history}
        theme={theme}
        agentStatus={agentStatus}
        refreshing={refreshing}
        syncing={syncing}
        onRefresh={() => void fetchData(true)}
        onQuickSync={() => void handleQuickSync()}
        onOpenServerConfig={onOpenServerConfig}
      />
    );
  }

  return (
    <div className="space-y-5">
      <HostHardwareDashboard
        snapshot={snapshot}
        history={history}
        theme={theme}
        refreshing={refreshing}
        onRefresh={() => void fetchData(true)}
      />
    </div>
  );
}

