import type {
  ActiveScreenAlert,
  DiskPartitionMetric,
  FailureEventType,
  MachineHardwareSnapshot,
  MonitoringMode,
  NetworkAsset,
  SnmpRuntimeStatus,
  TelemetryPoint,
  TelemetrySource,
} from '../types/models';
import {
  evaluateAssetStatus,
  normalizeDiskMountLabel,
  resolveMonitoringMode,
} from '../utils/validation';
import { consolidateDiskMetrics } from './hardwareMonitor';
import { db, mapAssetRow, type RawAssetRow } from './db';
import { recordAuditLog } from './auditService';
import {
  buildNormalizationEmailTemplate,
  dispatchEmailNotification,
  isNormalizationEmailEnabled,
  isSmtpConfigured,
} from './emailService';
import {
  collectLocalHostTelemetry,
  isLocalHostTarget,
  probeHost,
} from './networkProbe';
import { clearSnmpTrafficBaseline, collectSnmpTelemetry } from './snmpClient';

export { dispatchEmailNotification, isSmtpConfigured };

const MAX_HISTORY_POINTS = 28;
const SCHEDULER_POLL_MS = 1000;
const MAX_CONCURRENT_PROBES = 8;
const PING_TIMEOUT_MS = 1500;
const REMOTE_TELEMETRY_TTL_MS = 30_000;

export interface RemoteTelemetryPayload {
  ip_address?: string;
  mac_address?: string | null;
  hostname?: string | null;
  asset_id?: number;
  cpu_usage?: number | null;
  memory_usage?: number | null;
  temperature_c?: number | null;
  network_rx_mbps?: number | null;
  network_tx_mbps?: number | null;
  disk_used_bytes?: number | null;
  disk_free_bytes?: number | null;
  disk_total_bytes?: number | null;
  disk_percent?: number | null;
  disk_partitions?: unknown;
  telemetry_source_hw?: string | null;
  hardware_snapshot?: unknown;
}

interface StoredRemoteTelemetry {
  cpuUsage: number | null;
  memoryUsage: number | null;
  temperatureC: number | null;
  networkRxMbps: number | null;
  networkTxMbps: number | null;
  diskUsedBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  diskPercent: number | null;
  diskPartitions: DiskPartitionMetric[];
  telemetrySourceHw: string | null;
  receivedAt: number;
}

