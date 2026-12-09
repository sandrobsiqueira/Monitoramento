import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  AgentSyncStatus,
  LocalAgentStatusResponse,
  TunnelProvider,
} from '../../types/models';
import { recordAuditLog, type AuditContext } from '../auditService';
import {
  decryptSecret,
  encryptSecret,
  normalizeActivationCode,
  redactSecretsInText,
} from '../cryptoSecrets';
import { DATA_DIR, db } from '../db';
import { getCachedHostHardwareSnapshot } from '../hardwareMonitor';
import {
  claimPendingSyncBatch,
  enqueueSyncEvent,
  getOutboxStats,
  listRecentSyncHistory,
  markOutboxEventsAcked,
  markOutboxEventsRetry,
  recordSyncHistory,
  resetStuckSendingEvents,
} from './syncOutbox';

export const AGENT_VERSION = '2.0.1';
const WORKER_TICK_MS = 5_000;
const SNAPSHOT_REFRESH_MS = 60_000;
const REQUEST_TIMEOUT_MS = 12_000;

interface RawLocalCloudConfigRow {
  id: number;
  enabled: number;
  cloud_url: string;
  installation_uid: string | null;
  installation_name: string;
  client_name: string;
  agent_id: string | null;
  agent_token_enc: string;
  sync_interval_sec: number;
  heartbeat_interval_sec: number;
  sync_status: AgentSyncStatus;
  last_sync_at: string | null;
  last_error: string;
  activated_at: string | null;
  tunnel_provider: TunnelProvider;
  tunnel_config_json: string;
  updated_at: string;
}

export type SyncSnapshotProvider = () => Array<Record<string, unknown>>;

let snapshotProvider: SyncSnapshotProvider | null = null;
let workerTimer: NodeJS.Timeout | null = null;
let syncInFlight = false;
let lastSyncAttemptMs = 0;
let lastSnapshotEnqueueMs = 0;

export function registerSyncSnapshotProvider(provider: SyncSnapshotProvider): void {
  snapshotProvider = provider;
}

function isPrivateLanHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local') || h.endsWith('.lan')) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function validateCloudServerUrl(
  rawUrl: string,
  options: { allowPrivateLanHttp?: boolean } = {},
): { normalized?: string; error?: string; isLocalLan?: boolean } {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { error: 'Informe a URL do servidor NetPulse (ex.: https://cloud.suaempresa.com.br ou http://192.168.1.10:3000).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: 'URL do servidor NetPulse inválida.' };
  }

  const isLoopback =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '::1';
  const isPrivateLan = isPrivateLanHostname(parsed.hostname);

  const allowInsecureLocal =
    process.env.NETPULSE_ALLOW_INSECURE_LOCAL_CLOUD === 'true' ||
    process.env.NODE_ENV !== 'production';

  const allowPrivateLanHttp =
    options.allowPrivateLanHttp === true ||
    process.env.NETPULSE_ALLOW_LAN_HTTP === 'true' ||
    (process.env.NETPULSE_MODE ?? '').trim().toLowerCase() === 'agent';

  if (parsed.protocol === 'https:') {
    return {
      normalized: parsed.origin + parsed.pathname.replace(/\/+$/, ''),
      isLocalLan: isPrivateLan,
    };
  }

  if (parsed.protocol === 'http:' && isLoopback && (allowInsecureLocal || allowPrivateLanHttp)) {
    return {
      normalized: parsed.origin + parsed.pathname.replace(/\/+$/, ''),
      isLocalLan: true,
    };
  }

  if (parsed.protocol === 'http:' && isPrivateLan && allowPrivateLanHttp) {
    return {
      normalized: parsed.origin + parsed.pathname.replace(/\/+$/, ''),
      isLocalLan: true,
    };
  }

  return {
    error:
      'HTTPS obrigatório para servidores na internet (ex.: https://cloud.suaempresa.com.br). HTTP só é permitido para servidores locais na LAN privada (192.168.x.x / 10.x.x.x / localhost).',
  };
}

