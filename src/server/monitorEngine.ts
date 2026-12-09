import type {
  ActiveScreenAlert,
  AssetDiskVolume,
  NetworkAsset,
  SnmpRuntimeStatus,
  TelemetryPoint,
  TelemetrySource,
} from '../types/models';
import { evaluateAssetStatus } from '../utils/validation';
import {
  enqueueFullAssetsSnapshot,
  enqueueIncidentEvent,
  enqueueTelemetrySample,
} from './agent/cloudAgentService';
import { db, mapAssetRow, resolveAssetSnmpCommunity, type RawAssetRow } from './db';
import {
  dispatchEmailNotification,
  isSmtpConfigured,
} from './emailService';
import { collectHostHardwareSnapshot } from './hardwareMonitor';
import {
  collectLocalHostTelemetry,
  isLocalHostTarget,
  probeHost,
} from './networkProbe';
import { collectSnmpTelemetry } from './snmpClient';

export { dispatchEmailNotification, isSmtpConfigured };

const MAX_HISTORY_POINTS = 28;
const SCHEDULER_POLL_MS = 1000;
const MAX_CONCURRENT_PROBES = 8;
const PING_TIMEOUT_MS = 1500;
const REMOTE_TELEMETRY_TTL_MS = 30_000;

export interface RemoteTelemetryPayload {
  ip_address?: string;
  asset_id?: number;
  cpu_usage?: number | null;
  memory_usage?: number | null;
  temperature_c?: number | null;
  network_rx_mbps?: number | null;
  network_tx_mbps?: number | null;
  disk_usage_pct?: number | null;
  disk_used_gb?: number | null;
  disk_total_gb?: number | null;
  disk_temperature_c?: number | null;
}

interface StoredRemoteTelemetry {
  cpuUsage: number | null;
  memoryUsage: number | null;
  temperatureC: number | null;
  networkRxMbps: number | null;
  networkTxMbps: number | null;
  diskUsagePct: number | null;
  diskUsedGb: number | null;
  diskTotalGb: number | null;
  diskTemperatureC: number | null;
  receivedAt: number;
}

interface DiskRuntimeState {
  volumes: AssetDiskVolume[];
  temperatureC: number | null;
}

interface SnmpRuntimeState {
  status: SnmpRuntimeStatus;
  sysDescr: string | null;
  uptimeSec: number | null;
  error: string | null;
  source: TelemetrySource;
}

interface RuntimeState {
  historyByAsset: Map<number, TelemetryPoint[]>;
  forcedOfflineIds: Set<number>;
  activeAlerts: Map<number, ActiveScreenAlert>;
  openIncidentByAsset: Map<number, number>;
  lastSampledMsByAsset: Map<number, number>;
  remoteTelemetryByAsset: Map<number, StoredRemoteTelemetry>;
  snmpRuntimeByAsset: Map<number, SnmpRuntimeState>;
  diskRuntimeByAsset: Map<number, DiskRuntimeState>;
  inFlightAssetIds: Set<number>;
  engineRunning: boolean;
  tickInProgress: boolean;
  timer: NodeJS.Timeout | null;
}

const state: RuntimeState = {
  historyByAsset: new Map(),
  forcedOfflineIds: new Set(),
  activeAlerts: new Map(),
  openIncidentByAsset: new Map(),
  lastSampledMsByAsset: new Map(),
  remoteTelemetryByAsset: new Map(),
  snmpRuntimeByAsset: new Map(),
  diskRuntimeByAsset: new Map(),
  inFlightAssetIds: new Set(),
  engineRunning: true,
  tickInProgress: false,
  timer: null,
};

function formatTimeLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function pushHistoryPoint(assetId: number, point: TelemetryPoint): void {
  const list = state.historyByAsset.get(assetId) ?? [];
  list.push(point);
  if (list.length > MAX_HISTORY_POINTS) {
    list.splice(0, list.length - MAX_HISTORY_POINTS);
  }
  state.historyByAsset.set(assetId, list);
}

export function isAssetSimulatedFault(assetId: number): boolean {
  return state.forcedOfflineIds.has(assetId);
}

