import http from 'http';
import os from 'os';
import type { DiskPartitionMetric } from '../types/models';

export interface HardwareSensorReading {
  cpuTempC: number | null;
  diskTempsC: number[];
  source: 'LibreHardwareMonitor' | null;
}

export interface ConsolidatedDiskSummary {
  diskUsedBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  diskPercent: number | null;
  diskPartitions: DiskPartitionMetric[];
}

interface LhmNode {
  Text?: string;
  Value?: string | number;
  Type?: string;
  ImageURL?: string;
  SensorId?: string;
  Children?: LhmNode[];
}

function parseCelsiusValue(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 5 && raw <= 125 ? Number(raw.toFixed(1)) : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const match = /(-?\d+(?:[.,]\d+)?)/.exec(trimmed);
    if (!match) return null;
    let num = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(num)) return null;
    // Converte automaticamente Fahrenheit (°F) -> Celsius (°C) quando o LHM estiver configurado em °F
    if (/°\s*f\b|\bf\b/i.test(trimmed)) {
      num = ((num - 32) * 5) / 9;
    }
    if (num >= 5 && num <= 125) {
      return Number(num.toFixed(1));
    }
  }
  return null;
}

/**
 * Faz parsing da árvore JSON retornada pelo Web Server do LibreHardwareMonitor
 * (http://127.0.0.1:8085/data.json), priorizando:
 * - CPU: "CPU Package" > "Core (Tctl/Tdie)" / "Tctl" / "Tdie" > média dos "CPU Core"
 * - Discos: sensores de temperatura SMART/NVMe em nós de armazenamento.
 */
export function parseLibreHardwareMonitorJson(tree: unknown): HardwareSensorReading {
  if (!tree || typeof tree !== 'object') {
    return { cpuTempC: null, diskTempsC: [], source: null };
  }

  let cpuPackageTemp: number | null = null;
  let cpuTctlTemp: number | null = null;
  const cpuCoreTemps: number[] = [];
  const diskTempsC: number[] = [];

  function walk(node: LhmNode, context: { inCpu: boolean; inStorage: boolean; inTempGroup: boolean }) {
    if (!node || typeof node !== 'object') return;
    const text = String(node.Text ?? '').trim();
    const lower = text.toLowerCase();
    const img = String(node.ImageURL ?? '').toLowerCase();
    const sensorId = String(node.SensorId ?? '').toLowerCase();
    const type = String(node.Type ?? '').toLowerCase();

    const isCpuNode =
      context.inCpu ||
      img.includes('cpu.png') ||
      sensorId.includes('/cpu/') ||
      /\b(intel\s+core|amd\s+ryzen|amd\s+epyc|intel\s+xeon|processor)\b/.test(lower);

    const isStorageNode =
      context.inStorage ||
      img.includes('hdd.png') ||
      img.includes('ssd.png') ||
      img.includes('nvme.png') ||
      sensorId.includes('/nvme/') ||
      sensorId.includes('/hdd/') ||
      sensorId.includes('/sata/') ||
      sensorId.includes('/ata/') ||
      sensorId.includes('/scsi/');

    const isTempGroup =
      context.inTempGroup ||
      lower === 'temperatures' ||
      lower === 'temperaturas' ||
      type === 'temperature' ||
      sensorId.includes('/temperature/');

    const isLeafSensor =
      (!node.Children || node.Children.length === 0) &&
      node.Value !== undefined &&
      node.Value !== null &&
      (isTempGroup ||
        String(node.Value).includes('°C') ||
        String(node.Value).includes('°F') ||
        String(node.Value).includes(' C'));

    if (isLeafSensor) {
      const tempVal = parseCelsiusValue(node.Value);
      if (tempVal !== null) {
        if (isCpuNode && !isStorageNode) {
          if (/\bcpu\s+package\b|\bpackage\b/.test(lower)) {
            cpuPackageTemp = tempVal;
          } else if (/(tctl|tdie|ccd1)/.test(lower)) {
            if (cpuTctlTemp === null) cpuTctlTemp = tempVal;
          } else if (/\bcpu\s+core\b|\bcore\s*#?\d|\bcore\s+average\b/.test(lower)) {
            cpuCoreTemps.push(tempVal);
          }
        } else if (isStorageNode) {
          if (/(temperature|temperatura|composite|sensor|drive|nvme|ssd|hdd)/.test(lower) || isTempGroup) {
            diskTempsC.push(tempVal);
          }
        }
      }
    }

    if (Array.isArray(node.Children)) {
      for (const child of node.Children) {
        walk(child, {
          inCpu: isCpuNode && !isStorageNode,
          inStorage: isStorageNode,
          inTempGroup: isTempGroup,
        });
      }
    }
  }

  walk(tree as LhmNode, { inCpu: false, inStorage: false, inTempGroup: false });

  let cpuTempC: number | null = cpuPackageTemp ?? cpuTctlTemp;
  if (cpuTempC === null && cpuCoreTemps.length > 0) {
    const avg = cpuCoreTemps.reduce((acc, v) => acc + v, 0) / cpuCoreTemps.length;
    cpuTempC = Number(avg.toFixed(1));
  }

  const hasAny = cpuTempC !== null || diskTempsC.length > 0;
  return {
    cpuTempC,
    diskTempsC,
    source: hasAny ? 'LibreHardwareMonitor' : null,
  };
}

