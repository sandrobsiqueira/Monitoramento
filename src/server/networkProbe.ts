import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import { performance } from 'perf_hooks';
import type { DiskPartitionMetric } from '../types/models';
import { isValidIpOrHost } from '../utils/validation';
import {
  consolidateDiskMetrics,
  queryLibreHardwareMonitorHttp,
} from './hardwareMonitor';

export interface ProbeResult {
  reachable: boolean;
  pingMs: number | null;
  packetLossPct: number;
  error?: string;
}

export interface LocalHostTelemetry {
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
}

function extractFailureReason(output: string): string {
  const normalized = output.replace(/\r/g, '').trim();
  if (/could not find host|n[aã]o p[oô]de encontrar o host|unknown host|name or service not known/i.test(normalized)) {
    return 'Hostname não resolvido na rede (DNS).';
  }
  if (/destination host unreachable|host de destino inacess[ií]vel|destination net unreachable/i.test(normalized)) {
    return 'Host de destino inacessível na rede local.';
  }
  if (/request timed out|esgotado o tempo limite|100(?:\.0)?%\s*(?:packet\s*)?loss|100%\s*de\s*perda/i.test(normalized)) {
    return 'Tempo limite esgotado (sem resposta de ping).';
  }
  if (/general failure|falha geral|transmit failed/i.test(normalized)) {
    return 'Falha de transmissão na interface de rede.';
  }
  return 'Sem resposta ICMP na rede.';
}

export function parsePingOutput(
  output: string,
  exitCode: number,
  platform: NodeJS.Platform,
  elapsedMs: number,
): ProbeResult {
  const safeElapsed = Math.max(0.5, Number(elapsedMs.toFixed(1)));

  if (platform === 'win32') {
    // No Windows, ping.exe pode retornar código 0 mesmo em "Host de destino inacessível".
    // Apenas uma resposta ICMP Echo Reply real contém "TTL=<número>".
    const hasReplyTtl = /TTL=\d+/i.test(output);
    if (!hasReplyTtl) {
      return {
        reachable: false,
        pingMs: null,
        packetLossPct: 100,
        error: extractFailureReason(output),
      };
    }

    const timeMatch = /(?:time|tempo)\s*([<=])\s*([\d.,]+)\s*ms/i.exec(output);
    let pingMs = safeElapsed;
    if (timeMatch) {
      const comparator = timeMatch[1];
      const rawNum = Number(timeMatch[2].replace(',', '.'));
      if (Number.isFinite(rawNum)) {
        pingMs = comparator === '<' && rawNum <= 1 ? 0.5 : Number(rawNum.toFixed(1));
      }
    }

    const lossMatch = /\((\d+)%\s*(?:de\s*perda|loss)/i.exec(output);
    const packetLossPct = lossMatch ? Number(lossMatch[1]) : 0;

    return {
      reachable: true,
      pingMs,
      packetLossPct: Number.isFinite(packetLossPct) ? packetLossPct : 0,
    };
  }

  // Linux / macOS / Unix ping
  const hasReply =
    exitCode === 0 &&
    (/(?:ttl=\d+|bytes from)/i.test(output) || /time\s*[<=]\s*[\d.]+\s*ms/i.test(output));

  if (!hasReply) {
    return {
      reachable: false,
      pingMs: null,
      packetLossPct: 100,
      error: extractFailureReason(output),
    };
  }

  const timeMatch = /time\s*([<=])\s*([\d.]+)\s*ms/i.exec(output);
  let pingMs = safeElapsed;
  if (timeMatch) {
    const comparator = timeMatch[1];
    const rawNum = Number(timeMatch[2]);
    if (Number.isFinite(rawNum)) {
      pingMs = comparator === '<' && rawNum <= 1 ? 0.5 : Number(rawNum.toFixed(1));
    }
  }

  const lossMatch = /(\d+(?:\.\d+)?)%\s*packet\s*loss/i.exec(output);
  const packetLossPct = lossMatch ? Math.round(Number(lossMatch[1])) : 0;

  return {
    reachable: true,
    pingMs,
    packetLossPct: Number.isFinite(packetLossPct) ? packetLossPct : 0,
  };
}

export function probeHost(target: string, timeoutMs = 1500): Promise<ProbeResult> {
  const trimmed = target.trim();
  if (!isValidIpOrHost(trimmed)) {
    return Promise.resolve({
      reachable: false,
      pingMs: null,
      packetLossPct: 100,
      error: 'Endereço IP ou hostname inválido.',
    });
  }

  const platform = process.platform;
  const clampedTimeout = Math.max(500, Math.min(5000, Math.round(timeoutMs)));
  const args =
    platform === 'win32'
      ? ['-n', '1', '-w', String(clampedTimeout), trimmed]
      : platform === 'darwin'
        ? ['-c', '1', '-W', String(clampedTimeout), trimmed]
        : ['-c', '1', '-W', String(Math.max(1, Math.ceil(clampedTimeout / 1000))), trimmed];

  const startedAt = performance.now();

  return new Promise<ProbeResult>((resolve) => {
    execFile(
      'ping',
      args,
      {
        timeout: clampedTimeout + 1500,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (err, stdout, stderr) => {
        const elapsedMs = performance.now() - startedAt;
        const combined = `${stdout ?? ''}\n${stderr ?? ''}`;
        const exitCode =
          err && typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === 'number'
            ? Number((err as unknown as { code: number }).code)
            : err
              ? 1
              : 0;

        resolve(parsePingOutput(combined, exitCode, platform, elapsedMs));
      },
    );
  });
}

function readCpuTotals(): { idle: number; total: number } {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.idle +
      cpu.times.irq;
  }
  return { idle, total };
}

// Inicializa o baseline na carga do módulo para que a primeira coleta já retorne CPU real
let prevCpuSnapshot: { idle: number; total: number } = readCpuTotals();

export function isLocalHostTarget(target: string): boolean {
  const normalized = target.trim().toLowerCase();
  if (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === os.hostname().toLowerCase()
  ) {
    return true;
  }

  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.address.toLowerCase() === normalized) {
        return true;
      }
    }
  }
  return false;
}