export function enrichAssetWithRuntime(asset: NetworkAsset): NetworkAsset {
  const snmpRt = state.snmpRuntimeByAsset.get(asset.id);
  const diskRt = state.diskRuntimeByAsset.get(asset.id);
  const defaultSource: TelemetrySource = asset.snmp_enabled
    ? 'snmp'
    : isLocalHostTarget(asset.ip_address)
      ? 'local'
      : 'ping';

  return {
    ...asset,
    simulated_fault: state.forcedOfflineIds.has(asset.id),
    snmp_status: asset.snmp_enabled ? snmpRt?.status ?? 'inativo' : 'inativo',
    snmp_sys_descr: snmpRt?.sysDescr ?? null,
    snmp_uptime_sec: snmpRt?.uptimeSec ?? null,
    snmp_error: asset.snmp_enabled ? snmpRt?.error ?? null : null,
    telemetry_source: snmpRt?.source ?? defaultSource,
    disk_temperature_c: diskRt?.temperatureC ?? null,
    disk_volumes: diskRt?.volumes ?? [],
  };
}

interface SampleOptions {
  isManual: boolean;
  suppressAlerts?: boolean;
}

async function sampleAsset(
  row: RawAssetRow,
  options: SampleOptions,
): Promise<NetworkAsset> {
  const asset = mapAssetRow(row);

  if (!asset.monitoring_enabled && !options.isManual) {
    return enrichAssetWithRuntime(asset);
  }

  if (state.inFlightAssetIds.has(asset.id) && !options.isManual) {
    return enrichAssetWithRuntime(asset);
  }

  state.inFlightAssetIds.add(asset.id);
  try {
    const isForcedOffline = state.forcedOfflineIds.has(asset.id);

    let pingOk = false;
    let nextPing: number | null = null;
    let packetLossPct = 100;
    let probeError: string | undefined;

    if (isForcedOffline) {
      pingOk = false;
      nextPing = null;
      packetLossPct = 100;
      probeError = 'Falha simulada manualmente para teste de alerta.';
    } else {
      const probe = await probeHost(asset.ip_address, PING_TIMEOUT_MS);
      pingOk = probe.reachable;
      nextPing = probe.pingMs;
      packetLossPct = probe.packetLossPct;
      probeError = probe.error;
    }

    const nowIso = new Date().toISOString();
    state.lastSampledMsByAsset.set(asset.id, Date.now());

    // Re-check that asset still exists in case it was deleted while ping was in flight
    const freshRow = db
      .prepare('SELECT * FROM network_assets WHERE id = ?')
      .get(asset.id) as RawAssetRow | undefined;
    if (!freshRow) {
      return enrichAssetWithRuntime(asset);
    }
    const freshAsset = mapAssetRow(freshRow);

    let nextCpu: number | null = null;
    let nextMem: number | null = null;
    let nextTemp: number | null = null;
    let nextRx: number | null = null;
    let nextTx: number | null = null;
    let nextDiskPct: number | null = null;
    let nextDiskUsedGb: number | null = null;
    let nextDiskTotalGb: number | null = null;
    let telemetrySource: TelemetrySource = 'ping';

    if (pingOk) {
      if (freshAsset.snmp_enabled) {
        const snmpData = await collectSnmpTelemetry(freshAsset.id, {
          host: freshAsset.ip_address,
          port: freshAsset.snmp_port ?? 161,
          community: resolveAssetSnmpCommunity(freshRow),
          version: freshAsset.snmp_version ?? '2c',
        });

        if (snmpData.ok) {
          telemetrySource = 'snmp';
          if (freshAsset.asset_type !== 'periferico') {
            nextCpu = snmpData.cpuUsage;
            nextMem = snmpData.memoryUsage;
            nextTemp = snmpData.temperatureC;
            nextRx = snmpData.networkRxMbps;
            nextTx = snmpData.networkTxMbps;
            nextDiskPct = snmpData.diskUsagePct ?? null;
            nextDiskUsedGb = snmpData.diskUsedGb ?? null;
            nextDiskTotalGb = snmpData.diskTotalGb ?? null;
            if (snmpData.diskVolumes && snmpData.diskVolumes.length > 0) {
              state.diskRuntimeByAsset.set(freshAsset.id, {
                volumes: snmpData.diskVolumes,
                temperatureC: null,
              });
            }
          }
          state.snmpRuntimeByAsset.set(freshAsset.id, {
            status: 'ok',
            sysDescr: snmpData.sysDescr,
            uptimeSec: snmpData.uptimeSec,
            error: null,
            source: 'snmp',
          });
        } else {
          state.snmpRuntimeByAsset.set(freshAsset.id, {
            status: 'erro',
            sysDescr: null,
            uptimeSec: null,
            error: snmpData.error ?? 'Sem resposta SNMP.',
            source: 'ping',
          });
        }
      } else {
        state.snmpRuntimeByAsset.delete(freshAsset.id);
      }

      // Fallback / coleta local ou agente Python para servidores/switches sem métricas SNMP
      if (freshAsset.asset_type !== 'periferico' && telemetrySource !== 'snmp') {
        if (isLocalHostTarget(freshAsset.ip_address)) {
          const [localStats, hostHw] = await Promise.all([
            collectLocalHostTelemetry(),
            collectHostHardwareSnapshot(false).catch(() => null),
          ]);
          nextCpu = hostHw?.cpu.load_pct ?? localStats.cpuUsage;
          nextMem = hostHw?.memory.used_pct ?? localStats.memoryUsage;
          nextTemp = hostHw?.cpu.temperature_c ?? localStats.temperatureC;
          nextRx = localStats.networkRxMbps;
          nextTx = localStats.networkTxMbps;
          telemetrySource = 'local';

          if (hostHw && hostHw.storage.length > 0) {
            const logicalVolumes = hostHw.storage.filter(
              (d) => d.total_gb !== null && d.total_gb > 0,
            );
            const sumTotal = logicalVolumes.reduce((acc, d) => acc + (d.total_gb ?? 0), 0);
            const sumUsed = logicalVolumes.reduce((acc, d) => acc + (d.used_gb ?? 0), 0);
            const maxDiskTemp = hostHw.storage.reduce<number | null>((max, d) => {
              if (d.temperature_c === null) return max;
              return max === null || d.temperature_c > max ? d.temperature_c : max;
            }, null);

            nextDiskTotalGb = sumTotal > 0 ? Number(sumTotal.toFixed(1)) : null;
            nextDiskUsedGb = sumTotal > 0 ? Number(sumUsed.toFixed(1)) : null;
            nextDiskPct =
              sumTotal > 0
                ? Number(Math.min(100, (sumUsed / sumTotal) * 100).toFixed(1))
                : hostHw.storage[0].used_pct;

            state.diskRuntimeByAsset.set(freshAsset.id, {
              temperatureC: maxDiskTemp,
              volumes: hostHw.storage.map((d) => ({
                name: d.name,
                used_pct: d.used_pct,
                used_gb: d.used_gb,
                total_gb: d.total_gb,
                free_gb: d.free_gb,
                temperature_c: d.temperature_c,
                health_pct: d.health_pct,
              })),
            });
          }
        } else {
          const remote = state.remoteTelemetryByAsset.get(freshAsset.id);
          if (remote && Date.now() - remote.receivedAt <= REMOTE_TELEMETRY_TTL_MS) {
            nextCpu = remote.cpuUsage;
            nextMem = remote.memoryUsage;
            nextTemp = remote.temperatureC;
            nextRx = remote.networkRxMbps;
            nextTx = remote.networkTxMbps;
            nextDiskPct = remote.diskUsagePct;
            nextDiskUsedGb = remote.diskUsedGb;
            nextDiskTotalGb = remote.diskTotalGb;
            if (remote.diskTemperatureC !== null) {
              state.diskRuntimeByAsset.set(freshAsset.id, {
                volumes: [],
                temperatureC: remote.diskTemperatureC,
              });
            }
            telemetrySource = 'agente';
          }
        }
        if (!freshAsset.snmp_enabled) {
          state.snmpRuntimeByAsset.set(freshAsset.id, {
            status: 'inativo',
            sysDescr: null,
            uptimeSec: null,
            error: null,
            source: telemetrySource,
          });
        }
      }
    } else if (freshAsset.snmp_enabled) {
      state.snmpRuntimeByAsset.set(freshAsset.id, {
        status: 'erro',
        sysDescr: null,
        uptimeSec: null,
        error: 'Ativo sem resposta ICMP (offline).',
        source: 'ping',
      });
    }

    const evaluation = evaluateAssetStatus({
      assetType: freshAsset.asset_type,
      pingOk,
      pingMs: nextPing,
      cpuUsage: nextCpu,
      tempC: nextTemp,
      cpuThreshold: freshAsset.cpu_threshold,
      tempThreshold: freshAsset.temp_threshold,
      pingThresholdMs: freshAsset.ping_threshold_ms,
    });

    const previousStatus = freshAsset.status;
    const isInitialCheck = freshAsset.last_checked_at === null || Boolean(options.suppressAlerts);
    let downtimeStartedAt = freshAsset.downtime_started_at;

    if (evaluation.status === 'offline') {
      if (!downtimeStartedAt) {
        downtimeStartedAt = nowIso;
      }

      if (!isInitialCheck && previousStatus !== 'offline') {
        const shouldSendEmail =
          (freshAsset.alert_mode === 'email' || freshAsset.alert_mode === 'ambos') &&
          Boolean(freshAsset.alert_email);

        const reasonDetail = probeError ?? evaluation.alertReason ?? 'Perda de conectividade ICMP.';
        const logDetails =
          freshAsset.asset_type === 'periferico'
            ? `Perda de ping registrada no banco para periférico ${freshAsset.name} (${freshAsset.ip_address}) em ${freshAsset.location}. ${reasonDetail}`
            : `Ativo ${freshAsset.name} (${freshAsset.ip_address}) ficou indisponível na rede. ${reasonDetail} Canal de alerta: ${freshAsset.alert_mode}.`;

        const inserted = db
          .prepare(
            `INSERT INTO incident_logs (
               asset_id, asset_name, asset_type, ip_address, event_type, severity,
               lost_at, recovered_at, duration_sec, alert_channel, email_sent, details
             ) VALUES (?, ?, ?, ?, 'ping_loss', 'critico', ?, NULL, NULL, ?, ?, ?)`,
          )
          .run(
            freshAsset.id,
            freshAsset.name,
            freshAsset.asset_type,
            freshAsset.ip_address,
            nowIso,
            freshAsset.alert_mode,
            shouldSendEmail ? 1 : 0,
            logDetails,
          );

        state.openIncidentByAsset.set(freshAsset.id, Number(inserted.lastInsertRowid));

        try {
          enqueueIncidentEvent(
            {
              asset_uid: freshAsset.asset_uid || `local-${freshAsset.id}`,
              asset_name: freshAsset.name,
              asset_type: freshAsset.asset_type,
              ip_address: freshAsset.ip_address,
              mac_address: freshAsset.mac_address ?? null,
              event_type: 'ping_loss',
              severity: 'critico',
              lost_at_utc: nowIso,
              recovered_at_utc: null,
              duration_sec: null,
              details: logDetails,
            },
            `inc-local-${Number(inserted.lastInsertRowid)}`,
          );
        } catch {
          // nunca bloqueia monitoramento local
        }

        if (freshAsset.alert_mode === 'tela' || freshAsset.alert_mode === 'ambos') {
          state.activeAlerts.set(freshAsset.id, {
            id: `alert-${freshAsset.id}-${Date.now()}`,
            asset_id: freshAsset.id,
            asset_name: freshAsset.name,
            asset_type: freshAsset.asset_type,
            ip_address: freshAsset.ip_address,
            severity: 'critico',
            alert_mode: freshAsset.alert_mode,
            message: `${freshAsset.name} (${freshAsset.ip_address}) sem resposta de ping na rede.`,
            started_at: nowIso,
          });
        }

        if (shouldSendEmail) {
          await dispatchEmailNotification({
            recipient: freshAsset.alert_email,
            subject: `[NetPulse ALERTA CRÍTICO] Perda de Ping — ${freshAsset.name} (${freshAsset.ip_address})`,
            body: `Alerta automático NetPulse Local\n\nAtivo: ${freshAsset.name}\nTipo: ${freshAsset.asset_type}\nIP/Host: ${freshAsset.ip_address}\nLocalização: ${freshAsset.location}\nData/Hora da Perda: ${new Date(nowIso).toLocaleString('pt-BR')}\nMotivo: ${reasonDetail}\n\nO registro de inatividade foi gravado no banco de dados local.`,
            category: 'alerta_ativo',
          });
        }
      }
    } else if (previousStatus === 'offline') {
      // Handle recovery from OFFLINE
      if (!isInitialCheck) {
        const startedMs = downtimeStartedAt ? Date.parse(downtimeStartedAt) : Date.now();
        const durationSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
        const openLogId = state.openIncidentByAsset.get(freshAsset.id);

        if (openLogId) {
          db.prepare(
            `UPDATE incident_logs
             SET recovered_at = ?, duration_sec = ?
             WHERE id = ?`,
          ).run(nowIso, durationSec, openLogId);
          state.openIncidentByAsset.delete(freshAsset.id);
        }

        const shouldSendRecoveryEmail =
          (freshAsset.alert_mode === 'email' || freshAsset.alert_mode === 'ambos') &&
          Boolean(freshAsset.alert_email);

        const recInserted = db.prepare(
          `INSERT INTO incident_logs (
             asset_id, asset_name, asset_type, ip_address, event_type, severity,
             lost_at, recovered_at, duration_sec, alert_channel, email_sent, details
           ) VALUES (?, ?, ?, ?, 'recovery', 'info', ?, ?, ?, ?, ?, ?)`,
        ).run(
          freshAsset.id,
          freshAsset.name,
          freshAsset.asset_type,
          freshAsset.ip_address,
          downtimeStartedAt ?? nowIso,
          nowIso,
          durationSec,
          freshAsset.alert_mode,
          shouldSendRecoveryEmail ? 1 : 0,
          `Conectividade restabelecida para ${freshAsset.name} (${freshAsset.ip_address}). Ping atual: ${nextPing?.toFixed(1) ?? '-'} ms. Inatividade total: ${durationSec}s.`,
        );

        try {
          enqueueIncidentEvent(
            {
              asset_uid: freshAsset.asset_uid || `local-${freshAsset.id}`,
              asset_name: freshAsset.name,
              asset_type: freshAsset.asset_type,
              ip_address: freshAsset.ip_address,
              mac_address: freshAsset.mac_address ?? null,
              event_type: 'recovery',
              severity: 'info',
              lost_at_utc: downtimeStartedAt ?? nowIso,
              recovered_at_utc: nowIso,
              duration_sec: durationSec,
              details: `Conectividade restabelecida para ${freshAsset.name} (${freshAsset.ip_address}). Ping atual: ${nextPing?.toFixed(1) ?? '-'} ms. Inatividade total: ${durationSec}s.`,
            },
            `inc-local-${Number(recInserted.lastInsertRowid)}`,
          );
        } catch {
          // nunca bloqueia monitoramento local
        }

        if (shouldSendRecoveryEmail) {
          await dispatchEmailNotification({
            recipient: freshAsset.alert_email,
            subject: `[NetPulse RECUPERADO] Conectividade Restabelecida — ${freshAsset.name} (${freshAsset.ip_address})`,
            body: `Notificação de recuperação NetPulse Local\n\nAtivo: ${freshAsset.name}\nTipo: ${freshAsset.asset_type}\nIP/Host: ${freshAsset.ip_address}\nLocalização: ${freshAsset.location}\nData/Hora da Recuperação: ${new Date(nowIso).toLocaleString('pt-BR')}\nPing Atual: ${nextPing?.toFixed(1) ?? '-'} ms\nTempo Total de Inatividade: ${durationSec}s`,
            category: 'alerta_ativo',
          });
        }
      }

      downtimeStartedAt = null;
      state.activeAlerts.delete(freshAsset.id);
    } else if (!isInitialCheck && evaluation.status === 'alerta' && previousStatus === 'online') {
      const shouldSendEmail =
        (freshAsset.alert_mode === 'email' || freshAsset.alert_mode === 'ambos') &&
        Boolean(freshAsset.alert_email);

      const warnInserted = db.prepare(
        `INSERT INTO incident_logs (
           asset_id, asset_name, asset_type, ip_address, event_type, severity,
           lost_at, recovered_at, duration_sec, alert_channel, email_sent, details
         ) VALUES (?, ?, ?, ?, 'threshold_alert', 'alerta', ?, NULL, NULL, ?, ?, ?)`,
      ).run(
        freshAsset.id,
        freshAsset.name,
        freshAsset.asset_type,
        freshAsset.ip_address,
        nowIso,
        freshAsset.alert_mode,
        shouldSendEmail ? 1 : 0,
        evaluation.alertReason ?? 'Limiar de telemetria excedido.',
      );

      try {
        enqueueIncidentEvent(
          {
            asset_uid: freshAsset.asset_uid || `local-${freshAsset.id}`,
            asset_name: freshAsset.name,
            asset_type: freshAsset.asset_type,
            ip_address: freshAsset.ip_address,
            mac_address: freshAsset.mac_address ?? null,
            event_type: 'threshold_alert',
            severity: 'alerta',
            lost_at_utc: nowIso,
            recovered_at_utc: null,
            duration_sec: null,
            details: evaluation.alertReason ?? 'Limiar de telemetria excedido.',
          },
          `inc-local-${Number(warnInserted.lastInsertRowid)}`,
        );
      } catch {
        // nunca bloqueia monitoramento local
      }

      if (freshAsset.alert_mode === 'tela' || freshAsset.alert_mode === 'ambos') {
        state.activeAlerts.set(freshAsset.id, {
          id: `warn-${freshAsset.id}-${Date.now()}`,
          asset_id: freshAsset.id,
          asset_name: freshAsset.name,
          asset_type: freshAsset.asset_type,
          ip_address: freshAsset.ip_address,
          severity: 'alerta',
          alert_mode: freshAsset.alert_mode,
          message: `${freshAsset.name}: ${evaluation.alertReason ?? 'Atenção na telemetria.'}`,
          started_at: nowIso,
        });
      }

      if (shouldSendEmail) {
        await dispatchEmailNotification({
          recipient: freshAsset.alert_email,
          subject: `[NetPulse ATENÇÃO] Limiar excedido — ${freshAsset.name}`,
          body: `Alerta de telemetria NetPulse Local\n\nAtivo: ${freshAsset.name} (${freshAsset.ip_address})\nDetalhes: ${evaluation.alertReason ?? 'Limiar ultrapassado'}\nData/Hora: ${new Date(nowIso).toLocaleString('pt-BR')}`,
          category: 'alerta_ativo',
        });
      }
    } else if (evaluation.status === 'online') {
      downtimeStartedAt = null;
      if (state.activeAlerts.has(freshAsset.id)) {
        state.activeAlerts.delete(freshAsset.id);
      }
    }

    db.prepare(
      `UPDATE network_assets
       SET status = ?,
           last_ping_ms = ?,
           cpu_usage = ?,
           memory_usage = ?,
           temperature_c = ?,
           network_rx_mbps = ?,
           network_tx_mbps = ?,
           disk_usage_pct = ?,
           disk_used_gb = ?,
           disk_total_gb = ?,
           packet_loss_pct = ?,
           downtime_started_at = ?,
           last_checked_at = ?
       WHERE id = ?`,
    ).run(
      evaluation.status,
      nextPing,
      nextCpu,
      nextMem,
      nextTemp,
      nextRx,
      nextTx,
      nextDiskPct,
      nextDiskUsedGb,
      nextDiskTotalGb,
      packetLossPct,
      downtimeStartedAt,
      nowIso,
      freshAsset.id,
    );

    pushHistoryPoint(freshAsset.id, {
      timestamp: nowIso,
      label: formatTimeLabel(nowIso),
      ping_ms: nextPing,
      cpu_usage: nextCpu,
      memory_usage: nextMem,
      disk_usage_pct: nextDiskPct,
      temperature_c: nextTemp,
      network_rx_mbps: nextRx,
      network_tx_mbps: nextTx,
      status: evaluation.status,
    });

    const updatedRow = db
      .prepare('SELECT * FROM network_assets WHERE id = ?')
      .get(freshAsset.id) as RawAssetRow | undefined;
    const enriched = enrichAssetWithRuntime(updatedRow ? mapAssetRow(updatedRow) : freshAsset);

    // Enfileira amostra de telemetria para sincronização Cloud (no-op quando desativado)
    try {
      enqueueTelemetrySample({
        asset_uid: enriched.asset_uid || `local-${enriched.id}`,
        name: enriched.name,
        asset_type: enriched.asset_type,
        ip_address: enriched.ip_address,
        mac_address: enriched.mac_address ?? null,
        location: enriched.location,
        collected_at_utc: nowIso,
        status: enriched.status,
        ping_ms: enriched.last_ping_ms,
        packet_loss_pct: enriched.packet_loss_pct,
        cpu_usage: enriched.cpu_usage,
        memory_usage: enriched.memory_usage,
        temperature_c: enriched.temperature_c,
        network_rx_mbps: enriched.network_rx_mbps,
        network_tx_mbps: enriched.network_tx_mbps,
        uptime_sec: enriched.snmp_uptime_sec ?? null,
        snmp_status: enriched.snmp_status ?? 'inativo',
        snmp_sys_descr: enriched.snmp_sys_descr ?? null,
        telemetry_source: enriched.telemetry_source ?? 'ping',
      });
      if (previousStatus !== evaluation.status) {
        enqueueFullAssetsSnapshot();
      }
    } catch {
      // Isolamento: falha na fila de sincronização nunca afeta o monitoramento local
    }

    return enriched;
  } finally {
    state.inFlightAssetIds.delete(asset.id);
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function consume(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => consume());
  await Promise.all(workers);
  return results;
}

export async function runMonitoringTick(forceAll = false): Promise<void> {
  if (!forceAll && !state.engineRunning) return;
  if (state.tickInProgress && !forceAll) return;

  if (!forceAll) {
    state.tickInProgress = true;
  }

  try {
    const now = Date.now();
    const rows = db.prepare('SELECT * FROM network_assets ORDER BY id ASC').all() as RawAssetRow[];
    const dueRows = rows.filter((row) => {
      if (!row.monitoring_enabled && !forceAll) return false;
      if (forceAll) return true;
      const lastMs = state.lastSampledMsByAsset.get(row.id);
      if (lastMs === undefined) return true;
      const intervalMs = Math.max(3, row.check_interval_sec || 5) * 1000;
      return now - lastMs >= intervalMs;
    });

    if (dueRows.length === 0) return;

    await runWithConcurrency(dueRows, MAX_CONCURRENT_PROBES, (row) =>
      sampleAsset(row, { isManual: forceAll }),
    );
  } finally {
    if (!forceAll) {
      state.tickInProgress = false;
    }
  }
}

export async function probeAllAssetsNow(): Promise<NetworkAsset[]> {
  const rows = db.prepare('SELECT * FROM network_assets ORDER BY id ASC').all() as RawAssetRow[];
  return runWithConcurrency(rows, MAX_CONCURRENT_PROBES, (row) =>
    sampleAsset(row, { isManual: true }),
  );
}

export async function probeAssetImmediate(
  assetId: number,
  options?: { suppressAlerts?: boolean },
): Promise<NetworkAsset | null> {
  const row = db
    .prepare('SELECT * FROM network_assets WHERE id = ?')
    .get(assetId) as RawAssetRow | undefined;
  if (!row) return null;
  return sampleAsset(row, {
    isManual: true,
    suppressAlerts: options?.suppressAlerts,
  });
}

export function startMonitoringEngine(): void {
  if (state.timer) return;
  // Trigger an immediate real network probe of all configured assets on startup
  void runMonitoringTick(false);
  state.timer = setInterval(() => {
    void runMonitoringTick(false);
  }, SCHEDULER_POLL_MS);
}

export function setEngineRunning(running: boolean): boolean {
  state.engineRunning = running;
  if (running) {
    void runMonitoringTick(false);
  }
  return state.engineRunning;
}

export function isEngineRunning(): boolean {
  return state.engineRunning;
}

export function getAssetHistory(assetId: number): TelemetryPoint[] {
  return state.historyByAsset.get(assetId) ?? [];
}

export function getActiveScreenAlerts(): ActiveScreenAlert[] {
  return Array.from(state.activeAlerts.values());
}

export function dismissScreenAlert(assetId: number): void {
  state.activeAlerts.delete(assetId);
}

export function clearAssetRuntime(assetId: number): void {
  state.historyByAsset.delete(assetId);
  state.forcedOfflineIds.delete(assetId);
  state.activeAlerts.delete(assetId);
  state.openIncidentByAsset.delete(assetId);
  state.lastSampledMsByAsset.delete(assetId);
  state.remoteTelemetryByAsset.delete(assetId);
  state.snmpRuntimeByAsset.delete(assetId);
  state.diskRuntimeByAsset.delete(assetId);
}

function sanitizeMetric(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Number(n.toFixed(2));
}

export async function ingestRemoteTelemetry(
  payload: RemoteTelemetryPayload,
): Promise<NetworkAsset | null> {
  let row: RawAssetRow | undefined;
  if (Number.isInteger(payload.asset_id) && (payload.asset_id ?? 0) > 0) {
    row = db
      .prepare('SELECT * FROM network_assets WHERE id = ?')
      .get(payload.asset_id) as RawAssetRow | undefined;
  } else if (payload.ip_address && payload.ip_address.trim()) {
    row = db
      .prepare('SELECT * FROM network_assets WHERE ip_address = ? LIMIT 1')
      .get(payload.ip_address.trim()) as RawAssetRow | undefined;
  }

  if (!row) return null;

  state.remoteTelemetryByAsset.set(row.id, {
    cpuUsage: sanitizeMetric(payload.cpu_usage, 0, 100),
    memoryUsage: sanitizeMetric(payload.memory_usage, 0, 100),
    temperatureC: sanitizeMetric(payload.temperature_c, 0, 130),
    networkRxMbps: sanitizeMetric(payload.network_rx_mbps, 0, 100_000),
    networkTxMbps: sanitizeMetric(payload.network_tx_mbps, 0, 100_000),
    diskUsagePct: sanitizeMetric(payload.disk_usage_pct, 0, 100),
    diskUsedGb: sanitizeMetric(payload.disk_used_gb, 0, 1_000_000),
    diskTotalGb: sanitizeMetric(payload.disk_total_gb, 0, 1_000_000),
    diskTemperatureC: sanitizeMetric(payload.disk_temperature_c, 0, 130),
    receivedAt: Date.now(),
  });

  return sampleAsset(row, { isManual: true });
}

export async function triggerManualPing(assetId: number): Promise<NetworkAsset | null> {
  const row = db
    .prepare('SELECT * FROM network_assets WHERE id = ?')
    .get(assetId) as RawAssetRow | undefined;
  if (!row) return null;

  const updated = await sampleAsset(row, { isManual: true });
  db.prepare(
    `INSERT INTO incident_logs (
       asset_id, asset_name, asset_type, ip_address, event_type, severity,
       lost_at, recovered_at, duration_sec, alert_channel, email_sent, details
     ) VALUES (?, ?, ?, ?, 'manual_test', ?, ?, ?, 0, ?, 0, ?)`,
  ).run(
    updated.id,
    updated.name,
    updated.asset_type,
    updated.ip_address,
    updated.status === 'offline' ? 'critico' : 'info',
    new Date().toISOString(),
    new Date().toISOString(),
    updated.alert_mode,
    updated.status === 'offline'
      ? `Teste manual de ping falhou: ativo ${updated.name} (${updated.ip_address}) sem resposta na rede.`
      : `Teste manual de ping concluído com sucesso em ${updated.last_ping_ms?.toFixed(1) ?? '-'} ms.`,
  );

  return updated;
}

export async function toggleSimulatedFault(
  assetId: number,
  forceOffline: boolean,
): Promise<NetworkAsset | null> {
  const row = db
    .prepare('SELECT * FROM network_assets WHERE id = ?')
    .get(assetId) as RawAssetRow | undefined;
  if (!row) return null;

  if (forceOffline) {
    state.forcedOfflineIds.add(assetId);
  } else {
    state.forcedOfflineIds.delete(assetId);
  }
  return sampleAsset(row, { isManual: true });
}
