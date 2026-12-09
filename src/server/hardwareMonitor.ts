import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  HardwareTelemetrySource,
  HostBatterySummary,
  HostGpuSummary,
  HostHardwareHistoryPoint,
  HostHardwareSensor,
  HostHardwareSnapshot,
  HostNetworkAdapterSummary,
  HostStorageSummary,
} from '../types/models';

interface RawProbeSensor {
  name: string;
  sensor_type: string;
  identifier: string;
  value: number | null;
  min: number | null;
  max: number | null;
}

interface RawProbeHardware {
  name: string;
  hardware_type: string;
  identifier: string;
  parent: string | null;
  sensors: RawProbeSensor[];
}

interface RawProbePayload {
  source?: string;
  lhm_version?: string;
  is_admin?: boolean;
  collected_at_utc?: string;
  hostname?: string;
  os_version?: string;
  uptime_sec?: number;
  hardware?: RawProbeHardware[];
}

interface WindowsExtraInfo {
  motherboardName: string;
  motherboardManufacturer: string;
  disks: Array<{
    mount: string;
    label: string;
    totalGb: number;
    freeGb: number;
    usedGb: number;
    usedPct: number;
  }>;
  battery: HostBatterySummary | null;
  cpuTempC?: number | null;
  fetchedAt: number;
}

const MAX_HISTORY_POINTS = 36;
const CACHE_TTL_MS = 4_000;
const EXTRA_CIM_TTL_MS = 10_000;

let cachedSnapshot: HostHardwareSnapshot | null = null;
let cachedAtMs = 0;
let inFlightCollect: Promise<HostHardwareSnapshot> | null = null;
let pollTimer: NodeJS.Timeout | null = null;
const hardwareHistory: HostHardwareHistoryPoint[] = [];

let cachedWinExtra: WindowsExtraInfo = {
  motherboardName: '',
  motherboardManufacturer: '',
  disks: [],
  battery: null,
  cpuTempC: null,
  fetchedAt: 0,
};

function sensorUnit(sensorType: string): string {
  switch (sensorType.toLowerCase()) {
    case 'temperature':
      return '°C';
    case 'load':
    case 'control':
    case 'level':
      return '%';
    case 'clock':
      return 'MHz';
    case 'voltage':
      return 'V';
    case 'power':
      return 'W';
    case 'fan':
      return 'RPM';
    case 'data':
      return 'GB';
    case 'smalldata':
      return 'MB';
    case 'throughput':
      return 'B/s';
    case 'current':
      return 'A';
    case 'frequency':
      return 'Hz';
    default:
      return '';
  }
}

function round2(n: number | null | undefined): number | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Number(n.toFixed(2));
}

function round1(n: number | null | undefined): number | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Number(n.toFixed(1));
}

