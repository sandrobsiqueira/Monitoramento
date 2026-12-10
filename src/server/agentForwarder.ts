import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import type {
  AgentConfigResponse,
  AgentConnectionStatus,
  AgentServerConfigPublic,
  AgentServerConfigUpdatePayload,
  AgentTestConnectionResponse,
} from '../types/models';
import { getMachineHardwareSnapshot } from './machineHardwareService';
import { ensureLhmRunningSilent } from './lhmWatchdog';

interface StoredAgentConfig {
  enabled: boolean;
  protocol: 'http' | 'https';
  server_host: string;
  server_port: number;
  api_key: string;
  interval_sec: number;
  asset_id: number | null;
  updated_at: string | null;
}

const DEFAULT_CONFIG: StoredAgentConfig = {
  enabled: true,
  protocol: process.env.NETPULSE_SERVER_PROTOCOL === 'https' ? 'https' : 'http',
  server_host: (process.env.NETPULSE_SERVER_HOST || '127.0.0.1').trim(),
  server_port: Number(process.env.NETPULSE_SERVER_PORT || 3000) || 3000,
  api_key: (process.env.TELEMETRY_API_KEY || '').trim(),
  interval_sec: Math.max(2, Math.min(300, Number(process.env.NETPULSE_AGENT_INTERVAL || 5) || 5)),
  asset_id: process.env.NETPULSE_ASSET_ID ? Number(process.env.NETPULSE_ASSET_ID) || null : null,
  updated_at: null,
};

let currentConfig: StoredAgentConfig | null = null;
let forwardTimer: NodeJS.Timeout | null = null;
let pushInFlight = false;

const runtimeStatus: {
  connected: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  totalSent: number;
  matchedAssetName: string | null;
  matchedAssetId: number | null;
} = {
  connected: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null,
  consecutiveFailures: 0,
  totalSent: 0,
  matchedAssetName: null,
  matchedAssetId: null,
};

function getConfigFilePath(): string {
  const customDir = process.env.NETPULSE_DATA_DIR?.trim();
  const baseDir = customDir ? path.resolve(customDir) : path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  return path.join(baseDir, 'agent-server-config.json');
}

function loadConfig(): StoredAgentConfig {
  if (currentConfig) return currentConfig;
  const filePath = getConfigFilePath();
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredAgentConfig>;
      currentConfig = {
        enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : DEFAULT_CONFIG.enabled,
        protocol: parsed.protocol === 'https' ? 'https' : 'http',
        server_host: typeof parsed.server_host === 'string' && parsed.server_host.trim()
          ? parsed.server_host.trim()
          : DEFAULT_CONFIG.server_host,
        server_port:
          Number.isInteger(parsed.server_port) && (parsed.server_port ?? 0) > 0 && (parsed.server_port ?? 0) <= 65535
            ? Number(parsed.server_port)
            : DEFAULT_CONFIG.server_port,
        api_key: typeof parsed.api_key === 'string' ? parsed.api_key : DEFAULT_CONFIG.api_key,
        interval_sec:
          Number.isInteger(parsed.interval_sec) && (parsed.interval_sec ?? 0) >= 2 && (parsed.interval_sec ?? 0) <= 300
            ? Number(parsed.interval_sec)
            : DEFAULT_CONFIG.interval_sec,
        asset_id:
          Number.isInteger(parsed.asset_id) && (parsed.asset_id ?? 0) > 0
            ? Number(parsed.asset_id)
            : null,
        updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : null,
      };
      return currentConfig;
    } catch {
      // fallback to defaults if corrupt
    }
  }
  currentConfig = { ...DEFAULT_CONFIG };
  return currentConfig;
}

function persistConfig(cfg: StoredAgentConfig): void {
  const filePath = getConfigFilePath();
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), 'utf8');
  currentConfig = cfg;
}

export function detectPrimaryLanIdentity(): { ip: string | null; mac: string | null } {
  const nics = os.networkInterfaces();
  let fallbackIp: string | null = null;
  let fallbackMac: string | null = null;

  for (const [name, addrs] of Object.entries(nics)) {
    if (!addrs) continue;
    const lowName = name.toLowerCase();
    const isVirtual =
      lowName.includes('virtual') ||
      lowName.includes('vethernet') ||
      lowName.includes('vmware') ||
      lowName.includes('vbox') ||
      lowName.includes('loopback');

    for (const a of addrs) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      const mac = a.mac && a.mac !== '00:00:00:00:00:00' ? a.mac.toUpperCase() : null;
      if (!isVirtual) {
        return { ip: a.address, mac };
      }
      if (!fallbackIp) {
        fallbackIp = a.address;
        fallbackMac = mac;
      }
    }
  }
  return { ip: fallbackIp || '127.0.0.1', mac: fallbackMac };
}

