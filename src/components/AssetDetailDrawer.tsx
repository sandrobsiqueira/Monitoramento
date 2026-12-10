import React, { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Cpu, Database, Thermometer, X } from 'lucide-react';
import type { IncidentLog, NetworkAsset, TelemetryPoint } from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { api } from '../services/api';
import {
  alertModeLabel,
  formatDuration,
  formatStorageSize,
  monitoringModeLabel,
  resolveMonitoringMode,
  statusLabel,
} from '../utils/validation';

interface AssetDetailDrawerProps {
  asset: NetworkAsset | null;
  theme: ThemeMode;
  onClose: () => void;
}

export function AssetDetailDrawer({ asset, theme, onClose }: AssetDetailDrawerProps) {
  const [liveAsset, setLiveAsset] = useState<NetworkAsset | null>(asset);
  const [history, setHistory] = useState<TelemetryPoint[]>([]);
  const [logs, setLogs] = useState<IncidentLog[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLiveAsset(asset);
  }, [asset]);

  const isDark = theme === 'dark';
  const gridStroke = isDark ? '#334155' : '#e2e8f0';
  const axisColor = isDark ? '#94a3b8' : '#64748b';
  const pingStroke = isDark ? '#38bdf8' : '#0f172a';
  const tooltipStyle = isDark
    ? {
      backgroundColor: '#0f172a',
      border: '1px solid #334155',
      borderRadius: '8px',
      color: '#f1f5f9',
    }
    : undefined;

  useEffect(() => {
    if (!asset) return;
    let active = true;
    const load = async () => {
      try {
        const res = await api.getAssetHistory(asset.id);
        if (!active) return;
        setLiveAsset(res.asset);
        setHistory(res.history);
        setLogs(res.logs);
      } catch {
        // ignore transient polling error
      } finally {
        if (active) setLoading(false);
      }
    };
    setLoading(true);
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [asset?.id]);

  if (!asset) return null;

  const currentAsset = liveAsset ?? asset;
  const assetMode = resolveMonitoringMode({
    monitoring_mode: currentAsset.monitoring_mode,
    snmp_enabled: currentAsset.snmp_enabled,
    asset_type: currentAsset.asset_type,
  });
  const isPeripheral = assetMode === 'SOMENTE_PING';
  const diskPartitions = currentAsset.disk_partitions ?? [];
  const hasDiskData =
    currentAsset.disk_percent !== null && currentAsset.disk_percent !== undefined;

  function storageBarColor(pct: number): string {
    if (pct >= 90) return 'bg-red-500';
    if (pct >= 75) return 'bg-amber-500';
    return 'bg-emerald-500';
  }

  function storageTextColor(pct: number): string {
    if (pct >= 90) return 'text-red-600';
    if (pct >= 75) return 'text-amber-700';
    return 'text-emerald-700';
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-asset-title"
    >
      <div
        className="fixed inset-0 bg-slate-900/40"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative w-full max-w-2xl bg-white h-full overflow-y-auto border-l border-slate-200 z-10 flex flex-col">
        <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-5 sm:px-6 py-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs text-slate-500">
              {monitoringModeLabel(assetMode)} · <span className="font-mono">{asset.ip_address}</span> · {asset.location}
            </p>
            <h2 id="drawer-asset-title" className="mt-0.5 font-display text-lg font-semibold text-slate-900 truncate">
              {asset.name}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Fechar detalhes de telemetria"
            onClick={onClose}
            className="w-10 h-10 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-6">
          {/* Asset Configuration Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-5 border-b border-slate-200 text-sm">
            <div>
              <p className="text-xs text-slate-500">Estado Atual</p>
              <p className="mt-1 font-semibold text-slate-900">{statusLabel(asset.status)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Perda de Pacotes</p>
              <p className="mt-1 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                {asset.packet_loss_pct}%
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Última Verificação</p>
              <p className="mt-1 font-mono text-xs text-slate-700 tabular-nums">
                {asset.last_checked_at
                  ? new Date(asset.last_checked_at).toLocaleTimeString('pt-BR')
                  : 'Aguardando'}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Tipo de Alerta</p>
              <p className="mt-1 font-medium text-slate-900">{alertModeLabel(currentAsset.alert_mode)}</p>
            </div>
          </div>

          {/* Fonte de Hardware (LibreHardwareMonitor / SNMP / psutil) */}
          {currentAsset.telemetry_source_hw && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <Cpu className="w-3.5 h-3.5 text-sky-600" aria-hidden="true" />
                <span>Fonte de Telemetria de Hardware:</span>
              </span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[11px] font-semibold border ${
                  currentAsset.telemetry_source_hw === 'LibreHardwareMonitor'
                    ? 'bg-sky-50 text-sky-800 border-sky-200'
                    : 'bg-slate-100 text-slate-700 border-slate-200'
                }`}
              >
                {currentAsset.telemetry_source_hw}
              </span>
            </div>
          )}

          {/* Seção Armazenamento / Disco (Disk U/T) */}
          {!isPeripheral && (hasDiskData || diskPartitions.length > 0) && (
            <section
              aria-label="Armazenamento e Disco"
              className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-sky-600" aria-hidden="true" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Armazenamento / Disco (Disk U/T)
                  </h3>
                </div>
                {hasDiskData && (
                  <span
                    className={`font-mono text-sm font-bold tabular-nums ${storageTextColor(currentAsset.disk_percent!)}`}
                  >
                    {currentAsset.disk_percent!.toFixed(1)}% ocupado
                  </span>
                )}
              </div>

              {hasDiskData && (
                <div className="space-y-2">
                  <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${storageBarColor(currentAsset.disk_percent!)}`}
                      style={{ width: `${Math.min(100, Math.max(0, currentAsset.disk_percent!))}%` }}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                      <span className="text-[11px] text-slate-500 block">Usado</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatStorageSize(currentAsset.disk_used_bytes)}
                      </span>
                    </div>
                    <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                      <span className="text-[11px] text-slate-500 block">Livre</span>
                      <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatStorageSize(currentAsset.disk_free_bytes)}
                      </span>
                    </div>
                    <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                      <span className="text-[11px] text-slate-500 block">Total</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatStorageSize(currentAsset.disk_total_bytes)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {diskPartitions.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-slate-600">
                    Partições detectadas ({diskPartitions.length})
                  </p>
                  <div className="space-y-2">
                    {diskPartitions.map((part) => (
                      <div
                        key={part.mount}
                        className="rounded-lg border border-slate-200 bg-white p-3 space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {part.mount}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 text-slate-600 border border-slate-200">
                              {part.fstype}
                            </span>
                            {part.temp_c !== null && part.temp_c !== undefined && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-amber-50 text-amber-800 border border-amber-200">
                                <Thermometer className="w-3 h-3" aria-hidden="true" />
                                <span>{part.temp_c.toFixed(1)}°C</span>
                              </span>
                            )}
                          </div>
                          <span
                            className={`font-mono text-xs font-semibold tabular-nums ${storageTextColor(part.percent)}`}
                          >
                            {part.percent.toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${storageBarColor(part.percent)}`}
                            style={{ width: `${Math.min(100, Math.max(0, part.percent))}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-600 tabular-nums">
                          <span>Usado: {formatStorageSize(part.used_bytes)}</span>
                          <span>Livre: {formatStorageSize(part.free_bytes)}</span>
                          <span>Total: {formatStorageSize(part.total_bytes)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {loading && history.length === 0 ? (
            <div className="h-48 rounded-xl bg-slate-100 animate-pulse" />
          ) : (
            <>
              {!isPeripheral && (
                <>
                  {/* Chart 1: CPU & Memória */}
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Uso de CPU e Memória (%)
                    </h3>
                    <div className="mt-3 h-48 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={history} margin={{ top: 5, right: 8, left: -16, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                          <XAxis dataKey="label" tick={{ fontSize: 11, fill: axisColor }} />
                          <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: axisColor }} />
                          <Tooltip contentStyle={tooltipStyle} />
                          <Area
                            type="monotone"
                            dataKey="cpu_usage"
                            name="CPU (%)"
                            stroke="#0284c7"
                            fill={isDark ? '#0369a1' : '#e0f2fe'}
                            fillOpacity={isDark ? 0.3 : 1}
                            strokeWidth={2}
                            connectNulls={false}
                          />
                          <Area
                            type="monotone"
                            dataKey="memory_usage"
                            name="Memória (%)"
                            stroke="#14b8a6"
                            fill={isDark ? '#0f766e' : '#ccfbf1'}
                            fillOpacity={isDark ? 0.25 : 0.4}
                            strokeWidth={2}
                            connectNulls={false}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Chart 2: Temperatura & Tráfego de Rede */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                    <div>
                      <h3 className="font-display text-sm font-semibold text-slate-900">
                        Temperatura (°C)
                      </h3>
                      <div className="mt-3 h-40 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={history} margin={{ top: 5, right: 8, left: -18, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                            <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisColor }} />
                            <YAxis domain={[20, 95]} tick={{ fontSize: 10, fill: axisColor }} />
                            <Tooltip contentStyle={tooltipStyle} />
                            <Line
                              type="monotone"
                              dataKey="temperature_c"
                              name="Temp (°C)"
                              stroke="#f59e0b"
                              strokeWidth={2}
                              dot={false}
                              connectNulls={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    <div>
                      <h3 className="font-display text-sm font-semibold text-slate-900">
                        Tráfego de Rede (Mbps)
                      </h3>
                      <div className="mt-3 h-40 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={history} margin={{ top: 5, right: 8, left: -12, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                            <XAxis dataKey="label" tick={{ fontSize: 10, fill: axisColor }} />
                            <YAxis tick={{ fontSize: 10, fill: axisColor }} />
                            <Tooltip contentStyle={tooltipStyle} />
                            <Line
                              type="monotone"
                              dataKey="network_rx_mbps"
                              name="Download (Mbps)"
                              stroke="#38bdf8"
                              strokeWidth={2}
                              dot={false}
                              connectNulls={false}
                            />
                            <Line
                              type="monotone"
                              dataKey="network_tx_mbps"
                              name="Upload (Mbps)"
                              stroke="#818cf8"
                              strokeWidth={2}
                              dot={false}
                              connectNulls={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Ping Chart (All Asset Types) */}
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Tempo de Resposta de Ping (ms)
                </h3>
                {isPeripheral && (
                  <p className="mt-1 text-xs text-slate-500">
                    Periférico configurado somente para monitoramento de ping. Quedas ficam registradas abaixo no banco de dados.
                  </p>
                )}
                <div className="mt-3 h-40 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={history} margin={{ top: 5, right: 8, left: -18, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: axisColor }} />
                      <YAxis tick={{ fontSize: 11, fill: axisColor }} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Line
                        type="monotone"
                        dataKey="ping_ms"
                        name="Ping (ms)"
                        stroke={pingStroke}
                        strokeWidth={2}
                        dot={{ r: 2 }}
                        connectNulls={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          )}

          {/* Asset Incident History from SQLite */}
          <div className="pt-4 border-t border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Histórico de Inatividade e Perdas de Ping (Banco Local)
            </h3>
            {logs.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">
                Nenhuma perda de ping ou incidente registrado para este ativo até o momento.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {logs.map((log) => (
                  <li key={log.id} className="py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-slate-700 tabular-nums">
                        {new Date(log.lost_at).toLocaleString('pt-BR')}
                      </span>
                      <span className="text-xs font-medium text-slate-500 tabular-nums">
                        Duração: {formatDuration(log.duration_sec)}
                      </span>
                    </div>
                    <p className="mt-1 text-slate-700 leading-relaxed">{log.details}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