let lastWorkingLhmUrl: string | null = null;

export function getLibreHardwareMonitorCandidateUrls(): string[] {
  const configuredUrl = process.env.LHM_URL?.trim();
  const configuredPort = Number(process.env.LHM_PORT || 8085);
  const port = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 8085;

  const urls: string[] = [];
  const pushUnique = (u: string) => {
    if (u && !urls.includes(u)) urls.push(u);
  };

  if (configuredUrl) pushUnique(configuredUrl);
  if (lastWorkingLhmUrl) pushUnique(lastWorkingLhmUrl);
  pushUnique(`http://127.0.0.1:${port}/data.json`);

  // Inclui também os IPs IPv4 locais (ex.: 192.168.1.7) caso o LHM esteja configurado com listenerIp na LAN
  const nics = os.networkInterfaces();
  for (const addrs of Object.values(nics)) {
    if (!addrs) continue;
    for (const a of addrs) {
      if (a.family === 'IPv4' && !a.internal && a.address && !a.address.startsWith('169.254.')) {
        pushUnique(`http://${a.address}:${port}/data.json`);
      }
    }
  }
  return urls;
}

export function fetchLhmRawJsonFromUrl(url: string, timeoutMs = 1500): Promise<unknown | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: unknown | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    try {
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        let totalLen = 0;
        const maxBytes = 4 * 1024 * 1024;
        res.on('data', (chunk: Buffer) => {
          totalLen += chunk.length;
          if (totalLen <= maxBytes) chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            lastWorkingLhmUrl = url;
            finish(parsed);
          } catch {
            finish(null);
          }
        });
        res.on('error', () => finish(null));
      });

      req.on('timeout', () => {
        req.destroy();
        finish(null);
      });
      req.on('error', () => finish(null));
    } catch {
      finish(null);
    }
  });
}

export async function fetchLhmRawJsonAuto(timeoutMs = 1500): Promise<{ data: unknown; url: string } | null> {
  const candidates = getLibreHardwareMonitorCandidateUrls();
  for (const url of candidates) {
    const data = await fetchLhmRawJsonFromUrl(url, timeoutMs);
    if (data && typeof data === 'object') {
      return { data, url };
    }
  }
  return null;
}

/**
 * Camada 1 — Consulta HTTP JSON do LibreHardwareMonitor (testando 127.0.0.1 e IPs locais na porta 8085)
 * com timeout curto de 1.5s para nunca travar a telemetria.
 */
export async function queryLibreHardwareMonitorHttp(timeoutMs = 1500): Promise<HardwareSensorReading> {
  const res = await fetchLhmRawJsonAuto(timeoutMs);
  if (!res) return { cpuTempC: null, diskTempsC: [], source: null };
  return parseLibreHardwareMonitorJson(res.data);
}

export function consolidateDiskMetrics(
  partitions: DiskPartitionMetric[],
): ConsolidatedDiskSummary {
  const valid = partitions.filter(
    (p) =>
      Number.isFinite(p.total_bytes) &&
      p.total_bytes > 0 &&
      Number.isFinite(p.used_bytes) &&
      p.used_bytes >= 0,
  );

  if (valid.length === 0) {
    return {
      diskUsedBytes: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
      diskPercent: null,
      diskPartitions: [],
    };
  }

  let totalBytes = 0;
  let usedBytes = 0;
  let freeBytes = 0;

  for (const p of valid) {
    totalBytes += p.total_bytes;
    usedBytes += p.used_bytes;
    freeBytes += Math.max(0, p.free_bytes);
  }

  const percent =
    totalBytes > 0
      ? Number(Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)).toFixed(1))
      : null;

  return {
    diskUsedBytes: Math.round(usedBytes),
    diskFreeBytes: Math.round(freeBytes),
    diskTotalBytes: Math.round(totalBytes),
    diskPercent: percent,
    diskPartitions: valid,
  };
}