export function resolveHardwareProbeExecutable(): string | null {
  const candidates = [
    process.env.NETPULSE_HW_PROBE_PATH?.trim() || '',
    path.resolve(process.cwd(), 'hardware', 'NetPulseHardwareProbe.exe'),
    path.resolve(process.cwd(), 'vendor', 'librehardwaremonitor', 'NetPulseHardwareProbe.exe'),
    path.resolve(path.dirname(process.execPath), '..', '..', 'hardware', 'NetPulseHardwareProbe.exe'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function fetchLoopbackProbeJson(): Promise<RawProbePayload | null> {
  const port = Number(process.env.NETPULSE_LHM_PORT || 8085);
  const endpoints = [
    `http://127.0.0.1:${port}/telemetry.json`,
    `http://127.0.0.1:${port}/data.json`,
  ];

  for (const url of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) continue;
      const json = (await res.json()) as Record<string, unknown>;
      if (Array.isArray(json.hardware)) {
        return json as RawProbePayload;
      }
      // Compatibilidade com Web Server nativo do LibreHardwareMonitor.exe (árvore Children)
      if (Array.isArray(json.Children)) {
        return parseOfficialLhmWebTree(json);
      }
    } catch {
      // tenta próximo endpoint
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

interface LhmWebNode {
  Text?: string;
  Value?: string;
  Min?: string;
  Max?: string;
  Type?: string;
  SensorId?: string;
  ImageURL?: string;
  Children?: LhmWebNode[];
}

function parseLhmFormattedNumber(raw?: string): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(',', '.');
  const m = /-?\d+(?:\.\d+)?/.exec(cleaned);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

export function parseOfficialLhmWebTree(root: Record<string, unknown>): RawProbePayload {
  const hardwareList: RawProbeHardware[] = [];
  const topNodes = Array.isArray(root.Children) ? (root.Children as LhmWebNode[]) : [];

  function inferHwType(node: LhmWebNode): string {
    const img = (node.ImageURL ?? '').toLowerCase();
    const text = (node.Text ?? '').toLowerCase();
    if (img.includes('cpu') || /intel|amd|ryzen|core/i.test(text)) return 'Cpu';
    if (img.includes('nvidia')) return 'GpuNvidia';
    if (img.includes('ati') || img.includes('amd')) return 'GpuAmd';
    if (img.includes('gpu') || img.includes('intel')) return 'GpuIntel';
    if (img.includes('ram') || text.includes('memory')) return 'Memory';
    if (img.includes('hdd') || img.includes('ssd') || img.includes('nvme')) return 'Storage';
    if (img.includes('nic') || img.includes('network')) return 'Network';
    if (img.includes('mainboard') || img.includes('motherboard')) return 'Motherboard';
    if (img.includes('battery')) return 'Battery';
    return 'SuperIO';
  }

  function collectSensors(node: LhmWebNode, category: string, out: RawProbeSensor[]) {
    const children = Array.isArray(node.Children) ? node.Children : [];
    if (children.length === 0 && node.Value) {
      out.push({
        name: node.Text || 'Sensor',
        sensor_type: node.Type || category || 'Load',
        identifier: node.SensorId || `${category}/${node.Text}`,
        value: parseLhmFormattedNumber(node.Value),
        min: parseLhmFormattedNumber(node.Min),
        max: parseLhmFormattedNumber(node.Max),
      });
      return;
    }
    for (const child of children) {
      const nextCat =
        /Temperatures|Load|Clocks|Powers|Voltages|Fans|Controls|Data|Levels|Throughput/i.test(
          child.Text || '',
        )
          ? (child.Text || '').replace(/s$/i, '')
          : category;
      collectSensors(child, nextCat, out);
    }
  }

  for (const hostNode of topNodes) {
    const hwNodes = Array.isArray(hostNode.Children) ? hostNode.Children : [];
    for (const hwNode of hwNodes) {
      const sensors: RawProbeSensor[] = [];
      collectSensors(hwNode, '', sensors);
      hardwareList.push({
        name: hwNode.Text || 'Hardware',
        hardware_type: inferHwType(hwNode),
        identifier: hwNode.SensorId || hwNode.Text || '',
        parent: null,
        sensors,
      });
    }
  }

  return {
    source: 'librehardwaremonitor_http',
    lhm_version: 'web-server',
    is_admin: true,
    collected_at_utc: new Date().toISOString(),
    hostname: os.hostname(),
    hardware: hardwareList,
  };
}

function runProbeOnceExecutable(exePath: string): Promise<RawProbePayload | null> {
  return new Promise((resolve) => {
    execFile(
      exePath,
      ['--once'],
      { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as RawProbePayload;
          resolve(parsed);
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function readLinuxThermalC(): number | null {
  if (process.platform !== 'linux') return null;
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
      if (c >= 5 && c <= 120 && (maxC === null || c > maxC)) {
        maxC = Number(c.toFixed(1));
      }
    }
    return maxC;
  } catch {
    return null;
  }
}

function fetchWindowsExtraCimInfo(force = false): Promise<WindowsExtraInfo> {
  if (process.platform !== 'win32') {
    return Promise.resolve({
      motherboardName: '',
      motherboardManufacturer: '',
      disks: [],
      battery: null,
      cpuTempC: readLinuxThermalC(),
      fetchedAt: Date.now(),
    });
  }
  if (!force && Date.now() - cachedWinExtra.fetchedAt < EXTRA_CIM_TTL_MS && cachedWinExtra.fetchedAt > 0) {
    return Promise.resolve(cachedWinExtra);
  }

  const psScript = `
$mb = $null
try { $mb = Get-CimInstance -ClassName Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1 } catch {}
$disks = @()
try {
  $lds = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue
  foreach ($d in $lds) {
    if ($d.Size -and $d.Size -gt 0) {
      $total = [math]::Round($d.Size / 1GB, 1)
      $free = [math]::Round($d.FreeSpace / 1GB, 1)
      $used = [math]::Round(($d.Size - $d.FreeSpace) / 1GB, 1)
      $pct = [math]::Round((($d.Size - $d.FreeSpace) / $d.Size) * 100, 1)
      $disks += @{ mount = $d.DeviceID; label = ($d.VolumeName -as [string]); totalGb = $total; freeGb = $free; usedGb = $used; usedPct = $pct }
    }
  }
} catch {}
$bat = $null
try {
  $b = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($b) {
    $bat = @{ present = $true; charge_pct = [double]$b.EstimatedChargeRemaining; status = ($b.BatteryStatus -as [string]); voltage_v = if ($b.DesignVoltage) { [math]::Round($b.DesignVoltage / 1000.0, 2) } else { $null } }
  }
} catch {}
$cpuTempC = $null
try {
  $tVals = @()
  $zones = Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue
  foreach ($z in $zones) {
    if ($z.HighPrecisionTemperature -and $z.HighPrecisionTemperature -gt 2731) {
      $c = ($z.HighPrecisionTemperature / 10.0) - 273.15
      if ($c -ge 5 -and $c -le 120) { $tVals += $c }
    } elseif ($z.Temperature -and $z.Temperature -gt 273) {
      $c = $z.Temperature - 273.15
      if ($c -ge 5 -and $c -le 120) { $tVals += $c }
    }
  }
  if ($tVals.Count -eq 0) {
    $acpi = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue
    foreach ($a in $acpi) {
      if ($a.CurrentTemperature -and $a.CurrentTemperature -gt 2731) {
        $c = ($a.CurrentTemperature / 10.0) - 273.15
        if ($c -ge 5 -and $c -le 120) { $tVals += $c }
      }
    }
  }
  if ($tVals.Count -gt 0) { $cpuTempC = [math]::Round(($tVals | Measure-Object -Maximum).Maximum, 1) }
} catch {}
@{
  mbName = if ($mb) { ($mb.Product -as [string]) } else { "" }
  mbMfg = if ($mb) { ($mb.Manufacturer -as [string]) } else { "" }
  disks = $disks
  battery = $bat
  cpuTempC = $cpuTempC
} | ConvertTo-Json -Depth 4 -Compress
`.trim();

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 5000, windowsHide: true, maxBuffer: 128 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(cachedWinExtra);
          return;
        }
        try {
          const data = JSON.parse(stdout.trim()) as {
            mbName?: string;
            mbMfg?: string;
            disks?: Array<{
              mount: string;
              label?: string;
              totalGb: number;
              freeGb: number;
              usedGb: number;
              usedPct: number;
            }>;
            battery?: {
              present?: boolean;
              charge_pct?: number | null;
              status?: string;
              voltage_v?: number | null;
            } | null;
            cpuTempC?: number | null;
          };
          const rawDisks = Array.isArray(data.disks)
            ? data.disks
            : data.disks
              ? [data.disks]
              : [];
          const parsedCpuTemp =
            typeof data.cpuTempC === 'number' &&
            Number.isFinite(data.cpuTempC) &&
            data.cpuTempC >= 5 &&
            data.cpuTempC <= 120
              ? round1(data.cpuTempC)
              : null;
          cachedWinExtra = {
            motherboardName: (data.mbName ?? '').trim(),
            motherboardManufacturer: (data.mbMfg ?? '').trim(),
            disks: rawDisks.map((d) => ({
              mount: d.mount,
              label: (d.label ?? '').trim(),
              totalGb: Number(d.totalGb) || 0,
              freeGb: Number(d.freeGb) || 0,
              usedGb: Number(d.usedGb) || 0,
              usedPct: Number(d.usedPct) || 0,
            })),
            battery: data.battery?.present
              ? {
                  present: true,
                  charge_pct: round1(data.battery.charge_pct),
                  status: data.battery.status === '2' ? 'Conectado (AC)' : 'Em Bateria',
                  voltage_v: round2(data.battery.voltage_v),
                  power_w: null,
                }
              : null,
            cpuTempC: parsedCpuTemp,
            fetchedAt: Date.now(),
          };
        } catch {
          // mantém cache anterior
        }
        resolve(cachedWinExtra);
      },
    );
  });
}

function buildOsNetworks(): Map<string, { ip: string | null; mac: string | null }> {
  const map = new Map<string, { ip: string | null; mac: string | null }>();
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    const v4 = list.find((e) => e.family === 'IPv4' && !e.internal);
    if (v4) {
      map.set(name.toLowerCase(), {
        ip: v4.address,
        mac: v4.mac && v4.mac !== '00:00:00:00:00:00' ? v4.mac.toUpperCase() : null,
      });
    }
  }
  return map;
}

export function buildHostHardwareSnapshotFromProbe(
  probe: RawProbePayload | null,
  winExtra: WindowsExtraInfo,
): HostHardwareSnapshot {
  const nowIso = probe?.collected_at_utc || new Date().toISOString();
  const hardwareList = Array.isArray(probe?.hardware) ? probe!.hardware! : [];
  const flatSensors: HostHardwareSensor[] = [];

  for (const hw of hardwareList) {
    for (const s of hw.sensors || []) {
      flatSensors.push({
        hardware_name: hw.name,
        hardware_type: hw.hardware_type,
        name: s.name,
        sensor_type: s.sensor_type,
        identifier: s.identifier,
        value: round2(s.value),
        min: round2(s.min),
        max: round2(s.max),
        unit: sensorUnit(s.sensor_type),
      });
    }
  }

  // ---- CPU ----
  const osCpus = os.cpus();
  const cpuHw = hardwareList.find((h) => h.hardware_type === 'Cpu');
  const cpuSensors = cpuHw?.sensors ?? [];
  const cpuTotalLoad =
    cpuSensors.find(
      (s) => s.sensor_type === 'Load' && /cpu total/i.test(s.name) && s.value !== null,
    )?.value ?? null;
  const cpuTempFromLhm =
    cpuSensors.find(
      (s) =>
        s.sensor_type === 'Temperature' &&
        /package|tctl|tdie|core max|core average|cpu/i.test(s.name) &&
        s.value !== null &&
        s.value >= 5 &&
        s.value <= 125,
    )?.value ??
    cpuSensors.find(
      (s) => s.sensor_type === 'Temperature' && s.value !== null && s.value >= 5 && s.value <= 125,
    )?.value ??
    hardwareList
      .filter((h) => h.hardware_type === 'Motherboard' || h.hardware_type === 'SuperIO')
      .flatMap((h) => h.sensors || [])
      .find(
        (s) =>
          s.sensor_type === 'Temperature' &&
          /cpu|package|core|tctl|tdie/i.test(s.name) &&
          s.value !== null &&
          s.value >= 5 &&
          s.value <= 125,
      )?.value ??
    null;

  const cpuTempFallback =
    typeof winExtra.cpuTempC === 'number' &&
    Number.isFinite(winExtra.cpuTempC) &&
    winExtra.cpuTempC >= 5 &&
    winExtra.cpuTempC <= 125
      ? winExtra.cpuTempC
      : null;

  const cpuTemp = cpuTempFromLhm ?? cpuTempFallback;

  if (cpuTempFromLhm === null && cpuTempFallback !== null) {
    flatSensors.push({
      hardware_name: cpuHw?.name || osCpus[0]?.model?.trim() || 'CPU',
      hardware_type: 'Cpu',
      name: 'CPU Thermal Zone (ACPI)',
      sensor_type: 'Temperature',
      identifier: '/acpi/thermal/cpu',
      value: round1(cpuTempFallback),
      min: round1(cpuTempFallback),
      max: round1(cpuTempFallback),
      unit: '°C',
    });
  }
  const cpuClocks = cpuSensors
    .filter((s) => s.sensor_type === 'Clock' && !/bus/i.test(s.name) && s.value !== null && s.value > 100)
    .map((s) => s.value as number);
  const cpuClockAvg =
    cpuClocks.length > 0
      ? cpuClocks.reduce((acc, v) => acc + v, 0) / cpuClocks.length
      : osCpus[0]?.speed ?? null;
  const cpuPower =
    cpuSensors.find(
      (s) => s.sensor_type === 'Power' && /package|total/i.test(s.name) && s.value !== null,
    )?.value ??
    cpuSensors.find((s) => s.sensor_type === 'Power' && s.value !== null)?.value ??
    null;
  const cpuVolt =
    cpuSensors.find(
      (s) => s.sensor_type === 'Voltage' && /core|vid/i.test(s.name) && s.value !== null,
    )?.value ?? null;
  const coreLoads = cpuSensors
    .filter(
      (s) =>
        s.sensor_type === 'Load' &&
        !/cpu total/i.test(s.name) &&
        s.value !== null,
    )
    .slice(0, 24)
    .map((s) => ({ name: s.name, value: Number((s.value as number).toFixed(1)) }));

  // ---- MEMÓRIA ----
  const osTotalGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
  const osFreeGb = Number((os.freemem() / 1024 ** 3).toFixed(2));
  const osUsedGb = Number(Math.max(0, osTotalGb - osFreeGb).toFixed(2));
  const osUsedPct = osTotalGb > 0 ? Number(((osUsedGb / osTotalGb) * 100).toFixed(1)) : 0;

  const memTotalHw = hardwareList.find(
    (h) => h.hardware_type === 'Memory' && !/virtual/i.test(h.name),
  );
  const memVirtualHw = hardwareList.find(
    (h) => h.hardware_type === 'Memory' && /virtual/i.test(h.name),
  );
  const memUsedSensor = memTotalHw?.sensors.find(
    (s) => s.sensor_type === 'Data' && /used/i.test(s.name) && s.value !== null,
  )?.value;
  const memAvailSensor = memTotalHw?.sensors.find(
    (s) => s.sensor_type === 'Data' && /available/i.test(s.name) && s.value !== null,
  )?.value;
  const memLoadSensor = memTotalHw?.sensors.find(
    (s) => s.sensor_type === 'Load' && s.value !== null,
  )?.value;
  const virtUsed = memVirtualHw?.sensors.find(
    (s) => s.sensor_type === 'Data' && /used/i.test(s.name) && s.value !== null,
  )?.value;
  const virtAvail = memVirtualHw?.sensors.find(
    (s) => s.sensor_type === 'Data' && /available/i.test(s.name) && s.value !== null,
  )?.value;

  const finalUsedGb = memUsedSensor !== undefined && memUsedSensor !== null ? round2(memUsedSensor)! : osUsedGb;
  const finalAvailGb = memAvailSensor !== undefined && memAvailSensor !== null ? round2(memAvailSensor)! : osFreeGb;
  const finalTotalGb =
    memUsedSensor !== undefined && memUsedSensor !== null && memAvailSensor !== undefined && memAvailSensor !== null
      ? round2(memUsedSensor + memAvailSensor)!
      : osTotalGb;

  // ---- GPUs ----
  const gpus: HostGpuSummary[] = hardwareList
    .filter((h) => /^Gpu/i.test(h.hardware_type))
    .map((g) => {
      const gs = g.sensors || [];
      const load =
        gs.find((s) => s.sensor_type === 'Load' && /gpu core|d3d 3d/i.test(s.name) && s.value !== null)?.value ??
        gs.find((s) => s.sensor_type === 'Load' && s.value !== null)?.value ??
        null;
      const temp =
        gs.find((s) => s.sensor_type === 'Temperature' && /core|gpu/i.test(s.name) && s.value !== null)?.value ??
        gs.find((s) => s.sensor_type === 'Temperature' && s.value !== null)?.value ??
        null;
      const memUsed =
        gs.find((s) => s.sensor_type === 'SmallData' && /memory used/i.test(s.name) && s.value !== null)?.value ??
        null;
      const memTotal =
        gs.find((s) => s.sensor_type === 'SmallData' && /memory total/i.test(s.name) && s.value !== null)?.value ??
        null;
      const coreClk =
        gs.find((s) => s.sensor_type === 'Clock' && /core/i.test(s.name) && s.value !== null)?.value ??
        null;
      const memClk =
        gs.find((s) => s.sensor_type === 'Clock' && /memory/i.test(s.name) && s.value !== null)?.value ??
        null;
      const power =
        gs.find((s) => s.sensor_type === 'Power' && s.value !== null)?.value ?? null;
      const fanRpm =
        gs.find((s) => s.sensor_type === 'Fan' && s.value !== null)?.value ?? null;
      const fanPct =
        gs.find((s) => s.sensor_type === 'Control' && /fan/i.test(s.name) && s.value !== null)?.value ??
        null;

      return {
        name: g.name,
        hardware_type: g.hardware_type,
        load_pct: round1(load),
        temperature_c: round1(temp),
        memory_used_mb: round1(memUsed),
        memory_total_mb: round1(memTotal),
        core_clock_mhz: round1(coreClk),
        memory_clock_mhz: round1(memClk),
        power_w: round1(power),
        fan_rpm: round1(fanRpm),
        fan_pct: round1(fanPct),
      };
    });

  // ---- ARMAZENAMENTO (LibreHardwareMonitor Storage + Partições Windows CIM) ----
  const storage: HostStorageSummary[] = [];
  const lhmStorages = hardwareList.filter((h) => h.hardware_type === 'Storage');
  for (const st of lhmStorages) {
    const ss = st.sensors || [];
    const temp = ss.find((s) => s.sensor_type === 'Temperature' && s.value !== null)?.value ?? null;
    const usedPct =
      ss.find((s) => s.sensor_type === 'Load' && /used space/i.test(s.name) && s.value !== null)?.value ??
      null;
    const health =
      ss.find((s) => s.sensor_type === 'Level' && /remaining life|health/i.test(s.name) && s.value !== null)
        ?.value ?? null;
    const readRate =
      ss.find((s) => s.sensor_type === 'Throughput' && /read/i.test(s.name) && s.value !== null)?.value ??
      null;
    const writeRate =
      ss.find((s) => s.sensor_type === 'Throughput' && /write/i.test(s.name) && s.value !== null)?.value ??
      null;
    storage.push({
      name: st.name,
      mount: 'Físico (SMART)',
      total_gb: null,
      used_gb: null,
      free_gb: null,
      used_pct: round1(usedPct),
      temperature_c: round1(temp),
      health_pct: round1(health),
      read_mb_s: readRate !== null ? round2(readRate / 1_048_576) : null,
      write_mb_s: writeRate !== null ? round2(writeRate / 1_048_576) : null,
    });
  }
  for (const d of winExtra.disks) {
    storage.push({
      name: d.label ? `${d.mount} (${d.label})` : `Volume ${d.mount}`,
      mount: d.mount,
      total_gb: d.totalGb,
      used_gb: d.usedGb,
      free_gb: d.freeGb,
      used_pct: d.usedPct,
      temperature_c: null,
      health_pct: null,
      read_mb_s: null,
      write_mb_s: null,
    });
  }

  // ---- PLACA-MÃE / SUPERIO / FANS / VOLTAGENS ----
  const mbHw = hardwareList.find((h) => h.hardware_type === 'Motherboard');
  const superIoAndMb = hardwareList.filter(
    (h) =>
      h.hardware_type === 'Motherboard' ||
      h.hardware_type === 'SuperIO' ||
      h.hardware_type === 'Cooler' ||
      h.hardware_type === 'EmbeddedController',
  );
  const mbTemps: Array<{ name: string; value: number }> = [];
  const mbFans: Array<{ name: string; value: number }> = [];
  const mbVolts: Array<{ name: string; value: number }> = [];

  for (const hw of superIoAndMb) {
    for (const s of hw.sensors || []) {
      if (s.value === null) continue;
      if (s.sensor_type === 'Temperature' && s.value > 0 && s.value < 140) {
        mbTemps.push({ name: s.name, value: Number(s.value.toFixed(1)) });
      } else if (s.sensor_type === 'Fan' && s.value >= 0) {
        mbFans.push({ name: s.name, value: Math.round(s.value) });
      } else if (s.sensor_type === 'Voltage' && s.value > 0) {
        mbVolts.push({ name: s.name, value: Number(s.value.toFixed(3)) });
      }
    }
  }

  // ---- REDE ----
  const osNetMap = buildOsNetworks();
  const networks: HostNetworkAdapterSummary[] = [];
  const lhmNets = hardwareList.filter((h) => h.hardware_type === 'Network');
  if (lhmNets.length > 0) {
    for (const netHw of lhmNets) {
      const ns = netHw.sensors || [];
      const dlBytes = ns.find((s) => s.sensor_type === 'Throughput' && /download/i.test(s.name))?.value ?? null;
      const ulBytes = ns.find((s) => s.sensor_type === 'Throughput' && /upload/i.test(s.name))?.value ?? null;
      const osInfo = osNetMap.get(netHw.name.toLowerCase());
      if (!osInfo && dlBytes === null && ulBytes === null) continue;
      networks.push({
        name: netHw.name,
        ip_address: osInfo?.ip ?? null,
        mac_address: osInfo?.mac ?? null,
        rx_mbps: dlBytes !== null ? round2((dlBytes * 8) / 1_000_000) : null,
        tx_mbps: ulBytes !== null ? round2((ulBytes * 8) / 1_000_000) : null,
        link_mbps: null,
      });
    }
  }
  if (networks.length === 0) {
    for (const [name, info] of osNetMap.entries()) {
      networks.push({
        name,
        ip_address: info.ip,
        mac_address: info.mac,
        rx_mbps: null,
        tx_mbps: null,
        link_mbps: null,
      });
    }
  }

  // ---- BATERIA ----
  let battery: HostBatterySummary | null = winExtra.battery;
  const batHw = hardwareList.find((h) => h.hardware_type === 'Battery');
  if (batHw) {
    const bs = batHw.sensors || [];
    const charge = bs.find((s) => s.sensor_type === 'Level' && /charge/i.test(s.name))?.value ?? null;
    const volt = bs.find((s) => s.sensor_type === 'Voltage')?.value ?? null;
    const pwr = bs.find((s) => s.sensor_type === 'Power')?.value ?? null;
    battery = {
      present: true,
      charge_pct: round1(charge ?? winExtra.battery?.charge_pct),
      status: winExtra.battery?.status || 'Detectada',
      voltage_v: round2(volt ?? winExtra.battery?.voltage_v),
      power_w: round1(pwr),
    };
  }

  const resolvedSource: HardwareTelemetrySource =
    probe?.source === 'librehardwaremonitor_lib'
      ? 'librehardwaremonitor_lib'
      : probe?.source === 'librehardwaremonitor_http'
        ? 'librehardwaremonitor_http'
        : process.platform === 'win32'
          ? 'windows_cim'
          : 'linux_native';

  const mbDisplayName =
    mbHw?.name && mbHw.name !== 'Unknown'
      ? mbHw.name
      : winExtra.motherboardName || 'Placa-mãe padrão';

  return {
    source: resolvedSource,
    lhm_version: probe?.lhm_version ?? null,
    is_admin: Boolean(probe?.is_admin),
    collected_at_utc: nowIso,
    hostname: probe?.hostname || os.hostname(),
    os_platform: os.type(),
    os_release: os.release(),
    arch: os.arch(),
    uptime_sec: Math.floor(os.uptime()),
    cpu: {
      name: cpuHw?.name || osCpus[0]?.model?.trim() || 'CPU',
      cores: osCpus.length,
      load_pct: round1(cpuTotalLoad),
      temperature_c: round1(cpuTemp),
      clock_mhz: round1(cpuClockAvg),
      power_w: round1(cpuPower),
      voltage_v: round2(cpuVolt),
      core_loads: coreLoads,
    },
    memory: {
      total_gb: finalTotalGb,
      used_gb: finalUsedGb,
      available_gb: finalAvailGb,
      used_pct: round1(memLoadSensor ?? osUsedPct) ?? osUsedPct,
      virtual_used_gb: round2(virtUsed),
      virtual_total_gb:
        virtUsed !== undefined && virtUsed !== null && virtAvail !== undefined && virtAvail !== null
          ? round2(virtUsed + virtAvail)
          : null,
    },
    gpus,
    storage,
    motherboard: {
      name: mbDisplayName,
      manufacturer: winExtra.motherboardManufacturer,
      temperatures: mbTemps,
      fans: mbFans,
      voltages: mbVolts,
    },
    networks,
    battery,
    sensor_count: flatSensors.length,
    sensors: flatSensors,
  };
}

function pushHistoryPoint(snap: HostHardwareSnapshot): void {
  const totalRx = snap.networks.reduce((acc, n) => acc + (n.rx_mbps ?? 0), 0);
  const totalTx = snap.networks.reduce((acc, n) => acc + (n.tx_mbps ?? 0), 0);
  const primaryGpu = snap.gpus.find((g) => g.temperature_c !== null || g.load_pct !== null) ?? snap.gpus[0];

  const point: HostHardwareHistoryPoint = {
    timestamp: snap.collected_at_utc,
    label: new Date(snap.collected_at_utc).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    cpu_load_pct: snap.cpu.load_pct,
    memory_used_pct: snap.memory.used_pct,
    cpu_temp_c: snap.cpu.temperature_c,
    gpu_load_pct: primaryGpu?.load_pct ?? null,
    gpu_temp_c: primaryGpu?.temperature_c ?? null,
    net_rx_mbps: Number(totalRx.toFixed(2)),
    net_tx_mbps: Number(totalTx.toFixed(2)),
  };

  hardwareHistory.push(point);
  if (hardwareHistory.length > MAX_HISTORY_POINTS) {
    hardwareHistory.splice(0, hardwareHistory.length - MAX_HISTORY_POINTS);
  }
}

export async function collectHostHardwareSnapshot(force = false): Promise<HostHardwareSnapshot> {
  if (!force && cachedSnapshot && Date.now() - cachedAtMs < CACHE_TTL_MS) {
    return cachedSnapshot;
  }
  if (inFlightCollect) {
    return inFlightCollect;
  }

  inFlightCollect = (async () => {
    try {
      const [loopbackProbe, winExtra] = await Promise.all([
        fetchLoopbackProbeJson(),
        fetchWindowsExtraCimInfo(force),
      ]);

      let probe = loopbackProbe;
      if (!probe && process.platform === 'win32') {
        const exe = resolveHardwareProbeExecutable();
        if (exe) {
          probe = await runProbeOnceExecutable(exe);
        }
      }

      const snap = buildHostHardwareSnapshotFromProbe(probe, winExtra);
      cachedSnapshot = snap;
      cachedAtMs = Date.now();
      pushHistoryPoint(snap);
      return snap;
    } finally {
      inFlightCollect = null;
    }
  })();

  return inFlightCollect;
}

export function getCachedHostHardwareSnapshot(): HostHardwareSnapshot | null {
  return cachedSnapshot;
}

export function getHostHardwareHistory(): HostHardwareHistoryPoint[] {
  return [...hardwareHistory];
}

export function startHostHardwareMonitor(): void {
  if (pollTimer) return;
  void collectHostHardwareSnapshot(true);
  pollTimer = setInterval(() => {
    void collectHostHardwareSnapshot(false);
  }, 5_000);
  pollTimer.unref?.();
}

export function stopHostHardwareMonitor(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