function getRawLocalCloudConfig(): RawLocalCloudConfigRow | undefined {
  return db
    .prepare('SELECT * FROM local_cloud_config WHERE id = 1')
    .get() as RawLocalCloudConfigRow | undefined;
}

function updateSyncStatus(status: AgentSyncStatus, lastError?: string, updateLastSyncAt = false): void {
  const nowIso = new Date().toISOString();
  const safeErr = lastError !== undefined ? redactSecretsInText(lastError).slice(0, 300) : undefined;

  if (updateLastSyncAt) {
    db.prepare(
      `UPDATE local_cloud_config
       SET sync_status = ?, last_error = COALESCE(?, last_error), last_sync_at = ?, updated_at = ?
       WHERE id = 1`,
    ).run(status, safeErr ?? '', nowIso, nowIso);
  } else if (safeErr !== undefined) {
    db.prepare(
      `UPDATE local_cloud_config
       SET sync_status = ?, last_error = ?, updated_at = ?
       WHERE id = 1`,
    ).run(status, safeErr, nowIso);
  } else {
    db.prepare(
      `UPDATE local_cloud_config
       SET sync_status = ?, updated_at = ?
       WHERE id = 1`,
    ).run(status, nowIso);
  }
}

export function isLocalAgentEnabledAndConfigured(): boolean {
  const cfg = getRawLocalCloudConfig();
  return Boolean(cfg && cfg.enabled && cfg.cloud_url && cfg.agent_token_enc);
}

export function getLocalAgentStatus(): LocalAgentStatusResponse {
  const cfg = getRawLocalCloudConfig();
  const stats = getOutboxStats();
  const history = listRecentSyncHistory(12);

  if (!cfg) {
    return {
      enabled: false,
      configured: false,
      sync_status: 'desativado',
      cloud_url: '',
      installation_uid: null,
      installation_name: os.hostname(),
      client_name: '',
      agent_id: null,
      agent_version: AGENT_VERSION,
      sync_interval_sec: 20,
      heartbeat_interval_sec: 30,
      activated_at: null,
      last_sync_at: null,
      last_error: '',
      queue_pending_count: stats.pending,
      queue_dead_letter_count: stats.deadLetter,
      tunnel_provider: 'none',
      recent_history: history,
    };
  }

  const configured = Boolean(cfg.cloud_url && cfg.agent_token_enc && cfg.installation_uid);
  let effectiveStatus: AgentSyncStatus = cfg.sync_status;
  if (!cfg.enabled || !configured) {
    effectiveStatus = 'desativado';
  } else if (
    effectiveStatus === 'sincronizado' &&
    stats.pending > 0
  ) {
    effectiveStatus = 'dados_pendentes';
  }

  return {
    enabled: Boolean(cfg.enabled),
    configured,
    sync_status: effectiveStatus,
    cloud_url: cfg.cloud_url,
    installation_uid: cfg.installation_uid,
    installation_name: cfg.installation_name || os.hostname(),
    client_name: cfg.client_name || '',
    agent_id: cfg.agent_id,
    agent_version: AGENT_VERSION,
    sync_interval_sec: cfg.sync_interval_sec || 20,
    heartbeat_interval_sec: cfg.heartbeat_interval_sec || 30,
    activated_at: cfg.activated_at,
    last_sync_at: cfg.last_sync_at,
    last_error: cfg.last_error || '',
    queue_pending_count: stats.pending,
    queue_dead_letter_count: stats.deadLetter,
    tunnel_provider: cfg.tunnel_provider || 'none',
    recent_history: history,
  };
}

export function enqueueLocalHeartbeat(): void {
  if (!isLocalAgentEnabledAndConfigured()) return;
  const hwSnapshot = getCachedHostHardwareSnapshot();
  enqueueSyncEvent('heartbeat', {
    agent_version: AGENT_VERSION,
    hostname: os.hostname(),
    os_info: `${os.type()} ${os.release()} (${os.arch()})`,
    uptime_sec: Math.floor(os.uptime()),
    host_hardware: hwSnapshot ?? null,
  });
}