export interface ParsedWindowsSensors {
  temperatureC: number | null;
  lhmCpuTempC: number | null;
  lhmDiskTempsC: number[];
  networkRxMbps: number | null;
  networkTxMbps: number | null;
  diskPartitions: DiskPartitionMetric[];
}

export function parseWindowsSensorJson(rawJson: string): ParsedWindowsSensors {
  try {
    const data = JSON.parse(rawJson.trim()) as {
      temp?: number | null;
      lhmTemp?: number | null;
      lhmDiskTemps?: number[] | number | null;
      rxBps?: number | null;
      txBps?: number | null;
      disks?:
        | Array<{
            mount?: string;
            fstype?: string;
            used_bytes?: number;
            free_bytes?: number;
            total_bytes?: number;
            percent?: number;
          }>
        | {
            mount?: string;
            fstype?: string;
            used_bytes?: number;
            free_bytes?: number;
            total_bytes?: number;
            percent?: number;
          }
        | null;
    };
    const parseTemp = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) && v >= 5 && v <= 125
        ? Number(v.toFixed(1))
        : null;

    const tempVal = parseTemp(data.temp);
    const lhmCpuTempC = parseTemp(data.lhmTemp);
    const rawLhmDisks = Array.isArray(data.lhmDiskTemps)
      ? data.lhmDiskTemps
      : typeof data.lhmDiskTemps === 'number'
        ? [data.lhmDiskTemps]
        : [];
    const lhmDiskTempsC = rawLhmDisks
      .map(parseTemp)
      .filter((v): v is number => v !== null);

    const rxMbps =
      typeof data.rxBps === 'number' && Number.isFinite(data.rxBps) && data.rxBps >= 0
        ? Number(((data.rxBps * 8) / 1_000_000).toFixed(2))
        : null;
    const txMbps =
      typeof data.txBps === 'number' && Number.isFinite(data.txBps) && data.txBps >= 0
        ? Number(((data.txBps * 8) / 1_000_000).toFixed(2))
        : null;

    const rawDiskList = Array.isArray(data.disks)
      ? data.disks
      : data.disks && typeof data.disks === 'object'
        ? [data.disks]
        : [];
    const diskPartitions: DiskPartitionMetric[] = [];
    for (const d of rawDiskList) {
      if (!d || typeof d !== 'object') continue;
      const total = Number(d.total_bytes);
      const free = Number(d.free_bytes);
      const used = Number(d.used_bytes);
      if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(used) || used < 0) continue;
      const safeFree = Number.isFinite(free) && free >= 0 ? free : Math.max(0, total - used);
      const pct = Number(Math.min(100, Math.max(0, (used / total) * 100)).toFixed(1));
      diskPartitions.push({
        mount: String(d.mount || 'Disco').trim(),
        fstype: String(d.fstype || 'NTFS').trim(),
        used_bytes: Math.round(used),
        free_bytes: Math.round(safeFree),
        total_bytes: Math.round(total),
        percent: pct,
        temp_c: null,
      });
    }

    return {
      temperatureC: lhmCpuTempC ?? tempVal,
      lhmCpuTempC,
      lhmDiskTempsC,
      networkRxMbps: rxMbps,
      networkTxMbps: txMbps,
      diskPartitions,
    };
  } catch {
    return {
      temperatureC: null,
      lhmCpuTempC: null,
      lhmDiskTempsC: [],
      networkRxMbps: null,
      networkTxMbps: null,
      diskPartitions: [],
    };
  }
}