function buildServerBaseUrl(cfg: Pick<StoredAgentConfig, 'protocol' | 'server_host' | 'server_port'>): string {
  return `${cfg.protocol}://${cfg.server_host}:${cfg.server_port}`;
}

function toPublicConfig(cfg: StoredAgentConfig): AgentServerConfigPublic {
  return {
    enabled: cfg.enabled,
    protocol: cfg.protocol,
    server_host: cfg.server_host,
    server_port: cfg.server_port,
    has_api_key: cfg.api_key.length > 0,
    interval_sec: cfg.interval_sec,
    asset_id: cfg.asset_id,
    updated_at: cfg.updated_at,
  };
}

function httpRequestJson(
  method: 'GET' | 'POST',
  urlStr: string,
  bodyObj?: unknown,
  extraHeaders?: Record<string, string>,
  timeoutMs = 5000,
): Promise<{ status: number; json: Record<string, unknown> | null; error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { status: number; json: Record<string, unknown> | null; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    try {
      const parsedUrl = new URL(urlStr);
      const isHttps = parsedUrl.protocol === 'https:';
      const payloadStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...(extraHeaders ?? {}),
      };
      if (payloadStr !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(Buffer.byteLength(payloadStr, 'utf8'));
      }

      const transport = isHttps ? https : http;
      const req = transport.request(
        {
          hostname: parsedUrl.hostname,
          port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
          path: parsedUrl.pathname + parsedUrl.search,
          method,
          headers,
          timeout: timeoutMs,
          rejectUnauthorized: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed: Record<string, unknown> | null = null;
            try {
              parsed = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              parsed = null;
            }
            finish({ status: res.statusCode ?? 0, json: parsed });
          });
          res.on('error', (err) => finish({ status: 0, json: null, error: err.message }));
        },
      );

      req.on('timeout', () => {
        req.destroy();
        finish({ status: 0, json: null, error: `Tempo limite esgotado (${timeoutMs} ms) ao conectar ao servidor.` });
      });
      req.on('error', (err) => {
        finish({ status: 0, json: null, error: err.message });
      });

      if (payloadStr !== null) {
        req.write(payloadStr);
      }
      req.end();
    } catch (err: unknown) {
      finish({
        status: 0,
        json: null,
        error: err instanceof Error ? err.message : 'URL de servidor inválida.',
      });
    }
  });
}

async function buildTelemetryPayload(cfg: StoredAgentConfig): Promise<Record<string, unknown>> {
  const snap = await getMachineHardwareSnapshot(null);
  if (!snap.lhm_active) {
    // Dispara watchdog silencioso sem bloquear o envio atual
    void ensureLhmRunningSilent(false).catch(() => {});
  }
  const netId = detectPrimaryLanIdentity();

  const payload: Record<string, unknown> = {
    hostname: snap.host.hostname || os.hostname(),
    ip_address: netId.ip || '127.0.0.1',
    mac_address: netId.mac,
    cpu_usage: snap.cpu.total_load_pct,
    memory_usage: snap.memory.ram_percent,
    temperature_c: snap.cpu.temp_c,
    network_rx_mbps: snap.network.total_rx_mbps,
    network_tx_mbps: snap.network.total_tx_mbps,
    disk_used_bytes: snap.disks.used_bytes,
    disk_free_bytes: snap.disks.free_bytes,
    disk_total_bytes: snap.disks.total_bytes,
    disk_percent: snap.disks.percent,
    disk_partitions: snap.disks.partitions,
    telemetry_source_hw: snap.lhm_active ? 'LibreHardwareMonitor' : 'psutil',
    uptime_sec: snap.host.uptime_sec,
    hardware_snapshot: {
      host: snap.host,
      sensor_source: snap.sensor_source,
      sensor_source_detail: snap.sensor_source_detail,
      lhm_active: snap.lhm_active,
      lhm_port: snap.lhm_port,
      cpu: snap.cpu,
      memory: snap.memory,
      gpus: snap.gpus,
      disks: snap.disks,
      motherboard: snap.motherboard,
      network: snap.network,
      battery: snap.battery,
      all_sensors: snap.all_sensors,
    },
  };

  if (cfg.asset_id && cfg.asset_id > 0) {
    payload.asset_id = cfg.asset_id;
  }

  return payload;
}