export function enqueueFullAssetsSnapshot(): void {
  if (!isLocalAgentEnabledAndConfigured() || !snapshotProvider) return;
  const assets = snapshotProvider();
  enqueueSyncEvent('assets_snapshot', {
    full_snapshot: true,
    assets,
  });
  lastSnapshotEnqueueMs = Date.now();
}

export function enqueueTelemetrySample(sample: Record<string, unknown>): void {
  if (!isLocalAgentEnabledAndConfigured()) return;
  enqueueSyncEvent('telemetry_batch', {
    samples: [sample],
  });
}

export function enqueueIncidentEvent(incident: Record<string, unknown>, eventUid?: string): void {
  if (!isLocalAgentEnabledAndConfigured()) return;
  enqueueSyncEvent('incident_event', incident, new Date().toISOString(), eventUid);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function activateLocalAgent(
  params: {
    cloud_url: string;
    activation_code: string;
    installation_name?: string;
    allow_lan_http?: boolean;
  },
  auditContext?: AuditContext,
): Promise<{ status?: LocalAgentStatusResponse; error?: string; httpStatus?: number }> {
  const urlCheck = validateCloudServerUrl(params.cloud_url ?? '', {
    allowPrivateLanHttp: Boolean(params.allow_lan_http),
  });
  if (urlCheck.error || !urlCheck.normalized) {
    return { error: urlCheck.error ?? 'URL inválida.', httpStatus: 400 };
  }

  const normalizedCode = normalizeActivationCode(params.activation_code ?? '');
  if (!normalizedCode || normalizedCode.length < 8) {
    return { error: 'Informe um código de ativação válido (ex.: NP-XXXX-XXXX-XXXX).', httpStatus: 400 };
  }

  const installationName = (params.installation_name ?? '').trim() || os.hostname();
  const endpoint = `${urlCheck.normalized}/api/cloud/v1/activate`;

  let response: globalThis.Response;
  try {
    response = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        activation_code: normalizedCode,
        installation_name: installationName,
        hostname: os.hostname(),
        os_info: `${os.type()} ${os.release()} (${os.arch()})`,
        agent_version: AGENT_VERSION,
      }),
    });
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : 'Erro de rede';
    return {
      error: `Não foi possível conectar ao servidor NetPulse Cloud (${urlCheck.normalized}): ${redactSecretsInText(detail)}`,
      httpStatus: 502,
    };
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    // ignore non-JSON body
  }

  if (!response.ok) {
    return {
      error:
        typeof body.error === 'string' && body.error
          ? body.error
          : `Falha ao ativar agente no servidor Cloud (HTTP ${response.status}).`,
      httpStatus: response.status >= 400 && response.status < 500 ? response.status : 502,
    };
  }

  const agentToken = String(body.agent_token ?? '').trim();
  const installationUid = String(body.installation_uid ?? '').trim();
  const agentId = String(body.agent_id ?? '').trim();
  if (!agentToken || !installationUid || !agentId) {
    return {
      error: 'Resposta de ativação incompleta recebida do servidor NetPulse Cloud.',
      httpStatus: 502,
    };
  }

  const nowIso = new Date().toISOString();
  const encryptedToken = encryptSecret(agentToken);
  const syncInterval = Math.max(5, Math.min(300, Number(body.sync_interval_sec ?? 20)));
  const hbInterval = Math.max(10, Math.min(300, Number(body.heartbeat_interval_sec ?? 30)));
  const clientName = String(body.client_name ?? '').trim();
  const finalInstName = String(body.installation_name ?? installationName).trim();

  db.prepare(
    `INSERT INTO local_cloud_config (
       id, enabled, cloud_url, installation_uid, installation_name, client_name,
       agent_id, agent_token_enc, sync_interval_sec, heartbeat_interval_sec,
       sync_status, last_error, activated_at, updated_at
     ) VALUES (1, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'dados_pendentes', '', ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       enabled = 1,
       cloud_url = excluded.cloud_url,
       installation_uid = excluded.installation_uid,
       installation_name = excluded.installation_name,
       client_name = excluded.client_name,
       agent_id = excluded.agent_id,
       agent_token_enc = excluded.agent_token_enc,
       sync_interval_sec = excluded.sync_interval_sec,
       heartbeat_interval_sec = excluded.heartbeat_interval_sec,
       sync_status = 'dados_pendentes',
       last_error = '',
       activated_at = excluded.activated_at,
       updated_at = excluded.updated_at`,
  ).run(
    urlCheck.normalized,
    installationUid,
    finalInstName,
    clientName,
    agentId,
    encryptedToken,
    syncInterval,
    hbInterval,
    nowIso,
    nowIso,
  );

  recordAuditLog({
    context: auditContext,
    entidade: 'AgenteCloud',
    entidade_id: 1,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: {
      cloud_url: urlCheck.normalized,
      installation_uid: installationUid,
      installation_name: finalInstName,
      client_name: clientName,
      agent_id: agentId,
    },
  });

  enqueueLocalHeartbeat();
  enqueueFullAssetsSnapshot();
  await flushSyncQueueNow({ force: true });

  return { status: getLocalAgentStatus(), httpStatus: 200 };
}