let cachedExtraSensors: {
  temperatureC: number | null;
  networkRxMbps: number | null;
  networkTxMbps: number | null;
  diskUsedBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  diskPercent: number | null;
  diskPartitions: DiskPartitionMetric[];
  telemetrySourceHw: string | null;
  fetchedAt: number;
} = {
  temperatureC: null,
  networkRxMbps: null,
  networkTxMbps: null,
  diskUsedBytes: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
  diskPercent: null,
  diskPartitions: [],
  telemetrySourceHw: null,
  fetchedAt: 0,
};
let extraSensorsInFlight: Promise<void> | null = null;
const EXTRA_SENSOR_TTL_MS = 3000;

function readWindowsExtraSensors(): Promise<ParsedWindowsSensors> {
  const psScript = `
$lhmTemp = $null
$lhmDiskTemps = @()
try {
  $lhmSensors = Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor -ErrorAction SilentlyContinue | Where-Object { $_.SensorType -eq 'Temperature' }
  $pkg = $null; $tctl = $null; $cores = @()
  foreach ($s in $lhmSensors) {
    $v = [double]$s.Value
    if ($v -lt 5 -or $v -gt 125) { continue }
    $id = [string]$s.Identifier
    $nm = [string]$s.Name
    if ($id -match '/(nvme|hdd|sata|ata|scsi)/') {
      $lhmDiskTemps += [math]::Round($v, 1)
    } elseif ($id -match 'cpu') {
      if ($nm -match 'Package') { $pkg = [math]::Round($v, 1) }
      elseif ($nm -match 'Tctl|Tdie|CCD1') { if ($null -eq $tctl) { $tctl = [math]::Round($v, 1) } }
      elseif ($nm -match 'Core') { $cores += $v }
    }
  }
  if ($null -ne $pkg) { $lhmTemp = $pkg }
  elseif ($null -ne $tctl) { $lhmTemp = $tctl }
  elseif ($cores.Count -gt 0) { $lhmTemp = [math]::Round(($cores | Measure-Object -Average).Average, 1) }
} catch {}
$temp = $null
try {
  $zones = Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue
  $vals = @()
  foreach ($z in $zones) {
    if ($z.HighPrecisionTemperature -and $z.HighPrecisionTemperature -gt 2731) {
      $c = ($z.HighPrecisionTemperature / 10.0) - 273.15
      if ($c -ge 5 -and $c -le 115) { $vals += $c }
    } elseif ($z.Temperature -and $z.Temperature -gt 273) {
      $c = $z.Temperature - 273.15
      if ($c -ge 5 -and $c -le 115) { $vals += $c }
    }
  }
  if ($vals.Count -gt 0) { $temp = [math]::Round(($vals | Measure-Object -Maximum).Maximum, 1) }
} catch {}
$rx = 0
$tx = 0
try {
  $nics = Get-CimInstance -ClassName Win32_PerfFormattedData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue
  foreach ($n in $nics) {
    if ($n.BytesReceivedPersec) { $rx += [double]$n.BytesReceivedPersec }
    if ($n.BytesSentPersec) { $tx += [double]$n.BytesSentPersec }
  }
} catch {}
$disks = @()
try {
  $vols = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue
  foreach ($d in $vols) {
    if ($d.Size -and [double]$d.Size -gt 0) {
      $tot = [int64]$d.Size
      $free = [int64]$d.FreeSpace
      $used = [math]::Max([int64]0, [int64]($tot - $free))
      $disks += @{
        mount = [string]$d.DeviceID
        fstype = if ($d.FileSystem) { [string]$d.FileSystem } else { 'NTFS' }
        used_bytes = $used
        free_bytes = $free
        total_bytes = $tot
        percent = [math]::Round(($used / [double]$tot) * 100.0, 1)
      }
    }
  }
} catch {}
@{ temp = $temp; lhmTemp = $lhmTemp; lhmDiskTemps = $lhmDiskTemps; rxBps = $rx; txBps = $tx; disks = $disks } | ConvertTo-Json -Depth 4 -Compress
`.trim();

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 4500, windowsHide: true, maxBuffer: 128 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({
            temperatureC: null,
            lhmCpuTempC: null,
            lhmDiskTempsC: [],
            networkRxMbps: null,
            networkTxMbps: null,
            diskPartitions: [],
          });
          return;
        }
        resolve(parseWindowsSensorJson(stdout));
      },
    );
  });
}