export async function pushAgentTelemetryOnce(overrideCfg?: StoredAgentConfig): Promise<{
  ok: boolean;
  status: number;
  matchedAssetName: string | null;
  matchedAssetId: number | null;
  error: string | null;
}> {
  const cfg = overrideCfg ?? loadConfig();
  const nowIso = new Date().toISOString();
  if (!overrideCfg) {
    runtimeStatus.lastAttemptAt = nowIso;
  }

  const payload = await buildTelemetryPayload(cfg);
  const headers: Record<string, string> = {};
  if (cfg.api_key) {
    headers['x-telemetry-key'] = cfg.api_key;
  }

  const url = `${buildServerBaseUrl(cfg)}/api/telemetry/ingest`;
  const resp = await httpRequestJson('POST', url, payload, headers, 5000);

  if (resp.status >= 200 && resp.status < 300) {
    const assetObj = (resp.json?.asset as Record<string, unknown> | undefined) ?? undefined;
    const matchedName = typeof assetObj?.name === 'string' ? assetObj.name : null;
    const matchedId = typeof assetObj?.id === 'number' ? assetObj.id : null;

    if (!overrideCfg) {
      runtimeStatus.connected = true;
      runtimeStatus.lastSuccessAt = nowIso;
      runtimeStatus.lastError = null;
      runtimeStatus.consecutiveFailures = 0;
      runtimeStatus.totalSent += 1;
      runtimeStatus.matchedAssetName = matchedName;
      runtimeStatus.matchedAssetId = matchedId;
    }

    return {
      ok: true,
      status: resp.status,
      matchedAssetName: matchedName,
      matchedAssetId: matchedId,
      error: null,
    };
  }

  const errMsg =
    (typeof resp.json?.error === 'string' && resp.json.error) ||
    resp.error ||
    `Servidor respondeu com HTTP ${resp.status}.`;

  if (!overrideCfg) {
    runtimeStatus.connected = false;
    runtimeStatus.lastError = errMsg;
    runtimeStatus.consecutiveFailures += 1;
  }

  return {
    ok: false,
    status: resp.status,
    matchedAssetName: null,
    matchedAssetId: null,
    error: errMsg,
  };
}

function scheduleNextForwardTick(): void {
  if (forwardTimer) {
    clearTimeout(forwardTimer);
    forwardTimer = null;
  }
  const cfg = loadConfig();
  if (!cfg.enabled) return;

  // Backoff suave se servidor estiver inacessível (até 30s), sem travar o System Monitor local
  const baseMs = Math.max(2000, cfg.interval_sec * 1000);
  const backoffMultiplier =
    runtimeStatus.consecutiveFailures >= 5 ? 3 : runtimeStatus.consecutiveFailures >= 2 ? 2 : 1;
  const delayMs = Math.min(30_000, baseMs * backoffMultiplier);

  forwardTimer = setTimeout(async () => {
    if (!pushInFlight) {
      pushInFlight = true;
      try {
        await pushAgentTelemetryOnce();
      } catch {
        // retry silencioso
      } finally {
        pushInFlight = false;
      }
    }
    scheduleNextForwardTick();
  }, delayMs);
  forwardTimer.unref?.();
}

export function startAgentTelemetryForwarder(): void {
  const cfg = loadConfig();
  if (!cfg.enabled) return;
  void pushAgentTelemetryOnce().catch(() => {});
  scheduleNextForwardTick();
}

export function stopAgentTelemetryForwarder(): void {
  if (forwardTimer) {
    clearTimeout(forwardTimer);
    forwardTimer = null;
  }
}

export function getAgentConfigAndStatus(): AgentConfigResponse {
  const cfg = loadConfig();
  const netId = detectPrimaryLanIdentity();

  const state: AgentConnectionStatus['state'] = !cfg.enabled
    ? 'paused'
    : runtimeStatus.connected
      ? 'connected'
      : runtimeStatus.lastAttemptAt === null
        ? 'connecting'
        : 'disconnected';

  return {
    config: toPublicConfig(cfg),
    status: {
      connected: cfg.enabled && runtimeStatus.connected,
      state,
      server_url: buildServerBaseUrl(cfg),
      last_attempt_at: runtimeStatus.lastAttemptAt,
      last_success_at: runtimeStatus.lastSuccessAt,
      last_error: runtimeStatus.lastError,
      consecutive_failures: runtimeStatus.consecutiveFailures,
      total_sent: runtimeStatus.totalSent,
      matched_asset_name: runtimeStatus.matchedAssetName,
      matched_asset_id: runtimeStatus.matchedAssetId,
      local_hostname: os.hostname(),
      local_ip: netId.ip,
      local_mac: netId.mac,
    },
  };
}