export function updateLocalAgentSettings(
  params: { enabled?: boolean; sync_interval_sec?: number },
  auditContext?: AuditContext,
): { status?: LocalAgentStatusResponse; error?: string } {
  const existing = getRawLocalCloudConfig();
  if (!existing || !existing.agent_token_enc) {
    return { error: 'Ative o agente com um código de ativação antes de alterar a sincronização.' };
  }

  const nextEnabled = params.enabled !== undefined ? (params.enabled ? 1 : 0) : existing.enabled;
  const nextInterval =
    params.sync_interval_sec !== undefined
      ? Math.max(5, Math.min(300, Math.round(Number(params.sync_interval_sec))))
      : existing.sync_interval_sec;
  const nextStatus: AgentSyncStatus =
    nextEnabled === 0
      ? 'desativado'
      : existing.sync_status === 'desativado'
        ? 'dados_pendentes'
        : existing.sync_status;

  db.prepare(
    `UPDATE local_cloud_config
     SET enabled = ?, sync_interval_sec = ?, sync_status = ?, updated_at = ?
     WHERE id = 1`,
  ).run(nextEnabled, nextInterval, nextStatus, new Date().toISOString());

  recordAuditLog({
    context: auditContext,
    entidade: 'AgenteCloud',
    entidade_id: 1,
    acao: 'UPDATE',
    dados_anteriores: { enabled: Boolean(existing.enabled), sync_interval_sec: existing.sync_interval_sec },
    dados_novos: { enabled: Boolean(nextEnabled), sync_interval_sec: nextInterval },
  });

  return { status: getLocalAgentStatus() };
}

export function disconnectLocalAgent(auditContext?: AuditContext): LocalAgentStatusResponse {
  const existing = getRawLocalCloudConfig();
  const nowIso = new Date().toISOString();
  if (existing) {
    db.prepare(
      `UPDATE local_cloud_config
       SET enabled = 0,
           agent_token_enc = '',
           installation_uid = NULL,
           agent_id = NULL,
           client_name = '',
           sync_status = 'desativado',
           last_error = '',
           updated_at = ?
       WHERE id = 1`,
    ).run(nowIso);

    recordAuditLog({
      context: auditContext,
      entidade: 'AgenteCloud',
      entidade_id: 1,
      acao: 'DELETE',
      dados_anteriores: {
        cloud_url: existing.cloud_url,
        installation_uid: existing.installation_uid,
        agent_id: existing.agent_id,
      },
      dados_novos: { status: 'desativado' },
    });
  }

  return getLocalAgentStatus();
}