const PSEUDO_FSTYPES = new Set([
  'tmpfs',
  'devtmpfs',
  'squashfs',
  'overlay',
  'proc',
  'sysfs',
  'devpts',
  'cgroup',
  'cgroup2',
  'autofs',
  'mqueue',
  'hugetlbfs',
  'debugfs',
  'tracefs',
  'fusectl',
  'pstore',
  'ramfs',
  'iso9660',
  'udf',
  'cdrom',
]);

function readPosixDiskPartitions(): Promise<DiskPartitionMetric[]> {
  return new Promise((resolve) => {
    execFile(
      'df',
      ['-PT', '-B1'],
      { timeout: 3000, maxBuffer: 128 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        const lines = stdout.split(/\r?\n/).slice(1);
        const partitions: DiskPartitionMetric[] = [];
        const seenMounts = new Set<string>();
        for (const line of lines) {
          const cols = line.trim().split(/\s+/);
          if (cols.length < 7) continue;
          const fstype = cols[1].toLowerCase();
          if (PSEUDO_FSTYPES.has(fstype)) continue;
          const total = Number(cols[2]);
          const used = Number(cols[3]);
          const free = Number(cols[4]);
          const mount = cols.slice(6).join(' ');
          if (!mount || seenMounts.has(mount) || !Number.isFinite(total) || total <= 0) continue;
          seenMounts.add(mount);
          const safeUsed = Number.isFinite(used) && used >= 0 ? used : Math.max(0, total - Math.max(0, free));
          const safeFree = Number.isFinite(free) && free >= 0 ? free : Math.max(0, total - safeUsed);
          partitions.push({
            mount,
            fstype: cols[1],
            used_bytes: Math.round(safeUsed),
            free_bytes: Math.round(safeFree),
            total_bytes: Math.round(total),
            percent: Number(Math.min(100, Math.max(0, (safeUsed / total) * 100)).toFixed(1)),
            temp_c: null,
          });
        }
        resolve(partitions);
      },
    );
  });
}

function attachDiskTemps(
  partitions: DiskPartitionMetric[],
  diskTemps: number[],
): DiskPartitionMetric[] {
  if (diskTemps.length === 0) return partitions;
  return partitions.map((p, idx) => ({
    ...p,
    temp_c: p.temp_c ?? (idx < diskTemps.length ? diskTemps[idx] : null),
  }));
}

function readLinuxThermalC(): number | null {
  try {
    const base = '/sys/class/thermal';
    if (!fs.existsSync(base)) return null;
    const dirs = fs.readdirSync(base).filter((d) => d.startsWith('thermal_zone'));
    let maxC: number | null = null;
    for (const dir of dirs) {
      const raw = fs.readFileSync(`${base}/${dir}/temp`, 'utf8').trim();
      const val = Number(raw);
      if (!Number.isFinite(val)) continue;
      const c = val > 1000 ? val / 1000 : val;
      if (c >= 5 && c <= 115 && (maxC === null || c > maxC)) {
        maxC = Number(c.toFixed(1));
      }
    }
    return maxC;
  } catch {
    return null;
  }
}