interface SnmpRuntimeState {
  status: SnmpRuntimeStatus;
  vendor: string | null;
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
  remoteHardwareByAsset: Map<number, { snapshot: MachineHardwareSnapshot; receivedAt: number }>;
  snmpRuntimeByAsset: Map<number, SnmpRuntimeState>;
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
  remoteHardwareByAsset: new Map(),
  snmpRuntimeByAsset: new Map(),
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

export interface ClosedFailureIncident {
  id: number;
  tipo_evento: FailureEventType;
  mensagem_erro: string;
  inicio_falha: string;
  data_retorno: string;
  duracao_segundos: number;
}

function openAssetFailureLog(params: {
  assetId: number;
  assetName: string;
  assetIp: string;
  monitoringMode: MonitoringMode;
  eventType: Exclude<FailureEventType, 'RECUPERACAO'>;
  errorMessage: string;
  nowIso: string;
}): void {
  const isConnectivity = params.eventType === 'QUEDA' || params.eventType === 'TIMEOUT';
  const existingOpen = isConnectivity
    ? (db
        .prepare(
          `SELECT id FROM logs_falhas_ativos
           WHERE ativo_id = ? AND tipo_evento IN ('QUEDA', 'TIMEOUT') AND COALESCE(data_retorno, fim_falha) IS NULL
           ORDER BY id DESC LIMIT 1`,
        )
        .get(params.assetId) as { id: number } | undefined)
    : (db
        .prepare(
          `SELECT id FROM logs_falhas_ativos
           WHERE ativo_id = ? AND tipo_evento = ? AND COALESCE(data_retorno, fim_falha) IS NULL
           ORDER BY id DESC LIMIT 1`,
        )
        .get(params.assetId, params.eventType) as { id: number } | undefined);

  if (existingOpen) {
    // Evita duplicar linhas a cada ciclo de coleta enquanto o mesmo incidente persistir
    return;
  }

  db.prepare(
    `INSERT INTO logs_falhas_ativos (
       ativo_id, ativo_nome, ativo_ip, tipo_monitoramento, tipo_evento,
       mensagem_erro, inicio_falha, fim_falha, data_retorno, duracao_segundos, status_incidente
     ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'EM_ANDAMENTO')`,
  ).run(
    params.assetId,
    params.assetName,
    params.assetIp,
    params.monitoringMode,
    params.eventType,
    params.errorMessage,
    params.nowIso,
  );
}

function closeAssetFailureLogs(
  assetId: number,
  eventTypes: Array<Exclude<FailureEventType, 'RECUPERACAO'>>,
  nowIso: string,
): ClosedFailureIncident[] {
  if (eventTypes.length === 0) return [];
  const placeholders = eventTypes.map(() => '?').join(', ');
  const openRows = db
    .prepare(
      `SELECT id, tipo_evento, mensagem_erro, inicio_falha FROM logs_falhas_ativos
       WHERE ativo_id = ? AND tipo_evento IN (${placeholders}) AND COALESCE(data_retorno, fim_falha) IS NULL
       ORDER BY id DESC`,
    )
    .all(assetId, ...eventTypes) as Array<{
    id: number;
    tipo_evento: FailureEventType;
    mensagem_erro: string;
    inicio_falha: string;
  }>;

  if (openRows.length === 0) return [];

  const nowMs = Date.parse(nowIso);
  const updateStmt = db.prepare(
    `UPDATE logs_falhas_ativos
     SET fim_falha = ?, data_retorno = ?, duracao_segundos = ?, status_incidente = 'RESOLVIDO'
     WHERE id = ?`,
  );

  const closed: ClosedFailureIncident[] = [];
  for (const row of openRows) {
    const startMs = Date.parse(row.inicio_falha);
    const durationSec = Number.isFinite(startMs)
      ? Math.max(1, Math.round((nowMs - startMs) / 1000))
      : 1;
    updateStmt.run(nowIso, nowIso, durationSec, row.id);
    closed.push({
      id: row.id,
      tipo_evento: row.tipo_evento,
      mensagem_erro: row.mensagem_erro,
      inicio_falha: row.inicio_falha,
      data_retorno: nowIso,
      duracao_segundos: durationSec,
    });
  }
  return closed;
}

function scheduleNormalizationEmail(
  asset: NetworkAsset,
  incident: Pick<
    ClosedFailureIncident,
    'inicio_falha' | 'data_retorno' | 'duracao_segundos' | 'mensagem_erro'
  >,
): boolean {
  const wantsEmail =
    (asset.alert_mode === 'ambos' || asset.alert_mode === 'email') &&
    Boolean(asset.alert_email?.trim());
  if (!wantsEmail) return false;
  if (!isNormalizationEmailEnabled()) return false;

  const template = buildNormalizationEmailTemplate({
    assetName: asset.name,
    ipAddress: asset.ip_address,
    groupName: asset.grupo?.nome ?? null,
    location: asset.location,
    failureStartedAtIso: incident.inicio_falha,
    returnedAtIso: incident.data_retorno,
    durationSec: incident.duracao_segundos,
    previousReason: incident.mensagem_erro,
  });

  // Envio assíncrono não-bloqueante para nunca travar o loop de monitoramento nem o /painel
  setImmediate(() => {
    dispatchEmailNotification({
      recipient: asset.alert_email.trim(),
      subject: template.subject,
      body: template.text,
      html: template.html,
      category: 'alerta_ativo',
    })
      .then((deliveryStatus) => {
        if (deliveryStatus !== 'enviado_smtp') {
          console.error(
            `[monitorEngine] Falha ao enviar e-mail SMTP de normalização para ${asset.name} (${asset.ip_address}); salvo na caixa local.`,
          );
          recordAuditLog({
            entidade: 'NotificacaoSMTP',
            entidade_id: asset.id,
            acao: 'CREATE',
            dados_novos: {
              evento: 'NORMALIZACAO',
              ativo: asset.name,
              ip: asset.ip_address,
              destinatario: asset.alert_email.trim(),
              status_entrega: deliveryStatus,
            },
          });
        }
      })
      .catch((err: unknown) => {
        console.error(
          `[monitorEngine] Erro inesperado no envio SMTP de normalização para ${asset.name} (${asset.ip_address}):`,
          err,
        );
        try {
          recordAuditLog({
            entidade: 'NotificacaoSMTP',
            entidade_id: asset.id,
            acao: 'CREATE',
            dados_novos: {
              evento: 'NORMALIZACAO',
              ativo: asset.name,
              ip: asset.ip_address,
              destinatario: asset.alert_email.trim(),
              erro: err instanceof Error ? err.message : String(err),
            },
          });
        } catch {
          // ignora erro secundário de auditoria
        }
      });
  });

  return true;
}

export function enrichAssetWithRuntime(asset: NetworkAsset): NetworkAsset {
  const snmpRt = state.snmpRuntimeByAsset.get(asset.id);
  const mode = resolveMonitoringMode({
    monitoring_mode: asset.monitoring_mode,
    snmp_enabled: asset.snmp_enabled,
    asset_type: asset.asset_type,
  });

  const isSnmpMode = mode === 'SNMP_PING';
  const defaultSource: TelemetrySource = isSnmpMode
    ? 'snmp'
    : mode === 'CLIENTE_PING'
      ? isLocalHostTarget(asset.ip_address)
        ? 'local'
        : 'agente'
      : 'ping';

  return {
    ...asset,
    monitoring_mode: mode,
    snmp_enabled: isSnmpMode,
    simulated_fault: state.forcedOfflineIds.has(asset.id),
    snmp_status: isSnmpMode ? snmpRt?.status ?? 'inativo' : 'inativo',
    snmp_vendor: isSnmpMode ? snmpRt?.vendor ?? null : null,
    snmp_sys_descr: isSnmpMode ? snmpRt?.sysDescr ?? null : null,
    snmp_uptime_sec: isSnmpMode ? snmpRt?.uptimeSec ?? null : null,
    snmp_error: isSnmpMode ? snmpRt?.error ?? null : null,
    telemetry_source: snmpRt?.source ?? defaultSource,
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
      .prepare(
        `SELECT na.*,
                g.nome AS grupo_nome,
                g.cor AS grupo_cor,
                g.icone AS grupo_icone
         FROM network_assets na
         LEFT JOIN grupos_ativos g ON g.id = na.grupo_id
         WHERE na.id = ?`,
      )
      .get(asset.id) as RawAssetRow | undefined;
    if (!freshRow) {
      return enrichAssetWithRuntime(asset);
    }
    const freshAsset = mapAssetRow(freshRow);
    const mode = resolveMonitoringMode({
      monitoring_mode: freshAsset.monitoring_mode,
      snmp_enabled: freshAsset.snmp_enabled,
      asset_type: freshAsset.asset_type,
    });

    let nextCpu: number | null = null;
    let nextMem: number | null = null;
    let nextTemp: number | null = null;
    let nextRx: number | null = null;
    let nextTx: number | null = null;
    let nextDiskUsed: number | null = null;
    let nextDiskFree: number | null = null;
    let nextDiskTotal: number | null = null;
    let nextDiskPct: number | null = null;
    let nextDiskPartitions: DiskPartitionMetric[] = [];
    let nextTelemetrySourceHw: string | null = null;
    let telemetrySource: TelemetrySource = 'ping';
    let snmpFailedThisCycle = false;
    let snmpErrorMsg: string | null = null;
    let clientFailedThisCycle = false;
    let clientErrorMsg: string | null = null;

    if (pingOk) {
      if (mode === 'SNMP_PING') {
        const snmpData = await collectSnmpTelemetry(freshAsset.id, {
          host: freshAsset.ip_address,
          port: freshAsset.snmp_port ?? 161,
          community: freshAsset.snmp_community ?? 'public',
          version: freshAsset.snmp_version ?? '2c',
        });

        if (snmpData.ok) {
          telemetrySource = 'snmp';
          nextCpu = snmpData.cpuUsage;
          nextMem = snmpData.memoryUsage;
          nextTemp = snmpData.temperatureC;
          nextRx = snmpData.networkRxMbps;
          nextTx = snmpData.networkTxMbps;
          nextDiskUsed = snmpData.diskUsedBytes;
          nextDiskFree = snmpData.diskFreeBytes;
          nextDiskTotal = snmpData.diskTotalBytes;
          nextDiskPct = snmpData.diskPercent;
          nextDiskPartitions = snmpData.diskPartitions;
          nextTelemetrySourceHw = 'SNMP';
          state.snmpRuntimeByAsset.set(freshAsset.id, {
            status: 'ok',
            vendor: snmpData.vendor,
            sysDescr: snmpData.sysDescr,
            uptimeSec: snmpData.uptimeSec,
            error: null,
            source: 'snmp',
          });
        } else {
          snmpFailedThisCycle = true;
          snmpErrorMsg = snmpData.error ?? 'Sem resposta SNMP na porta configurada.';
          state.snmpRuntimeByAsset.set(freshAsset.id, {
            status: 'erro',
            vendor: null,
            sysDescr: null,
            uptimeSec: null,
            error: snmpErrorMsg,
            source: 'snmp',
          });
        }
      } else if (mode === 'CLIENTE_PING') {
        if (isLocalHostTarget(freshAsset.ip_address)) {
          const localStats = await collectLocalHostTelemetry();
          nextCpu = localStats.cpuUsage;
          nextMem = localStats.memoryUsage;
          nextTemp = localStats.temperatureC;
          nextRx = localStats.networkRxMbps;
          nextTx = localStats.networkTxMbps;
          nextDiskUsed = localStats.diskUsedBytes;
          nextDiskFree = localStats.diskFreeBytes;
          nextDiskTotal = localStats.diskTotalBytes;
          nextDiskPct = localStats.diskPercent;
          nextDiskPartitions = localStats.diskPartitions;
          nextTelemetrySourceHw = localStats.telemetrySourceHw;
          telemetrySource = 'local';
        } else {
          const remote = state.remoteTelemetryByAsset.get(freshAsset.id);
          if (remote && Date.now() - remote.receivedAt <= REMOTE_TELEMETRY_TTL_MS) {
            nextCpu = remote.cpuUsage;
            nextMem = remote.memoryUsage;
            nextTemp = remote.temperatureC;
            nextRx = remote.networkRxMbps;
            nextTx = remote.networkTxMbps;
            nextDiskUsed = remote.diskUsedBytes;
            nextDiskFree = remote.diskFreeBytes;
            nextDiskTotal = remote.diskTotalBytes;
            nextDiskPct = remote.diskPercent;
            nextDiskPartitions = remote.diskPartitions;
            nextTelemetrySourceHw = remote.telemetrySourceHw;
            telemetrySource = 'agente';
          } else if (remote) {
            clientFailedThisCycle = true;
            clientErrorMsg = `Agente cliente sem envio de telemetria há mais de ${Math.round(REMOTE_TELEMETRY_TTL_MS / 1000)}s.`;
            telemetrySource = 'agente';
          } else {
            telemetrySource = 'agente';
          }
        }
        state.snmpRuntimeByAsset.set(freshAsset.id, {
          status: 'inativo',
          vendor: null,
          sysDescr: null,
          uptimeSec: null,
          error: null,
          source: telemetrySource,
        });
      } else {
        // SOMENTE_PING: respeita estritamente o modo escolhido (apenas ICMP/latência)
        telemetrySource = 'ping';
        state.snmpRuntimeByAsset.delete(freshAsset.id);
      }
    } else if (mode === 'SNMP_PING') {
      state.snmpRuntimeByAsset.set(freshAsset.id, {
        status: 'erro',
        vendor: null,
        sysDescr: null,
        uptimeSec: null,
        error: 'Ativo sem resposta ICMP (offline).',
        source: 'snmp',
      });
    }

    const evaluation = evaluateAssetStatus({
      assetType: mode === 'SOMENTE_PING' ? 'periferico' : freshAsset.asset_type === 'periferico' ? 'servidor' : freshAsset.asset_type,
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
    let normalizationEmailDispatched = false;

    // Registro estruturado e deduplicado em logs_falhas_ativos (abertura, fechamento, downtime e SMTP de normalização)
    if (!isInitialCheck) {
      if (evaluation.status === 'offline') {
        const errText = probeError ?? evaluation.alertReason ?? 'Perda total de resposta ICMP.';
        const isTimeout = /timeout|esgotad|timed out/i.test(errText);
        openAssetFailureLog({
          assetId: freshAsset.id,
          assetName: freshAsset.name,
          assetIp: freshAsset.ip_address,
          monitoringMode: mode,
          eventType: isTimeout ? 'TIMEOUT' : 'QUEDA',
          errorMessage: errText,
          nowIso,
        });
      } else {
        const closedConnectivity = closeAssetFailureLogs(freshAsset.id, ['QUEDA', 'TIMEOUT'], nowIso);
        if (closedConnectivity.length > 0) {
          normalizationEmailDispatched = scheduleNormalizationEmail(
            freshAsset,
            closedConnectivity[0],
          );
        }

        if (mode === 'SNMP_PING') {
          if (snmpFailedThisCycle) {
            openAssetFailureLog({
              assetId: freshAsset.id,
              assetName: freshAsset.name,
              assetIp: freshAsset.ip_address,
              monitoringMode: mode,
              eventType: 'FALHA_SNMP',
              errorMessage: snmpErrorMsg ?? 'Falha na coleta SNMP.',
              nowIso,
            });
          } else {
            const closedSnmp = closeAssetFailureLogs(freshAsset.id, ['FALHA_SNMP'], nowIso);
            if (closedSnmp.length > 0 && !normalizationEmailDispatched) {
              normalizationEmailDispatched = scheduleNormalizationEmail(freshAsset, closedSnmp[0]);
            }
          }
        } else if (mode === 'CLIENTE_PING') {
          if (clientFailedThisCycle) {
            openAssetFailureLog({
              assetId: freshAsset.id,
              assetName: freshAsset.name,
              assetIp: freshAsset.ip_address,
              monitoringMode: mode,
              eventType: 'FALHA_CLIENTE',
              errorMessage: clientErrorMsg ?? 'Agente cliente sem resposta.',
              nowIso,
            });
          } else {
            const closedClient = closeAssetFailureLogs(freshAsset.id, ['FALHA_CLIENTE'], nowIso);
            if (closedClient.length > 0 && !normalizationEmailDispatched) {
              normalizationEmailDispatched = scheduleNormalizationEmail(
                freshAsset,
                closedClient[0],
              );
            }
          }
        }
      }
    }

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
        const openLogId =
          state.openIncidentByAsset.get(freshAsset.id) ??
          (
            db
              .prepare(
                `SELECT id FROM incident_logs
                 WHERE asset_id = ? AND event_type = 'ping_loss' AND recovered_at IS NULL
                 ORDER BY id DESC LIMIT 1`,
              )
              .get(freshAsset.id) as { id: number } | undefined
          )?.id;

        if (openLogId) {
          db.prepare(
            `UPDATE incident_logs
             SET recovered_at = ?, duration_sec = ?
             WHERE id = ?`,
          ).run(nowIso, durationSec, openLogId);
          state.openIncidentByAsset.delete(freshAsset.id);
        }

        // Fallback caso o ativo já estivesse offline antes de existir linha aberta em logs_falhas_ativos
        if (!normalizationEmailDispatched) {
          normalizationEmailDispatched = scheduleNormalizationEmail(freshAsset, {
            inicio_falha: downtimeStartedAt ?? nowIso,
            data_retorno: nowIso,
            duracao_segundos: durationSec,
            mensagem_erro: 'Perda de conectividade ICMP.',
          });
        }

        db.prepare(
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
          normalizationEmailDispatched ? 1 : 0,
          `Conectividade restabelecida para ${freshAsset.name} (${freshAsset.ip_address}). Ping atual: ${nextPing?.toFixed(1) ?? '-'} ms. Inatividade total: ${durationSec}s.`,
        );
      }

      downtimeStartedAt = null;
      state.activeAlerts.delete(freshAsset.id);
    } else if (!isInitialCheck && evaluation.status === 'alerta' && previousStatus === 'online') {
      const shouldSendEmail =
        (freshAsset.alert_mode === 'email' || freshAsset.alert_mode === 'ambos') &&
        Boolean(freshAsset.alert_email);

      db.prepare(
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

    const diskPartitionsJson =
      nextDiskPartitions.length > 0 ? JSON.stringify(nextDiskPartitions) : null;

    db.prepare(
      `UPDATE network_assets
       SET status = ?,
           last_ping_ms = ?,
           cpu_usage = ?,
           memory_usage = ?,
           temperature_c = ?,
           network_rx_mbps = ?,
           network_tx_mbps = ?,
           disk_percent = ?,
           disk_used_bytes = ?,
           disk_free_bytes = ?,
           disk_total_bytes = ?,
           disk_partitions_json = ?,
           telemetry_source_hw = ?,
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
      nextDiskUsed,
      nextDiskFree,
      nextDiskTotal,
      diskPartitionsJson,
      nextTelemetrySourceHw,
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
      temperature_c: nextTemp,
      network_rx_mbps: nextRx,
      network_tx_mbps: nextTx,
      disk_percent: nextDiskPct,
      status: evaluation.status,
    });

    const updatedRow = db
      .prepare('SELECT * FROM network_assets WHERE id = ?')
      .get(freshAsset.id) as RawAssetRow | undefined;
    return enrichAssetWithRuntime(updatedRow ? mapAssetRow(updatedRow) : freshAsset);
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

    await runWithConcurrency(dueRows, MAX_CONCURRENT_PROBES, async (row) => {
      try {
        return await sampleAsset(row, { isManual: forceAll });
      } catch (err) {
        console.error(`[monitorEngine] Erro ao sondar ativo #${row.id} (${row.ip_address}):`, err);
        return enrichAssetWithRuntime(mapAssetRow(row));
      }
    });
  } catch (err) {
    console.error('[monitorEngine] Erro no ciclo de monitoramento em segundo plano:', err);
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

export function getRemoteHardwareSnapshot(assetId: number): MachineHardwareSnapshot | null {
  const entry = state.remoteHardwareByAsset.get(assetId);
  if (!entry) return null;
  if (Date.now() - entry.receivedAt > 120_000) return null;
  return entry.snapshot;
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
  state.remoteHardwareByAsset.delete(assetId);
  state.snmpRuntimeByAsset.delete(assetId);
  clearSnmpTrafficBaseline(assetId);
}

function sanitizeMetric(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Number(n.toFixed(2));
}

function sanitizeBytes(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function sanitizeDiskPartitions(raw: unknown): DiskPartitionMetric[] {
  if (!Array.isArray(raw)) return [];
  const out: DiskPartitionMetric[] = [];
  for (const item of raw.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const total = sanitizeBytes(obj.total_bytes);
    const used = sanitizeBytes(obj.used_bytes);
    if (total === null || total <= 0 || used === null) continue;
    const free = sanitizeBytes(obj.free_bytes) ?? Math.max(0, total - used);
    const pct =
      sanitizeMetric(obj.percent, 0, 100) ??
      Number(Math.min(100, Math.max(0, (used / total) * 100)).toFixed(1));
    const tempC = sanitizeMetric(obj.temp_c, 5, 125);
    out.push({
      mount: normalizeDiskMountLabel(String(obj.mount ?? 'Disco')),
      fstype: String(obj.fstype ?? '').trim().slice(0, 32) || 'FS',
      used_bytes: Math.min(total, used),
      free_bytes: Math.min(total, free),
      total_bytes: total,
      percent: pct,
      temp_c: tempC,
    });
  }
  return out;
}

function normalizeMacForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/-/g, ':');
  if (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export async function ingestRemoteTelemetry(
  payload: RemoteTelemetryPayload,
): Promise<NetworkAsset | null> {
  let row: RawAssetRow | undefined;
  const incomingIp = payload.ip_address?.trim() || '';
  const incomingMac = normalizeMacForMatch(payload.mac_address);
  const incomingHost = payload.hostname?.trim() || '';

  if (Number.isInteger(payload.asset_id) && (payload.asset_id ?? 0) > 0) {
    row = db
      .prepare('SELECT * FROM network_assets WHERE id = ?')
      .get(payload.asset_id) as RawAssetRow | undefined;
  }

  // Conciliação por MAC Address (evita perda de vínculo caso o DHCP altere o IP)
  if (!row && incomingMac) {
    row = db
      .prepare(`SELECT * FROM network_assets WHERE upper(replace(mac_address, '-', ':')) = ? LIMIT 1`)
      .get(incomingMac) as RawAssetRow | undefined;
    if (row && incomingIp && row.ip_address !== incomingIp && !incomingIp.startsWith('127.')) {
      db.prepare('UPDATE network_assets SET ip_address = ? WHERE id = ?').run(incomingIp, row.id);
      row = { ...row, ip_address: incomingIp };
    }
  }

  // Conciliação por IP
  if (!row && incomingIp) {
    row = db
      .prepare('SELECT * FROM network_assets WHERE ip_address = ? LIMIT 1')
      .get(incomingIp) as RawAssetRow | undefined;
    if (row && incomingMac && !row.mac_address) {
      db.prepare('UPDATE network_assets SET mac_address = ? WHERE id = ?').run(incomingMac, row.id);
      row = { ...row, mac_address: incomingMac };
    }
  }

  // Fallback por Hostname (nome cadastrado)
  if (!row && incomingHost) {
    row = db
      .prepare('SELECT * FROM network_assets WHERE lower(name) = lower(?) LIMIT 1')
      .get(incomingHost) as RawAssetRow | undefined;
  }

  if (!row) return null;

  const partitions = sanitizeDiskPartitions(payload.disk_partitions);
  const consolidated = consolidateDiskMetrics(partitions);

  const diskTotalBytes = sanitizeBytes(payload.disk_total_bytes) ?? consolidated.diskTotalBytes;
  const diskUsedBytes = sanitizeBytes(payload.disk_used_bytes) ?? consolidated.diskUsedBytes;
  const diskFreeBytes =
    sanitizeBytes(payload.disk_free_bytes) ??
    consolidated.diskFreeBytes ??
    (diskTotalBytes !== null && diskUsedBytes !== null
      ? Math.max(0, diskTotalBytes - diskUsedBytes)
      : null);
  const diskPercent =
    sanitizeMetric(payload.disk_percent, 0, 100) ??
    consolidated.diskPercent ??
    (diskTotalBytes && diskTotalBytes > 0 && diskUsedBytes !== null
      ? Number(Math.min(100, Math.max(0, (diskUsedBytes / diskTotalBytes) * 100)).toFixed(1))
      : null);
  const rawHwSource =
    typeof payload.telemetry_source_hw === 'string' && payload.telemetry_source_hw.trim()
      ? payload.telemetry_source_hw.trim().slice(0, 48)
      : null;

  state.remoteTelemetryByAsset.set(row.id, {
    cpuUsage: sanitizeMetric(payload.cpu_usage, 0, 100),
    memoryUsage: sanitizeMetric(payload.memory_usage, 0, 100),
    temperatureC: sanitizeMetric(payload.temperature_c, 0, 130),
    networkRxMbps: sanitizeMetric(payload.network_rx_mbps, 0, 100_000),
    networkTxMbps: sanitizeMetric(payload.network_tx_mbps, 0, 100_000),
    diskUsedBytes,
    diskFreeBytes,
    diskTotalBytes,
    diskPercent,
    diskPartitions: partitions,
    telemetrySourceHw: rawHwSource,
    receivedAt: Date.now(),
  });

  if (payload.hardware_snapshot && typeof payload.hardware_snapshot === 'object') {
    const rawSnap = payload.hardware_snapshot as Partial<MachineHardwareSnapshot>;
    if (rawSnap.cpu && rawSnap.memory && rawSnap.disks && Array.isArray(rawSnap.all_sensors)) {
      state.remoteHardwareByAsset.set(row.id, {
        snapshot: {
          ...(rawSnap as MachineHardwareSnapshot),
          host: {
            ...(rawSnap.host ?? {
              hostname: row.name,
              os: 'Host Remoto (System Monitor)',
              platform: 'win32',
              arch: 'x64',
              uptime_sec: 0,
              collected_at: new Date().toISOString(),
            }),
            ativo_id: row.id,
            ativo_nome: row.name,
            is_remote: true,
          },
          history: [],
        },
        receivedAt: Date.now(),
      });
    }
  }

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