export async function flushSyncQueueNow(options: { force?: boolean } = {}): Promise<LocalAgentStatusResponse> {
  if (syncInFlight) {
    return getLocalAgentStatus();
  }

  const cfg = getRawLocalCloudConfig();
  if (!cfg || !cfg.enabled || !cfg.cloud_url || !cfg.agent_token_enc) {
    return getLocalAgentStatus();
  }

  // Não reenvia automaticamente em loop se credencial foi revogada (exceto ação manual force=true)
  if (cfg.sync_status === 'falha_autenticacao' && !options.force) {
    return getLocalAgentStatus();
  }

  const token = decryptSecret(cfg.agent_token_enc);
  if (!token) {
    updateSyncStatus('falha_autenticacao', 'Credencial local do agente ausente ou corrompida.');
    return getLocalAgentStatus();
  }

  syncInFlight = true;
  lastSyncAttemptMs = Date.now();
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  try {
    if (options.force) {
      enqueueLocalHeartbeat();
      enqueueFullAssetsSnapshot();
    }

    const batch = claimPendingSyncBatch(60, Boolean(options.force));
    if (batch.length === 0) {
      // Nenhum item pendente — garante status atualizado
      if (cfg.sync_status === 'dados_pendentes') {
        updateSyncStatus('sincronizado', '', false);
      }
      return getLocalAgentStatus();
    }

    updateSyncStatus('sincronizando');

    const eventsPayload = batch.map((row) => {
      let parsedPayload: Record<string, unknown> = {};
      try {
        parsedPayload = JSON.parse(row.payload_json) as Record<string, unknown>;
      } catch {
        parsedPayload = {};
      }
      return {
        event_uid: row.event_uid,
        event_type: row.event_type,
        occurred_at_utc: row.occurred_at_utc,
        payload: parsedPayload,
      };
    });

    const endpoint = `${cfg.cloud_url.replace(/\/+$/, '')}/api/cloud/v1/sync/batch`;
    let response: globalThis.Response;
    try {
      response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ events: eventsPayload }),
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Sem conectividade com o servidor Cloud.';
      markOutboxEventsRetry(
        batch.map((b) => b.event_uid),
        errMsg,
      );
      updateSyncStatus('sem_conexao', `Sem conexão com o servidor Cloud: ${errMsg}`);
      recordSyncHistory({
        startedAt,
        finishedAt: new Date().toISOString(),
        eventsSent: batch.length,
        eventsAcked: 0,
        status: 'sem_conexao',
        errorMessage: errMsg,
        durationMs: Date.now() - startedMs,
      });
      return getLocalAgentStatus();
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      // ignore non-JSON
    }

    if (response.status === 401 || response.status === 403) {
      const errMsg =
        typeof body.error === 'string' && body.error
          ? body.error
          : 'Credencial do agente rejeitada ou instalação revogada pelo servidor Cloud.';
      markOutboxEventsRetry(
        batch.map((b) => b.event_uid),
        errMsg,
      );
      updateSyncStatus('falha_autenticacao', errMsg);
      recordSyncHistory({
        startedAt,
        finishedAt: new Date().toISOString(),
        eventsSent: batch.length,
        eventsAcked: 0,
        status: 'falha_autenticacao',
        errorMessage: errMsg,
        durationMs: Date.now() - startedMs,
      });
      return getLocalAgentStatus();
    }

    if (!response.ok) {
      const errMsg =
        typeof body.error === 'string' && body.error
          ? body.error
          : `Erro HTTP ${response.status} ao sincronizar com NetPulse Cloud.`;
      markOutboxEventsRetry(
        batch.map((b) => b.event_uid),
        errMsg,
      );
      updateSyncStatus('sem_conexao', errMsg);
      recordSyncHistory({
        startedAt,
        finishedAt: new Date().toISOString(),
        eventsSent: batch.length,
        eventsAcked: 0,
        status: 'erro',
        errorMessage: errMsg,
        durationMs: Date.now() - startedMs,
      });
      return getLocalAgentStatus();
    }

    const ackUids = Array.isArray(body.ack_uids)
      ? body.ack_uids.map((u) => String(u))
      : batch.map((b) => b.event_uid);

    const ackSet = new Set(ackUids);
    markOutboxEventsAcked(ackUids);

    const unackedUids = batch
      .map((b) => b.event_uid)
      .filter((uid) => !ackSet.has(uid));
    if (unackedUids.length > 0) {
      markOutboxEventsRetry(unackedUids, 'Evento não confirmado pelo servidor.');
    }

    const remaining = getOutboxStats();
    const nextStatus: AgentSyncStatus =
      remaining.pending > 0 ? 'dados_pendentes' : 'sincronizado';
    updateSyncStatus(nextStatus, '', true);

    recordSyncHistory({
      startedAt,
      finishedAt: new Date().toISOString(),
      eventsSent: batch.length,
      eventsAcked: ackUids.length,
      status: 'ok',
      durationMs: Date.now() - startedMs,
    });

    return getLocalAgentStatus();
  } catch (unexpected: unknown) {
    const msg = unexpected instanceof Error ? unexpected.message : 'Erro interno de sincronização.';
    updateSyncStatus('sem_conexao', msg);
    return getLocalAgentStatus();
  } finally {
    syncInFlight = false;
  }
}