export function saveAgentConfig(
  payload: AgentServerConfigUpdatePayload,
): { response?: AgentConfigResponse; error?: string } {
  const host = String(payload.server_host ?? '').trim();
  if (!host || /\s/.test(host) || host.includes('://')) {
    return {
      error: 'Informe apenas o endereço IP ou hostname do servidor (ex: 192.168.1.10 ou servidor.lan).',
    };
  }
  const port = Number(payload.server_port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: 'Informe uma porta válida entre 1 e 65535 (padrão: 3000).' };
  }
  const interval = Number(payload.interval_sec);
  if (!Number.isInteger(interval) || interval < 2 || interval > 300) {
    return { error: 'O intervalo de envio deve estar entre 2 e 300 segundos.' };
  }
  const protocol: 'http' | 'https' = payload.protocol === 'https' ? 'https' : 'http';
  const prev = loadConfig();

  let nextApiKey = prev.api_key;
  if (payload.clear_api_key) {
    nextApiKey = '';
  } else if (typeof payload.api_key === 'string' && payload.api_key.trim().length > 0) {
    nextApiKey = payload.api_key.trim();
  }

  const assetId =
    payload.asset_id !== undefined && payload.asset_id !== null && Number(payload.asset_id) > 0
      ? Number(payload.asset_id)
      : null;

  const updated: StoredAgentConfig = {
    enabled: Boolean(payload.enabled),
    protocol,
    server_host: host,
    server_port: port,
    api_key: nextApiKey,
    interval_sec: interval,
    asset_id: assetId,
    updated_at: new Date().toISOString(),
  };

  persistConfig(updated);
  runtimeStatus.consecutiveFailures = 0;

  stopAgentTelemetryForwarder();
  if (updated.enabled) {
    startAgentTelemetryForwarder();
  } else {
    runtimeStatus.connected = false;
  }

  return { response: getAgentConfigAndStatus() };
}

export async function testAgentServerConnection(
  override?: Partial<AgentServerConfigUpdatePayload>,
): Promise<AgentTestConnectionResponse> {
  const prev = loadConfig();
  const testCfg: StoredAgentConfig = {
    enabled: true,
    protocol: override?.protocol === 'https' ? 'https' : override?.protocol === 'http' ? 'http' : prev.protocol,
    server_host:
      typeof override?.server_host === 'string' && override.server_host.trim()
        ? override.server_host.trim()
        : prev.server_host,
    server_port:
      override?.server_port !== undefined && Number.isInteger(Number(override.server_port))
        ? Number(override.server_port)
        : prev.server_port,
    api_key: override?.clear_api_key
      ? ''
      : typeof override?.api_key === 'string' && override.api_key.trim()
        ? override.api_key.trim()
        : prev.api_key,
    interval_sec: prev.interval_sec,
    asset_id:
      override?.asset_id !== undefined
        ? override.asset_id && Number(override.asset_id) > 0
          ? Number(override.asset_id)
          : null
        : prev.asset_id,
    updated_at: prev.updated_at,
  };

  const startedAt = Date.now();
  const baseUrl = buildServerBaseUrl(testCfg);
  const pingRes = await httpRequestJson('GET', `${baseUrl}/api/auth/status`, undefined, undefined, 4500);
  const latencyMs = Math.max(1, Date.now() - startedAt);

  if (pingRes.status < 200 || pingRes.status >= 500) {
    return {
      ok: false,
      server_reachable: false,
      telemetry_accepted: false,
      latency_ms: latencyMs,
      matched_asset_name: null,
      matched_asset_id: null,
      message: 'Não foi possível conectar ao Servidor NetPulse.',
      error: pingRes.error || `Servidor indisponível em ${baseUrl} (HTTP ${pingRes.status}).`,
    };
  }

  const ingest = await pushAgentTelemetryOnce(testCfg);
  if (ingest.ok) {
    return {
      ok: true,
      server_reachable: true,
      telemetry_accepted: true,
      latency_ms: latencyMs,
      matched_asset_name: ingest.matchedAssetName,
      matched_asset_id: ingest.matchedAssetId,
      message: ingest.matchedAssetName
        ? `Conexão validada e telemetria aceita pelo ativo "${ingest.matchedAssetName}" (${latencyMs} ms).`
        : `Conexão validada e telemetria aceita pelo servidor (${latencyMs} ms).`,
    };
  }

  return {
    ok: false,
    server_reachable: true,
    telemetry_accepted: false,
    latency_ms: latencyMs,
    matched_asset_name: null,
    matched_asset_id: null,
    message: 'Servidor acessível, mas a telemetria não foi aceita.',
    error: ingest.error ?? 'Verifique se o IP/MAC desta máquina está cadastrado no NetPulse ou se a chave de telemetria confere.',
  };
}