async function refreshExtraSensorsIfStale(): Promise<void> {
  if (Date.now() - cachedExtraSensors.fetchedAt < EXTRA_SENSOR_TTL_MS) {
    return;
  }
  if (extraSensorsInFlight) {
    await extraSensorsInFlight;
    return;
  }
  extraSensorsInFlight = (async () => {
    try {
      // Camada 1: HTTP JSON do LibreHardwareMonitor (http://127.0.0.1:8085/data.json, timeout 1.5s)
      const lhmHttp = await queryLibreHardwareMonitorHttp(1500);

      if (process.platform === 'win32') {
        const winRes = await readWindowsExtraSensors();
        const useLhmHttp = lhmHttp.source === 'LibreHardwareMonitor';
        const useLhmWmi =
          !useLhmHttp && (winRes.lhmCpuTempC !== null || winRes.lhmDiskTempsC.length > 0);

        const bestCpuTemp =
          (useLhmHttp ? lhmHttp.cpuTempC : null) ??
          winRes.lhmCpuTempC ??
          winRes.temperatureC;
        const bestDiskTemps =
          useLhmHttp && lhmHttp.diskTempsC.length > 0
            ? lhmHttp.diskTempsC
            : winRes.lhmDiskTempsC;
        const partitionsWithTemp = attachDiskTemps(winRes.diskPartitions, bestDiskTemps);
        const consolidated = consolidateDiskMetrics(partitionsWithTemp);
        const hwSource =
          useLhmHttp || useLhmWmi
            ? 'LibreHardwareMonitor'
            : bestCpuTemp !== null || consolidated.diskTotalBytes !== null
              ? 'windows_wmi'
              : null;

        cachedExtraSensors = {
          temperatureC: bestCpuTemp,
          networkRxMbps: winRes.networkRxMbps,
          networkTxMbps: winRes.networkTxMbps,
          diskUsedBytes: consolidated.diskUsedBytes,
          diskFreeBytes: consolidated.diskFreeBytes,
          diskTotalBytes: consolidated.diskTotalBytes,
          diskPercent: consolidated.diskPercent,
          diskPartitions: consolidated.diskPartitions,
          telemetrySourceHw: hwSource,
          fetchedAt: Date.now(),
        };
      } else {
        const posixPartitions = await readPosixDiskPartitions();
        const partitionsWithTemp = attachDiskTemps(posixPartitions, lhmHttp.diskTempsC);
        const consolidated = consolidateDiskMetrics(partitionsWithTemp);
        const bestCpuTemp = lhmHttp.cpuTempC ?? readLinuxThermalC();
        const hwSource =
          lhmHttp.source === 'LibreHardwareMonitor'
            ? 'LibreHardwareMonitor'
            : bestCpuTemp !== null || consolidated.diskTotalBytes !== null
              ? 'os_native'
              : null;

        cachedExtraSensors = {
          temperatureC: bestCpuTemp,
          networkRxMbps: null,
          networkTxMbps: null,
          diskUsedBytes: consolidated.diskUsedBytes,
          diskFreeBytes: consolidated.diskFreeBytes,
          diskTotalBytes: consolidated.diskTotalBytes,
          diskPercent: consolidated.diskPercent,
          diskPartitions: consolidated.diskPartitions,
          telemetrySourceHw: hwSource,
          fetchedAt: Date.now(),
        };
      }
    } finally {
      extraSensorsInFlight = null;
    }
  })();
  await extraSensorsInFlight;
}

export async function collectLocalHostTelemetry(): Promise<LocalHostTelemetry> {
  const current = readCpuTotals();
  let cpuUsage: number | null = null;

  const idleDelta = current.idle - prevCpuSnapshot.idle;
  const totalDelta = current.total - prevCpuSnapshot.total;
  if (totalDelta > 0) {
    const pct = ((totalDelta - idleDelta) / totalDelta) * 100;
    cpuUsage = Number(Math.max(0, Math.min(100, pct)).toFixed(1));
  }
  prevCpuSnapshot = current;

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const memoryUsage =
    totalMem > 0
      ? Number(Math.max(0, Math.min(100, ((totalMem - freeMem) / totalMem) * 100)).toFixed(1))
      : null;

  await refreshExtraSensorsIfStale();

  return {
    cpuUsage,
    memoryUsage,
    temperatureC: cachedExtraSensors.temperatureC,
    networkRxMbps: cachedExtraSensors.networkRxMbps,
    networkTxMbps: cachedExtraSensors.networkTxMbps,
    diskUsedBytes: cachedExtraSensors.diskUsedBytes,
    diskFreeBytes: cachedExtraSensors.diskFreeBytes,
    diskTotalBytes: cachedExtraSensors.diskTotalBytes,
    diskPercent: cachedExtraSensors.diskPercent,
    diskPartitions: cachedExtraSensors.diskPartitions,
    telemetrySourceHw: cachedExtraSensors.telemetrySourceHw,
  };
}