/**
 * Processa ativação automática opcional deixada pelo Instalador Windows
 * (%LOCALAPPDATA%\NetPulse Local\data\cloud-bootstrap.json).
 */
async function processBootstrapActivationFileIfPresent(): Promise<void> {
  const bootstrapFile = path.join(DATA_DIR, 'cloud-bootstrap.json');
  if (!fs.existsSync(bootstrapFile)) return;
  try {
    const raw = fs.readFileSync(bootstrapFile, 'utf8');
    const parsed = JSON.parse(raw) as {
      cloud_url?: string;
      activation_code?: string;
      installation_name?: string;
    };
    if (parsed.cloud_url && parsed.activation_code) {
      const res = await activateLocalAgent(
        {
          cloud_url: parsed.cloud_url,
          activation_code: parsed.activation_code,
          installation_name: parsed.installation_name,
          allow_lan_http: true,
        },
        { usuario_nome: 'instalador (bootstrap)' },
      );
      if (res.status?.configured) {
        fs.unlinkSync(bootstrapFile);
      }
    }
  } catch {
    // Nunca interrompe inicialização local por falha no bootstrap Cloud
  }
}

async function runAgentWorkerTick(): Promise<void> {
  try {
    const cfg = getRawLocalCloudConfig();
    if (!cfg || !cfg.enabled || !cfg.cloud_url || !cfg.agent_token_enc) return;
    if (cfg.sync_status === 'falha_autenticacao') return;

    const now = Date.now();
    const syncIntervalMs = Math.max(5, cfg.sync_interval_sec || 20) * 1000;

    if (now - lastSnapshotEnqueueMs >= SNAPSHOT_REFRESH_MS) {
      enqueueLocalHeartbeat();
      enqueueFullAssetsSnapshot();
    }

    if (now - lastSyncAttemptMs >= syncIntervalMs) {
      await flushSyncQueueNow({ force: false });
    }
  } catch {
    // Isolamento total: erros no agente nunca propagam para o monitoramento local
  }
}

export function startCloudAgentWorker(): void {
  if (workerTimer) return;
  resetStuckSendingEvents();
  void processBootstrapActivationFileIfPresent();
  workerTimer = setInterval(() => {
    void runAgentWorkerTick();
  }, WORKER_TICK_MS);
  workerTimer.unref?.();
}

export function stopCloudAgentWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
