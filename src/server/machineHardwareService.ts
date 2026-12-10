import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import { promisify } from 'util';
import type {
  CpuCoreMetric,
  DiskPartitionMetric,
  HardwareSensorCategory,
  HardwareSensorItem,
  HardwareSensorType,
  MachineBatteryInfo,
  MachineCpuInfo,
  MachineDisksInfo,
  MachineGpuInfo,
  MachineHardwareHistoryPoint,
  MachineHardwareSnapshot,
  MachineMemoryInfo,
  MachineMotherboardInfo,
  MachineNetworkInterfaceInfo,
  MachinePhysicalDiskInfo,
  MotherboardFanReading,
  MotherboardTempReading,
  MotherboardVoltageReading,
} from '../types/models';
import { db } from './db';
import { consolidateDiskMetrics, fetchLhmRawJsonAuto } from './hardwareMonitor';
import { getAssetHistory, getRemoteHardwareSnapshot } from './monitorEngine';

function isLocalhostIp(ip: string): boolean {
  const norm = ip.trim().toLowerCase();
  if (norm === '127.0.0.1' || norm === '::1' || norm === 'localhost' || norm === os.hostname().toLowerCase()) {
    return true;
  }
  const nics = os.networkInterfaces();
  for (const addrs of Object.values(nics)) {
    if (!addrs) continue;
    for (const a of addrs) {
      if (a.address.toLowerCase() === norm) return true;
    }
  }
  return false;
}

const execFileAsync = promisify(execFile);

const HISTORY_LIMIT = 60;
const CACHE_TTL_MS = 1400;
const STATIC_HW_TTL_MS = 60_000;

interface LhmRawNode {
  id?: number;
  Text?: string;
  Value?: string | number;
  Min?: string | number;
  Max?: string | number;
  Type?: string;
  ImageURL?: string;
  SensorId?: string;
  Children?: LhmRawNode[];
}

export interface ParsedLhmFullResult {
  active: boolean;
  sourceDetail: string;
  cpuModel: string | null;
  cpuTotalLoad: number | null;
  cpuPackageTemp: number | null;
  cpuClockMhz: number | null;
  cpuMaxClockMhz: number | null;
  cpuPowerW: number | null;
  cpuCores: Map<number, { name: string; load_pct: number | null; temp_c: number | null; clock_mhz: number | null }>;
  ramUsedBytes: number | null;
  ramFreeBytes: number | null;
  ramPercent: number | null;
  virtualUsedBytes: number | null;
  virtualFreeBytes: number | null;
  virtualPercent: number | null;
  gpus: MachineGpuInfo[];
  physicalDisks: MachinePhysicalDiskInfo[];
  diskTempsC: number[];
  motherboard: MachineMotherboardInfo;
  nicRates: Map<string, { rx_mbps: number; tx_mbps: number; total_rx_bytes: number | null; total_tx_bytes: number | null }>;
  battery: Partial<MachineBatteryInfo> | null;
  allSensors: HardwareSensorItem[];
}

interface CpuTickSnapshot {
  idle: number;
  total: number;
}

interface StaticWindowsInfo {
  fetchedAt: number;
  osCaption: string | null;
  cpuModel: string | null;
  coresPhysical: number | null;
  maxClockMhz: number | null;
  ramSpeedMhz: number | null;
  ramModulesCount: number | null;
  ramModulesSummary: string | null;
  motherboardModel: string | null;
  motherboardManufacturer: string | null;
  gpus: Array<{ name: string; vramBytes: number | null }>;
}

interface DynamicWindowsInfo {
  cpuClockMhz: number | null;
  virtualTotalBytes: number | null;
  virtualFreeBytes: number | null;
  virtualUsedBytes: number | null;
  partitions: DiskPartitionMetric[];
  physicalDiskIo: Array<{ name: string; read_mbps: number; write_mbps: number; activity_pct: number | null }>;
  nicPerf: Array<{ name: string; rx_mbps: number; tx_mbps: number; link_speed_mbps: number | null }>;
  battery: MachineBatteryInfo | null;
  cpuTempFallbackC: number | null;
  lhmWmiSensors: Array<{
    hardware: string;
    hardwareType: string;
    name: string;
    sensorType: string;
    identifier: string;
    value: number | null;
    min: number | null;
    max: number | null;
  }>;
}

const historyBuffer: MachineHardwareHistoryPoint[] = [];
let previousCoreTicks: CpuTickSnapshot[] | null = null;
let cachedSnapshot: { at: number; data: MachineHardwareSnapshot } | null = null;
let inFlightCollection: Promise<MachineHardwareSnapshot> | null = null;
let staticWinCache: StaticWindowsInfo | null = null;
let samplerTimer: NodeJS.Timeout | null = null;

// Track per-sensor observed min/max when OS/psutil fallback is active
const observedSensorBounds = new Map<string, { min: number; max: number }>();

function trackObservedBounds(id: string, val: number | null): { min: number | null; max: number | null } {
  if (val === null || !Number.isFinite(val)) return { min: null, max: null };
  const prev = observedSensorBounds.get(id);
  if (!prev) {
    const next = { min: val, max: val };
    observedSensorBounds.set(id, next);
    return next;
  }
  const min = Math.min(prev.min, val);
  const max = Math.max(prev.max, val);
  prev.min = min;
  prev.max = max;
  return { min, max };
}

function round1(v: number): number {
  return Number(v.toFixed(1));
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function parseValueAndUnit(raw: unknown): { num: number | null; unit: string } {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { num: round2(raw), unit: '' };
  }
  if (typeof raw !== 'string') return { num: null, unit: '' };
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed.toLowerCase() === 'n/a') {
    return { num: null, unit: '' };
  }
  const match = /^(-?\d+(?:[.,]\d+)?)\s*(.*)$/.exec(trimmed);
  if (!match) return { num: null, unit: '' };
  const num = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(num)) return { num: null, unit: '' };
  return { num: round2(num), unit: match[2].trim() };
}

function toBytes(value: number | null, unit: string): number | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  const u = unit.trim().toLowerCase();
  if (u === 'tb' || u === 'tib') return Math.round(value * 1024 ** 4);
  if (u === 'gb' || u === 'gib') return Math.round(value * 1024 ** 3);
  if (u === 'mb' || u === 'mib') return Math.round(value * 1024 ** 2);
  if (u === 'kb' || u === 'kib') return Math.round(value * 1024);
  if (u === 'b' || u === 'bytes') return Math.round(value);
  // LHM Data defaults to GB, SmallData defaults to MB
  return Math.round(value * 1024 ** 3);
}

function toMbps(value: number | null, unit: string): number | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  const u = unit.trim().toLowerCase();
  // Throughput in LHM is usually B/s, KB/s, MB/s, GB/s (bytes/sec -> *8 for bits/sec -> Mbps)
  if (u === 'gb/s' || u === 'gib/s') return round2(value * 8 * 1024);
  if (u === 'mb/s' || u === 'mib/s') return round2(value * 8);
  if (u === 'kb/s' || u === 'kib/s') return round2((value * 8) / 1024);
  if (u === 'b/s') return round2((value * 8) / (1024 * 1024));
  if (u === 'gbps') return round2(value * 1000);
  if (u === 'mbps') return round2(value);
  if (u === 'kbps') return round2(value / 1000);
  return round2((value * 8) / (1024 * 1024));
}

function toMBPerSec(value: number | null, unit: string): number | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  const u = unit.trim().toLowerCase();
  if (u === 'gb/s' || u === 'gib/s') return round2(value * 1024);
  if (u === 'mb/s' || u === 'mib/s') return round2(value);
  if (u === 'kb/s' || u === 'kib/s') return round2(value / 1024);
  if (u === 'b/s') return round2(value / (1024 * 1024));
  return round2(value);
}

function inferSensorType(
  groupName: string,
  nodeType: string,
  sensorId: string,
  unit: string,
): HardwareSensorType {
  const g = groupName.toLowerCase();
  const t = nodeType.toLowerCase();
  const id = sensorId.toLowerCase();
  const u = unit.toLowerCase();

  if (
    g.includes('temp') ||
    t === 'temperature' ||
    id.includes('/temperature/') ||
    u.includes('°c') ||
    u.includes('°f')
  ) {
    return 'Temperature';
  }
  if (g.includes('load') || t === 'load' || id.includes('/load/')) {
    return 'Load';
  }
  if (g.includes('clock') || t === 'clock' || id.includes('/clock/') || u.includes('mhz') || u.includes('ghz')) {
    return 'Clock';
  }
  if (g.includes('volt') || t === 'voltage' || id.includes('/voltage/') || u === 'v') {
    return 'Voltage';
  }
  if (g.includes('fan') || t === 'fan' || id.includes('/fan/') || u.includes('rpm')) {
    return 'Fan';
  }
  if (g.includes('power') || t === 'power' || id.includes('/power/') || u === 'w') {
    return 'Power';
  }
  if (g.includes('throughput') || t === 'throughput' || id.includes('/throughput/') || u.includes('/s')) {
    return 'Throughput';
  }
  if (g.includes('control') || t === 'control' || id.includes('/control/')) {
    return 'Control';
  }
  if (g.includes('level') || t === 'level' || id.includes('/level/')) {
    return 'Level';
  }
  if (
    g.includes('data') ||
    t === 'data' ||
    t === 'smalldata' ||
    id.includes('/data/') ||
    id.includes('/smalldata/') ||
    u === 'gb' ||
    u === 'mb'
  ) {
    return 'Data';
  }
  return u === '%' ? 'Load' : 'Data';
}

function convertTempToCelsius(val: number | null, unit: string): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (/°\s*f\b|^f$/i.test(unit.trim())) {
    return round1(((val - 32) * 5) / 9);
  }
  return round1(val);
}

function inferCategory(
  hardwareName: string,
  imageUrl: string,
  sensorId: string,
  fallback: HardwareSensorCategory | null,
): HardwareSensorCategory {
  const img = imageUrl.toLowerCase();
  const id = sensorId.toLowerCase();
  const hw = hardwareName.toLowerCase();

  // 1. Prioridade absoluta para SensorId e ImageURL explícitos (evita classificar APU "Ryzen ... with Radeon Graphics" como GPU!)
  if (id.includes('/intelcpu/') || id.includes('/amdcpu/') || id.includes('/cpu/') || img.includes('cpu.png')) {
    return 'CPU';
  }
  if (
    id.includes('/gpu') ||
    img.includes('nvidia') ||
    img.includes('ati') ||
    img.includes('amd_gpu') ||
    img.includes('gpu')
  ) {
    return 'GPU';
  }
  if (id.includes('/ram/') || id.includes('/memory/') || img.includes('ram.png')) {
    return 'RAM';
  }
  if (
    id.includes('/nvme/') ||
    id.includes('/hdd/') ||
    id.includes('/sata/') ||
    id.includes('/ata/') ||
    id.includes('/scsi/') ||
    img.includes('hdd.png') ||
    img.includes('ssd.png') ||
    img.includes('nvme.png')
  ) {
    return 'Disco';
  }
  if (id.includes('/nic/') || img.includes('nic.png')) {
    return 'Rede';
  }
  if (id.includes('/battery/') || img.includes('battery.png')) {
    return 'Bateria';
  }
  if (
    id.includes('/lpc/') ||
    id.includes('/mainboard/') ||
    id.includes('/motherboard/') ||
    img.includes('mainboard.png') ||
    img.includes('chip.png')
  ) {
    return 'Placa-mãe';
  }

  // 2. Fallback por nome do hardware (CPU antes de GPU para APUs com "Radeon Graphics" ou "UHD Graphics")
  if (/\b(intel\s+core|amd\s+ryzen|amd\s+epyc|intel\s+xeon|celeron|pentium|threadripper)\b/.test(hw)) {
    return 'CPU';
  }
  if (/\b(geforce|rtx|gtx|radeon|quadro|iris\s*xe|uhd\s*graphics|arc\s*a\d)\b/.test(hw)) {
    return 'GPU';
  }
  if (hw === 'generic memory' || hw === 'virtual memory' || hw === 'total memory' || /\b(memory|ram|ddr[345])\b/.test(hw)) {
    return 'RAM';
  }
  if (/\b(ssd|nvme|hdd|kingston|samsung\s+ssd|wdc|seagate|crucial|sandisk|toshiba|disk)\b/.test(hw)) {
    return 'Disco';
  }
  if (/\b(ethernet|wi-fi|wifi|wireless|realtek.*gbe|intel.*network|nic|lan)\b/.test(hw)) {
    return 'Rede';
  }
  if (/\b(battery|bateria|ups)\b/.test(hw)) {
    return 'Bateria';
  }
  if (/\b(nuvoton|ite\s+it|fintek|winbond|asus|gigabyte|msi|asrock|dell|hp|lenovo)\b/.test(hw)) {
    return 'Placa-mãe';
  }
  return fallback ?? 'Placa-mãe';
}

function unitForSensorType(tipo: HardwareSensorType): string {
  switch (tipo) {
    case 'Temperature':
      return '°C';
    case 'Load':
    case 'Level':
    case 'Control':
      return '%';
    case 'Clock':
      return 'MHz';
    case 'Voltage':
      return 'V';
    case 'Fan':
      return 'RPM';
    case 'Power':
      return 'W';
    case 'Throughput':
      return 'MB/s';
    default:
      return 'GB';
  }
}

function extractCoreIndex(name: string): number | null {
  const m = /(?:cpu\s+)?core\s*#?(\d+)/i.exec(name);
  if (m) return Math.max(0, Number(m[1]) - 1);
  const m2 = /\b(?:p-core|e-core)\s*#?(\d+)/i.exec(name);
  if (m2) return Math.max(0, Number(m2[1]) - 1);
  return null;
}

const SENSOR_GROUP_NAMES = new Set([
  'voltage',
  'voltages',
  'temperature',
  'temperatures',
  'temperatura',
  'temperaturas',
  'fan',
  'fans',
  'ventoinhas',
  'control',
  'controls',
  'load',
  'loads',
  'clock',
  'clocks',
  'power',
  'powers',
  'data',
  'smalldata',
  'throughput',
  'level',
  'levels',
  'factor',
  'factors',
  'current',
  'currents',
  'flow',
  'flows',
  'timing',
  'timings',
]);

/**
 * Faz parsing completo da árvore JSON do LibreHardwareMonitor (http://127.0.0.1:8085/data.json),
 * extraindo todos os subsistemas (CPU + núcleos, RAM/Virtual, GPUs/VRAM, Discos/SMART,
 * Placa-mãe/Fans/Voltagens, Rede, Bateria) e a lista plana completa `allSensors`.
 */
export function parseFullLhmSnapshot(tree: unknown): ParsedLhmFullResult {
  const empty: ParsedLhmFullResult = {
    active: false,
    sourceDetail: '',
    cpuModel: null,
    cpuTotalLoad: null,
    cpuPackageTemp: null,
    cpuClockMhz: null,
    cpuMaxClockMhz: null,
    cpuPowerW: null,
    cpuCores: new Map(),
    ramUsedBytes: null,
    ramFreeBytes: null,
    ramPercent: null,
    virtualUsedBytes: null,
    virtualFreeBytes: null,
    virtualPercent: null,
    gpus: [],
    physicalDisks: [],
    diskTempsC: [],
    motherboard: {
      model: null,
      manufacturer: null,
      chipset: null,
      temperatures: [],
      fans: [],
      voltages: [],
    },
    nicRates: new Map(),
    battery: null,
    allSensors: [],
  };

  if (!tree || typeof tree !== 'object') return empty;

  const gpuMap = new Map<string, MachineGpuInfo>();
  const diskMap = new Map<string, MachinePhysicalDiskInfo>();
  const moboFanMap = new Map<string, MotherboardFanReading>();
  let cpuTctlTemp: number | null = null;
  let cpuAverageClockMhz: number | null = null;
  const cpuClockSamples: number[] = [];
  let sensorSeq = 0;

  function ensureGpu(name: string): MachineGpuInfo {
    let g = gpuMap.get(name);
    if (!g) {
      g = {
        name,
        load_pct: null,
        temp_c: null,
        vram_used_bytes: null,
        vram_total_bytes: null,
        vram_percent: null,
        core_clock_mhz: null,
        memory_clock_mhz: null,
        fan_rpm: null,
        fan_pct: null,
        power_w: null,
      };
      gpuMap.set(name, g);
    }
    return g;
  }

  function ensureDisk(name: string): MachinePhysicalDiskInfo {
    let d = diskMap.get(name);
    if (!d) {
      d = {
        name,
        model: name,
        temp_c: null,
        health_pct: null,
        read_mbps: null,
        write_mbps: null,
        activity_pct: null,
        used_percent: null,
        size_bytes: null,
      };
      diskMap.set(name, d);
    }
    return d;
  }

  function ensureCore(idx: number, label: string) {
    let c = empty.cpuCores.get(idx);
    if (!c) {
      c = { name: label || `Core #${idx + 1}`, load_pct: null, temp_c: null, clock_mhz: null };
      empty.cpuCores.set(idx, c);
    }
    return c;
  }

  function walk(
    node: LhmRawNode,
    ctx: {
      depth: number;
      hardwareName: string;
      hardwareImg: string;
      category: HardwareSensorCategory | null;
      groupName: string;
    },
  ) {
    if (!node || typeof node !== 'object') return;
    const text = String(node.Text ?? '').trim();
    const lower = text.toLowerCase();
    const img = String(node.ImageURL ?? '').trim();
    const sensorId = String(node.SensorId ?? '').trim();
    const nodeType = String(node.Type ?? '').trim();
    const children = Array.isArray(node.Children) ? node.Children : [];

    const isGroupNode = SENSOR_GROUP_NAMES.has(lower);
    const isRootOrComputer =
      ctx.depth <= 1 || img.toLowerCase().includes('computer.png') || lower === 'sensor';
    const isLeafSensor =
      children.length === 0 &&
      node.Value !== undefined &&
      node.Value !== null &&
      (Boolean(sensorId) || Boolean(ctx.groupName) || String(node.Value).trim() !== '');

    let nextHardware = ctx.hardwareName;
    let nextImg = ctx.hardwareImg;
    let nextCategory = ctx.category;
    let nextGroup = ctx.groupName;

    if (!isRootOrComputer && !isGroupNode && !isLeafSensor && text) {
      // Hardware or Sub-hardware node (e.g., CPU, GPU, Motherboard, SuperIO chip, NVMe, NIC)
      const detectedCat = inferCategory(text, img, sensorId, ctx.category);
      if (ctx.category === 'Placa-mãe' && img.toLowerCase().includes('chip.png')) {
        // SuperIO chip under motherboard
        if (!empty.motherboard.chipset) {
          empty.motherboard.chipset = text;
        }
        nextHardware = ctx.hardwareName ? `${ctx.hardwareName} (${text})` : text;
        nextCategory = 'Placa-mãe';
      } else {
        nextHardware = text;
        nextImg = img || ctx.hardwareImg;
        nextCategory = detectedCat;
        if (detectedCat === 'CPU' && !empty.cpuModel) {
          empty.cpuModel = text;
        } else if (detectedCat === 'Placa-mãe' && !empty.motherboard.model) {
          empty.motherboard.model = text;
        } else if (detectedCat === 'GPU') {
          ensureGpu(text);
        } else if (detectedCat === 'Disco') {
          ensureDisk(text);
        }
      }
      nextGroup = '';
    } else if (isGroupNode) {
      nextGroup = text;
    }

    if (isLeafSensor && text) {
      const parsedVal = parseValueAndUnit(node.Value);
      const parsedMin = parseValueAndUnit(node.Min);
      const parsedMax = parseValueAndUnit(node.Max);
      const tipo = inferSensorType(nextGroup, nodeType, sensorId, parsedVal.unit);
      const categoria = inferCategory(nextHardware || text, nextImg, sensorId, nextCategory);
      const rawUnit = parsedVal.unit || parsedMin.unit || parsedMax.unit || unitForSensorType(tipo);
      const isFahrenheitTemp = tipo === 'Temperature' && /°\s*f\b|^f$/i.test(rawUnit.trim());
      const normVal = isFahrenheitTemp ? convertTempToCelsius(parsedVal.num, rawUnit) : parsedVal.num;
      const normMin = isFahrenheitTemp ? convertTempToCelsius(parsedMin.num, rawUnit) : parsedMin.num;
      const normMax = isFahrenheitTemp ? convertTempToCelsius(parsedMax.num, rawUnit) : parsedMax.num;
      const unidade = isFahrenheitTemp ? '°C' : rawUnit;
      const hwLabel = nextHardware || categoria;

      sensorSeq += 1;
      empty.allSensors.push({
        id: sensorId || `lhm-${sensorSeq}`,
        hardware: hwLabel,
        categoria,
        tipo,
        nome: text,
        valor_atual: normVal,
        valor_min: normMin,
        valor_max: normMax,
        unidade,
      });

      const val = normVal;
      if (val !== null) {
        if (categoria === 'CPU') {
          if (tipo === 'Load') {
            if (/\bcpu\s+total\b|\btotal\b/.test(lower)) {
              empty.cpuTotalLoad = round1(val);
            } else {
              const coreIdx = extractCoreIndex(text);
              if (coreIdx !== null) {
                const c = ensureCore(coreIdx, `Core #${coreIdx + 1}`);
                c.load_pct = c.load_pct === null ? round1(val) : round1((c.load_pct + val) / 2);
              }
            }
          } else if (tipo === 'Temperature' && val >= 5 && val <= 125) {
            if (/\bpackage\b/.test(lower)) {
              empty.cpuPackageTemp = round1(val);
            } else if (/(tctl|tdie|ccd1)/.test(lower)) {
              if (cpuTctlTemp === null) cpuTctlTemp = round1(val);
            } else {
              const coreIdx = extractCoreIndex(text);
              if (coreIdx !== null) {
                const c = ensureCore(coreIdx, `Core #${coreIdx + 1}`);
                c.temp_c = round1(val);
              }
            }
          } else if (tipo === 'Clock' && val > 100 && !lower.includes('effective') && !lower.includes('bus')) {
            const mhz = unidade.toLowerCase() === 'ghz' ? round1(val * 1000) : Math.round(val);
            if (lower.includes('average')) {
              cpuAverageClockMhz = mhz;
            } else {
              const coreIdx = extractCoreIndex(text);
              if (coreIdx !== null) {
                const c = ensureCore(coreIdx, `Core #${coreIdx + 1}`);
                c.clock_mhz = mhz;
                cpuClockSamples.push(mhz);
              } else {
                cpuClockSamples.push(mhz);
              }
            }
          } else if (tipo === 'Power') {
            if (/\bpackage\b/.test(lower) || empty.cpuPowerW === null) {
              empty.cpuPowerW = round1(val);
            }
          }
        } else if (categoria === 'RAM') {
          const isVirtual = lower.includes('virtual') || hwLabel.toLowerCase().includes('virtual');
          if (tipo === 'Load') {
            if (isVirtual) empty.virtualPercent = round1(val);
            else if (lower.includes('memory') || empty.ramPercent === null) empty.ramPercent = round1(val);
          } else if (tipo === 'Data') {
            const bytes = toBytes(val, unidade);
            if (bytes !== null) {
              if (isVirtual) {
                if (lower.includes('used')) empty.virtualUsedBytes = bytes;
                else if (lower.includes('avail') || lower.includes('free')) empty.virtualFreeBytes = bytes;
              } else {
                if (lower.includes('used')) empty.ramUsedBytes = bytes;
                else if (lower.includes('avail') || lower.includes('free')) empty.ramFreeBytes = bytes;
              }
            }
          }
        } else if (categoria === 'GPU') {
          const gpu = ensureGpu(hwLabel);
          if (tipo === 'Temperature' && val >= 5 && val <= 130) {
            if (lower.includes('core') || gpu.temp_c === null) {
              gpu.temp_c = round1(val);
            }
          } else if (tipo === 'Load') {
            if (lower.includes('gpu core') || lower.includes('d3d 3d') || (lower === 'core' && gpu.load_pct === null)) {
              gpu.load_pct = round1(val);
            } else if (lower.includes('memory') && gpu.vram_percent === null) {
              gpu.vram_percent = round1(val);
            }
          } else if (tipo === 'Data') {
            const bytes = toBytes(val, unidade || 'MB');
            if (bytes !== null) {
              if (lower.includes('memory used') || lower.includes('d3d dedicated memory used')) {
                gpu.vram_used_bytes = bytes;
              } else if (lower.includes('memory total')) {
                gpu.vram_total_bytes = bytes;
              }
            }
          } else if (tipo === 'Clock' && val > 50) {
            const mhz = unidade.toLowerCase() === 'ghz' ? Math.round(val * 1000) : Math.round(val);
            if (lower.includes('core')) gpu.core_clock_mhz = mhz;
            else if (lower.includes('memory')) gpu.memory_clock_mhz = mhz;
          } else if (tipo === 'Fan') {
            gpu.fan_rpm = Math.round(val);
          } else if (tipo === 'Control' && lower.includes('fan')) {
            gpu.fan_pct = round1(val);
          } else if (tipo === 'Power') {
            if (lower.includes('package') || lower.includes('board') || gpu.power_w === null) {
              gpu.power_w = round1(val);
            }
          }
        } else if (categoria === 'Disco') {
          const disk = ensureDisk(hwLabel);
          if (tipo === 'Temperature' && val >= 5 && val <= 115) {
            if (disk.temp_c === null || lower === 'temperature' || lower.includes('composite')) {
              disk.temp_c = round1(val);
            }
            empty.diskTempsC.push(round1(val));
          } else if (tipo === 'Level') {
            if (
              lower.includes('remaining life') ||
              lower.includes('available spare') ||
              lower.includes('health') ||
              lower.includes('life')
            ) {
              if (disk.health_pct === null || lower.includes('remaining life')) {
                disk.health_pct = round1(val);
              }
            }
          } else if (tipo === 'Load') {
            if (lower.includes('used space')) {
              disk.used_percent = round1(val);
            } else if (lower.includes('total activity')) {
              disk.activity_pct = round1(val);
            }
          } else if (tipo === 'Throughput') {
            const mbps = toMBPerSec(val, unidade);
            if (mbps !== null) {
              if (lower.includes('read')) disk.read_mbps = mbps;
              else if (lower.includes('write')) disk.write_mbps = mbps;
            }
          }
        } else if (categoria === 'Placa-mãe') {
          if (tipo === 'Temperature' && val >= 5 && val <= 125) {
            empty.motherboard.temperatures.push({
              name: text,
              value_c: round1(val),
              min_c: normMin !== null ? round1(normMin) : null,
              max_c: normMax !== null ? round1(normMax) : null,
            });
          } else if (tipo === 'Fan') {
            const existing = moboFanMap.get(text) ?? { name: text, rpm: null, pwm_pct: null };
            existing.rpm = Math.round(val);
            moboFanMap.set(text, existing);
          } else if (tipo === 'Control' && lower.includes('fan')) {
            const existing = moboFanMap.get(text) ?? { name: text, rpm: null, pwm_pct: null };
            existing.pwm_pct = round1(val);
            moboFanMap.set(text, existing);
          } else if (tipo === 'Voltage' && val >= 0 && val <= 30) {
            empty.motherboard.voltages.push({
              name: text,
              value_v: Number(val.toFixed(3)),
              min_v: parsedMin.num !== null ? Number(parsedMin.num.toFixed(3)) : null,
              max_v: parsedMax.num !== null ? Number(parsedMax.num.toFixed(3)) : null,
            });
          }
        } else if (categoria === 'Rede') {
          const entry = empty.nicRates.get(hwLabel) ?? {
            rx_mbps: 0,
            tx_mbps: 0,
            total_rx_bytes: null,
            total_tx_bytes: null,
          };
          if (tipo === 'Throughput') {
            const mbps = toMbps(val, unidade);
            if (mbps !== null) {
              if (lower.includes('download') || lower.includes('receive')) entry.rx_mbps = mbps;
              else if (lower.includes('upload') || lower.includes('sent') || lower.includes('transmit')) {
                entry.tx_mbps = mbps;
              }
            }
          } else if (tipo === 'Data') {
            const bytes = toBytes(val, unidade);
            if (bytes !== null) {
              if (lower.includes('downloaded')) entry.total_rx_bytes = bytes;
              else if (lower.includes('uploaded')) entry.total_tx_bytes = bytes;
            }
          }
          empty.nicRates.set(hwLabel, entry);
        } else if (categoria === 'Bateria') {
          if (!empty.battery) {
            empty.battery = { present: true, status: 'Detectada' };
          }
          if (tipo === 'Level') {
            if (lower.includes('charge')) empty.battery.percent = round1(val);
            else if (lower.includes('degradation') || lower.includes('wear')) {
              empty.battery.wear_level_pct = round1(val);
            }
          } else if (tipo === 'Voltage') {
            empty.battery.voltage_v = round2(val);
          } else if (tipo === 'Power') {
            empty.battery.charge_rate_w = round1(val);
          }
        }
      }
    }

    for (const child of children) {
      walk(child, {
        depth: ctx.depth + 1,
        hardwareName: nextHardware,
        hardwareImg: nextImg,
        category: nextCategory,
        groupName: nextGroup,
      });
    }
  }

  walk(tree as LhmRawNode, {
    depth: 0,
    hardwareName: '',
    hardwareImg: '',
    category: null,
    groupName: '',
  });

  if (empty.cpuPackageTemp === null) {
    if (cpuTctlTemp !== null) {
      empty.cpuPackageTemp = cpuTctlTemp;
    } else {
      const coreTemps = Array.from(empty.cpuCores.values())
        .map((c) => c.temp_c)
        .filter((v): v is number => v !== null);
      if (coreTemps.length > 0) {
        empty.cpuPackageTemp = round1(coreTemps.reduce((a, b) => a + b, 0) / coreTemps.length);
      } else {
        // Fallback para sensor "CPU" na placa-mãe (ex.: Gigabyte ITE SuperIO)
        const moboCpuTemp = empty.motherboard.temperatures.find((t) => /^cpu(\s|$)/i.test(t.name.trim()));
        if (moboCpuTemp) {
          empty.cpuPackageTemp = moboCpuTemp.value_c;
        }
      }
    }
  }

  if (cpuAverageClockMhz !== null) {
    empty.cpuClockMhz = cpuAverageClockMhz;
    empty.cpuMaxClockMhz =
      cpuClockSamples.length > 0 ? Math.max(cpuAverageClockMhz, ...cpuClockSamples) : cpuAverageClockMhz;
  } else if (cpuClockSamples.length > 0) {
    empty.cpuClockMhz = Math.round(
      cpuClockSamples.reduce((a, b) => a + b, 0) / cpuClockSamples.length,
    );
    empty.cpuMaxClockMhz = Math.max(...cpuClockSamples);
  }

  empty.gpus = Array.from(gpuMap.values()).map((g) => {
    if (
      g.vram_percent === null &&
      g.vram_used_bytes !== null &&
      g.vram_total_bytes !== null &&
      g.vram_total_bytes > 0
    ) {
      g.vram_percent = round1((g.vram_used_bytes / g.vram_total_bytes) * 100);
    }
    return g;
  });

  empty.physicalDisks = Array.from(diskMap.values());
  empty.motherboard.fans = Array.from(moboFanMap.values());
  empty.active = empty.allSensors.length > 0;
  empty.sourceDetail = empty.active ? 'LibreHardwareMonitor (HTTP JSON)' : '';
  return empty;
}

function getConfiguredLhmPort(): number {
  const port = Number(process.env.LHM_PORT || 8085);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 8085;
}

async function queryLhmFullHttp(timeoutMs = 1500): Promise<ParsedLhmFullResult> {
  const res = await fetchLhmRawJsonAuto(timeoutMs);
  if (!res) return parseFullLhmSnapshot(null);
  const parsed = parseFullLhmSnapshot(res.data);
  if (parsed.active) {
    parsed.sourceDetail = `LibreHardwareMonitor (${res.url.replace(/^http:\/\//, '').replace(/\/data\.json$/, '')})`;
  }
  return parsed;
}

function sampleOsCpuPerCore(): { totalLoadPct: number; cores: CpuCoreMetric[] } {
  const cpus = os.cpus();
  const currentTicks: CpuTickSnapshot[] = cpus.map((c) => {
    const t = c.times;
    const total = t.user + t.nice + t.sys + t.idle + t.irq;
    return { idle: t.idle, total };
  });

  if (!previousCoreTicks || previousCoreTicks.length !== currentTicks.length) {
    previousCoreTicks = currentTicks;
    // First sample: compute cumulative ratio from boot as initial reasonable estimate
    const cores: CpuCoreMetric[] = cpus.map((c, idx) => {
      const snap = currentTicks[idx];
      const pct = snap.total > 0 ? round1(((snap.total - snap.idle) / snap.total) * 100) : 0;
      return {
        index: idx,
        name: `Core #${idx + 1}`,
        load_pct: Math.min(100, Math.max(0, pct)),
        temp_c: null,
        clock_mhz: c.speed || null,
      };
    });
    const avg =
      cores.length > 0
        ? round1(cores.reduce((acc, c) => acc + (c.load_pct ?? 0), 0) / cores.length)
        : 0;
    return { totalLoadPct: avg, cores };
  }

  let totalDeltaIdle = 0;
  let totalDeltaAll = 0;
  const cores: CpuCoreMetric[] = cpus.map((c, idx) => {
    const prev = previousCoreTicks![idx];
    const curr = currentTicks[idx];
    const dIdle = Math.max(0, curr.idle - prev.idle);
    const dTotal = Math.max(0, curr.total - prev.total);
    totalDeltaIdle += dIdle;
    totalDeltaAll += dTotal;
    const pct = dTotal > 0 ? round1(((dTotal - dIdle) / dTotal) * 100) : 0;
    return {
      index: idx,
      name: `Core #${idx + 1}`,
      load_pct: Math.min(100, Math.max(0, pct)),
      temp_c: null,
      clock_mhz: c.speed || null,
    };
  });

  previousCoreTicks = currentTicks;
  const totalLoadPct =
    totalDeltaAll > 0
      ? Math.min(100, Math.max(0, round1(((totalDeltaAll - totalDeltaIdle) / totalDeltaAll) * 100)))
      : 0;

  return { totalLoadPct, cores };
}

async function fetchStaticWindowsInfo(): Promise<StaticWindowsInfo> {
  if (staticWinCache && Date.now() - staticWinCache.fetchedAt < STATIC_HW_TTL_MS) {
    return staticWinCache;
  }

  const fallback: StaticWindowsInfo = {
    fetchedAt: Date.now(),
    osCaption: `Windows ${os.release()}`,
    cpuModel: os.cpus()[0]?.model?.trim() || 'CPU Local',
    coresPhysical: null,
    maxClockMhz: os.cpus()[0]?.speed || null,
    ramSpeedMhz: null,
    ramModulesCount: null,
    ramModulesSummary: null,
    motherboardModel: null,
    motherboardManufacturer: null,
    gpus: [],
  };

  if (process.platform !== 'win32') {
    staticWinCache = fallback;
    return fallback;
  }

  const psScript = [
    '$out = @{}',
    'try { $osInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue | Select-Object -First 1; if ($osInfo) { $out.osCaption = [string]$osInfo.Caption } } catch {}',
    'try { $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cpu) { $out.cpuModel = ([string]$cpu.Name).Trim(); $out.coresPhysical = [int]$cpu.NumberOfCores; $out.maxClockMhz = [int]$cpu.MaxClockSpeed } } catch {}',
    'try { $mems = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction SilentlyContinue); if ($mems.Count -gt 0) { $out.ramModulesCount = $mems.Count; $spd = ($mems | Where-Object { $_.ConfiguredClockSpeed -gt 0 } | Select-Object -First 1).ConfiguredClockSpeed; if (-not $spd) { $spd = ($mems | Select-Object -First 1).Speed }; $out.ramSpeedMhz = if ($spd) { [int]$spd } else { $null }; $capGb = [math]::Round((($mems | Measure-Object -Property Capacity -Sum).Sum / 1GB), 0); $out.ramModulesSummary = "$($mems.Count)x módulo(s) · $capGb GB" + $(if ($spd) { " @ $spd MHz" } else { "" }) } } catch {}',
    'try { $bb = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1; if ($bb) { $out.motherboardManufacturer = ([string]$bb.Manufacturer).Trim(); $out.motherboardModel = ([string]$bb.Product).Trim() } } catch {}',
    'try { $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { @{ name = ([string]$_.Name).Trim(); vramBytes = if ($_.AdapterRAM -and [double]$_.AdapterRAM -gt 0) { [int64]$_.AdapterRAM } else { $null } } }); $out.gpus = $gpus } catch { $out.gpus = @() }',
    '$out | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ');

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 5000, windowsHide: true },
    );
    const trimmed = stdout.trim();
    if (trimmed) {
      const parsed = JSON.parse(trimmed) as Partial<StaticWindowsInfo>;
      const rawGpus = Array.isArray(parsed.gpus) ? parsed.gpus : parsed.gpus ? [parsed.gpus] : [];
      staticWinCache = {
        fetchedAt: Date.now(),
        osCaption: parsed.osCaption || fallback.osCaption,
        cpuModel: parsed.cpuModel || fallback.cpuModel,
        coresPhysical: typeof parsed.coresPhysical === 'number' ? parsed.coresPhysical : null,
        maxClockMhz: typeof parsed.maxClockMhz === 'number' && parsed.maxClockMhz > 0 ? parsed.maxClockMhz : fallback.maxClockMhz,
        ramSpeedMhz: typeof parsed.ramSpeedMhz === 'number' && parsed.ramSpeedMhz > 0 ? parsed.ramSpeedMhz : null,
        ramModulesCount: typeof parsed.ramModulesCount === 'number' ? parsed.ramModulesCount : null,
        ramModulesSummary: typeof parsed.ramModulesSummary === 'string' ? parsed.ramModulesSummary : null,
        motherboardModel: parsed.motherboardModel || null,
        motherboardManufacturer: parsed.motherboardManufacturer || null,
        gpus: rawGpus.filter((g) => g && typeof g.name === 'string' && g.name.length > 0),
      };
      return staticWinCache;
    }
  } catch {
    // ignore WMI static timeout
  }

  staticWinCache = fallback;
  return fallback;
}

async function fetchDynamicWindowsInfo(needLhmWmi: boolean): Promise<DynamicWindowsInfo> {
  const empty: DynamicWindowsInfo = {
    cpuClockMhz: null,
    virtualTotalBytes: null,
    virtualFreeBytes: null,
    virtualUsedBytes: null,
    partitions: [],
    physicalDiskIo: [],
    nicPerf: [],
    battery: null,
    cpuTempFallbackC: null,
    lhmWmiSensors: [],
  };

  if (process.platform !== 'win32') return empty;

  const lhmWmiSnippet = needLhmWmi
    ? 'try { $hwMap = @{}; Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Hardware -ErrorAction SilentlyContinue | ForEach-Object { $hwMap[[string]$_.Identifier] = @{ name = [string]$_.Name; type = [string]$_.HardwareType } }; $lhmS = @(Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor -ErrorAction SilentlyContinue | ForEach-Object { $parent = $hwMap[[string]$_.Parent]; @{ hardware = if ($parent) { $parent.name } else { "Hardware" }; hardwareType = if ($parent) { $parent.type } else { "" }; name = [string]$_.Name; sensorType = [string]$_.SensorType; identifier = [string]$_.Identifier; value = if ($null -ne $_.Value) { [math]::Round([double]$_.Value, 2) } else { $null }; min = if ($null -ne $_.Min) { [math]::Round([double]$_.Min, 2) } else { $null }; max = if ($null -ne $_.Max) { [math]::Round([double]$_.Max, 2) } else { $null } } }); $out.lhmWmiSensors = $lhmS } catch { $out.lhmWmiSensors = @() }'
    : '$out.lhmWmiSensors = @()';

  const psScript = [
    '$out = @{}',
    'try { $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1; if ($cpu -and $cpu.CurrentClockSpeed) { $out.cpuClockMhz = [int]$cpu.CurrentClockSpeed } } catch {}',
    'try { $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue | Select-Object -First 1; if ($os) { $vt = [int64]$os.TotalVirtualMemorySize * 1024; $vf = [int64]$os.FreeVirtualMemory * 1024; $out.virtualTotalBytes = $vt; $out.virtualFreeBytes = $vf; $out.virtualUsedBytes = [math]::Max([int64]0, [int64]($vt - $vf)) } } catch {}',
    'try { $disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Size -and [double]$_.Size -gt 0) { $tot = [int64]$_.Size; $free = [int64]$_.FreeSpace; $used = [math]::Max([int64]0, [int64]($tot - $free)); @{ mount = [string]$_.DeviceID; fstype = [string]$_.FileSystem; used_bytes = $used; free_bytes = $free; total_bytes = $tot; percent = [math]::Round(($used / [double]$tot) * 100.0, 1) } } }); $out.partitions = $disks } catch { $out.partitions = @() }',
    'try { $pio = @(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne "_Total" } | ForEach-Object { @{ name = [string]$_.Name; read_mbps = [math]::Round(([double]$_.DiskReadBytesPersec) / 1MB, 2); write_mbps = [math]::Round(([double]$_.DiskWriteBytesPersec) / 1MB, 2); activity_pct = [math]::Round([math]::Min(100, [double]$_.PercentDiskTime), 1) } }); $out.physicalDiskIo = $pio } catch { $out.physicalDiskIo = @() }',
    'try { $nics = @(Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue | ForEach-Object { @{ name = [string]$_.Name; rx_mbps = [math]::Round(([double]$_.BytesReceivedPersec * 8) / 1000000, 2); tx_mbps = [math]::Round(([double]$_.BytesSentPersec * 8) / 1000000, 2); link_speed_mbps = if ($_.CurrentBandwidth -and [double]$_.CurrentBandwidth -gt 0) { [math]::Round([double]$_.CurrentBandwidth / 1000000, 0) } else { $null } } }); $out.nicPerf = $nics } catch { $out.nicPerf = @() }',
    'try { $bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; if ($bat) { $stMap = @{ 1="Descarregando"; 2="Conectada (AC)"; 3="Carga Completa"; 4="Bateria Baixa"; 5="Crítica"; 6="Carregando"; 7="Carregando (Alta)"; 8="Carregando (Baixa)"; 9="Carregando (Crítica)" }; $st = $stMap[[int]$bat.BatteryStatus]; if (-not $st) { $st = "Conectada" }; $rt = if ($bat.EstimatedRunTime -and [int]$bat.EstimatedRunTime -lt 700000) { [int]$bat.EstimatedRunTime } else { $null }; $out.battery = @{ present = $true; status = $st; percent = if ($null -ne $bat.EstimatedChargeRemaining) { [double]$bat.EstimatedChargeRemaining } else { $null }; estimated_minutes = $rt; voltage_v = if ($bat.DesignVoltage) { [math]::Round([double]$bat.DesignVoltage / 1000.0, 2) } else { $null }; charge_rate_w = $null; wear_level_pct = $null } } } catch {}',
    'try { $tz = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1; if ($tz -and $tz.CurrentTemperature) { $tc = ([double]$tz.CurrentTemperature / 10.0) - 273.15; if ($tc -ge 5 -and $tc -le 125) { $out.cpuTempFallbackC = [math]::Round($tc, 1) } } } catch {}',
    lhmWmiSnippet,
    '$out | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ');

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 4500, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return empty;
    const parsed = JSON.parse(trimmed) as Partial<DynamicWindowsInfo>;
    const asArray = <T>(v: T | T[] | undefined): T[] => (Array.isArray(v) ? v : v ? [v] : []);

    return {
      cpuClockMhz: typeof parsed.cpuClockMhz === 'number' && parsed.cpuClockMhz > 0 ? parsed.cpuClockMhz : null,
      virtualTotalBytes: typeof parsed.virtualTotalBytes === 'number' ? parsed.virtualTotalBytes : null,
      virtualFreeBytes: typeof parsed.virtualFreeBytes === 'number' ? parsed.virtualFreeBytes : null,
      virtualUsedBytes: typeof parsed.virtualUsedBytes === 'number' ? parsed.virtualUsedBytes : null,
      partitions: asArray(parsed.partitions),
      physicalDiskIo: asArray(parsed.physicalDiskIo),
      nicPerf: asArray(parsed.nicPerf),
      battery: parsed.battery ?? null,
      cpuTempFallbackC:
        typeof parsed.cpuTempFallbackC === 'number' && Number.isFinite(parsed.cpuTempFallbackC)
          ? parsed.cpuTempFallbackC
          : null,
      lhmWmiSensors: asArray(parsed.lhmWmiSensors),
    };
  } catch {
    return empty;
  }
}

function buildLhmResultFromWmi(
  sensors: DynamicWindowsInfo['lhmWmiSensors'],
): ParsedLhmFullResult {
  if (sensors.length === 0) return parseFullLhmSnapshot(null);

  // Build synthetic LHM tree grouped by hardware -> sensorType -> leaf sensor
  const byHw = new Map<string, Map<string, LhmRawNode[]>>();
  for (const s of sensors) {
    const hwKey = s.hardware || 'Hardware';
    let byType = byHw.get(hwKey);
    if (!byType) {
      byType = new Map();
      byHw.set(hwKey, byType);
    }
    const groupKey = `${s.sensorType}s`;
    const list = byType.get(groupKey) ?? [];
    list.push({
      Text: s.name,
      Type: s.sensorType,
      SensorId: s.identifier,
      Value: s.value ?? undefined,
      Min: s.min ?? undefined,
      Max: s.max ?? undefined,
    });
    byType.set(groupKey, list);
  }

  const hwChildren: LhmRawNode[] = [];
  for (const [hwName, groups] of byHw.entries()) {
    const groupNodes: LhmRawNode[] = [];
    for (const [groupName, leaves] of groups.entries()) {
      groupNodes.push({ Text: groupName, Children: leaves });
    }
    hwChildren.push({ Text: hwName, Children: groupNodes });
  }

  const res = parseFullLhmSnapshot({
    Text: 'Sensor',
    Children: [{ Text: os.hostname(), ImageURL: 'images_icon/computer.png', Children: hwChildren }],
  });
  if (res.active) {
    res.sourceDetail = 'LibreHardwareMonitor (WMI root\\LibreHardwareMonitor)';
  }
  return res;
}

function readLinuxSwapAndTemp(): {
  swapTotal: number | null;
  swapFree: number | null;
  swapUsed: number | null;
  cpuTempC: number | null;
} {
  let swapTotal: number | null = null;
  let swapFree: number | null = null;
  let cpuTempC: number | null = null;

  if (process.platform === 'linux') {
    try {
      const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
      const mTot = /SwapTotal:\s+(\d+)\s+kB/.exec(meminfo);
      const mFree = /SwapFree:\s+(\d+)\s+kB/.exec(meminfo);
      if (mTot) swapTotal = Number(mTot[1]) * 1024;
      if (mFree) swapFree = Number(mFree[1]) * 1024;
    } catch {
      // ignore
    }
    try {
      const raw = fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8').trim();
      const n = Number(raw);
      if (Number.isFinite(n) && n > 1000) {
        const c = n / 1000;
        if (c >= 5 && c <= 125) cpuTempC = round1(c);
      }
    } catch {
      // ignore
    }
  }

  const swapUsed =
    swapTotal !== null && swapFree !== null ? Math.max(0, swapTotal - swapFree) : null;
  return { swapTotal, swapFree, swapUsed, cpuTempC };
}

function normalizeNicKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildOsNetworkInterfaces(
  winNicPerf: DynamicWindowsInfo['nicPerf'],
  lhmNicRates: ParsedLhmFullResult['nicRates'],
): { total_rx_mbps: number; total_tx_mbps: number; interfaces: MachineNetworkInterfaceInfo[] } {
  const osNics = os.networkInterfaces();
  const list: MachineNetworkInterfaceInfo[] = [];

  const perfByKey = new Map<string, DynamicWindowsInfo['nicPerf'][number]>();
  for (const p of winNicPerf) {
    perfByKey.set(normalizeNicKey(p.name), p);
  }
  const lhmByKey = new Map<string, { rx_mbps: number; tx_mbps: number; total_rx_bytes: number | null; total_tx_bytes: number | null }>();
  for (const [k, v] of lhmNicRates.entries()) {
    lhmByKey.set(normalizeNicKey(k), v);
  }

  const matchedPerfKeys = new Set<string>();

  for (const [name, addrs] of Object.entries(osNics)) {
    if (!addrs || addrs.length === 0) continue;
    const ipv4 = addrs.find((a) => a.family === 'IPv4' && !a.internal);
    if (!ipv4) continue;
    const key = normalizeNicKey(name);

    let rxMbps = 0;
    let txMbps = 0;
    let linkSpeed: number | null = null;
    let totalRx: number | null = null;
    let totalTx: number | null = null;

    // Match LHM NIC rates
    const lhmExact = lhmByKey.get(key);
    if (lhmExact) {
      rxMbps = lhmExact.rx_mbps;
      txMbps = lhmExact.tx_mbps;
      totalRx = lhmExact.total_rx_bytes;
      totalTx = lhmExact.total_tx_bytes;
    }

    // Match Windows Perf counters (often use adapter description rather than alias)
    const exactPerf = perfByKey.get(key);
    if (exactPerf) {
      matchedPerfKeys.add(key);
      if (rxMbps === 0) rxMbps = exactPerf.rx_mbps;
      if (txMbps === 0) txMbps = exactPerf.tx_mbps;
      linkSpeed = exactPerf.link_speed_mbps;
    }

    list.push({
      name,
      ip: ipv4.address,
      mac: ipv4.mac && ipv4.mac !== '00:00:00:00:00:00' ? ipv4.mac.toUpperCase() : null,
      link_speed_mbps: linkSpeed,
      rx_mbps: round2(rxMbps),
      tx_mbps: round2(txMbps),
      total_rx_bytes: totalRx,
      total_tx_bytes: totalTx,
      status: 'up',
    });
  }

  // If Windows Perf counters had active adapters whose names didn't match OS alias (common on Windows:
  // "Ethernet" vs "Realtek PCIe GbE Family Controller"), associate the top active perf counter
  const unmatchedPerf = winNicPerf.filter(
    (p) => !matchedPerfKeys.has(normalizeNicKey(p.name)) && (p.link_speed_mbps ?? 0) > 0,
  );
  if (unmatchedPerf.length > 0 && list.length > 0) {
    let idx = 0;
    for (const nic of list) {
      if (nic.link_speed_mbps === null && idx < unmatchedPerf.length) {
        const p = unmatchedPerf[idx++];
        nic.link_speed_mbps = p.link_speed_mbps;
        if (nic.rx_mbps === 0) nic.rx_mbps = round2(p.rx_mbps);
        if (nic.tx_mbps === 0) nic.tx_mbps = round2(p.tx_mbps);
      }
    }
  }

  const totalRx = round2(list.reduce((acc, n) => acc + n.rx_mbps, 0));
  const totalTx = round2(list.reduce((acc, n) => acc + n.tx_mbps, 0));
  return { total_rx_mbps: totalRx, total_tx_mbps: totalTx, interfaces: list };
}

function buildFallbackSensors(snapshot: Omit<MachineHardwareSnapshot, 'all_sensors' | 'history'>): HardwareSensorItem[] {
  const sensors: HardwareSensorItem[] = [];
  const push = (
    id: string,
    hardware: string,
    categoria: HardwareSensorCategory,
    tipo: HardwareSensorType,
    nome: string,
    valor: number | null,
    unidade: string,
  ) => {
    if (valor === null || !Number.isFinite(valor)) return;
    const bounds = trackObservedBounds(id, valor);
    sensors.push({
      id,
      hardware,
      categoria,
      tipo,
      nome,
      valor_atual: round2(valor),
      valor_min: bounds.min !== null ? round2(bounds.min) : null,
      valor_max: bounds.max !== null ? round2(bounds.max) : null,
      unidade,
    });
  };

  // CPU
  push('os-cpu-total', snapshot.cpu.model, 'CPU', 'Load', 'CPU Total', snapshot.cpu.total_load_pct, '%');
  push('os-cpu-temp', snapshot.cpu.model, 'CPU', 'Temperature', 'CPU Package', snapshot.cpu.temp_c, '°C');
  push('os-cpu-clock', snapshot.cpu.model, 'CPU', 'Clock', 'CPU Clock', snapshot.cpu.clock_mhz, 'MHz');
  push('os-cpu-power', snapshot.cpu.model, 'CPU', 'Power', 'CPU Package Power', snapshot.cpu.power_w, 'W');
  for (const core of snapshot.cpu.cores) {
    push(`os-cpu-core-load-${core.index}`, snapshot.cpu.model, 'CPU', 'Load', core.name, core.load_pct, '%');
    push(`os-cpu-core-temp-${core.index}`, snapshot.cpu.model, 'CPU', 'Temperature', `${core.name} Temp`, core.temp_c, '°C');
    push(`os-cpu-core-clock-${core.index}`, snapshot.cpu.model, 'CPU', 'Clock', `${core.name} Clock`, core.clock_mhz, 'MHz');
  }

  // RAM & Virtual Memory
  push('os-ram-pct', 'Memória RAM', 'RAM', 'Load', 'RAM Ocupada (%)', snapshot.memory.ram_percent, '%');
  push(
    'os-ram-used',
    'Memória RAM',
    'RAM',
    'Data',
    'RAM Usada',
    round2(snapshot.memory.ram_used_bytes / 1024 ** 3),
    'GB',
  );
  push(
    'os-ram-free',
    'Memória RAM',
    'RAM',
    'Data',
    'RAM Livre',
    round2(snapshot.memory.ram_free_bytes / 1024 ** 3),
    'GB',
  );
  if (snapshot.memory.virtual_percent !== null) {
    push('os-virt-pct', 'Memória Virtual', 'RAM', 'Load', 'Memória Virtual (%)', snapshot.memory.virtual_percent, '%');
  }
  if (snapshot.memory.virtual_used_bytes !== null) {
    push(
      'os-virt-used',
      'Memória Virtual',
      'RAM',
      'Data',
      'Memória Virtual Usada',
      round2(snapshot.memory.virtual_used_bytes / 1024 ** 3),
      'GB',
    );
  }

  // GPUs
  snapshot.gpus.forEach((gpu, idx) => {
    push(`os-gpu-load-${idx}`, gpu.name, 'GPU', 'Load', 'GPU Core', gpu.load_pct, '%');
    push(`os-gpu-temp-${idx}`, gpu.name, 'GPU', 'Temperature', 'GPU Temperature', gpu.temp_c, '°C');
    if (gpu.vram_total_bytes !== null) {
      push(`os-gpu-vram-tot-${idx}`, gpu.name, 'GPU', 'Data', 'VRAM Total', round2(gpu.vram_total_bytes / 1024 ** 3), 'GB');
    }
    if (gpu.vram_used_bytes !== null) {
      push(`os-gpu-vram-used-${idx}`, gpu.name, 'GPU', 'Data', 'VRAM Usada', round2(gpu.vram_used_bytes / 1024 ** 3), 'GB');
    }
  });

  // Disks
  for (const part of snapshot.disks.partitions) {
    push(`os-disk-pct-${part.mount}`, `Disco ${part.mount}`, 'Disco', 'Load', `Espaço Usado (${part.mount})`, part.percent, '%');
    push(
      `os-disk-free-${part.mount}`,
      `Disco ${part.mount}`,
      'Disco',
      'Data',
      `Espaço Livre (${part.mount})`,
      round2(part.free_bytes / 1024 ** 3),
      'GB',
    );
    push(`os-disk-temp-${part.mount}`, `Disco ${part.mount}`, 'Disco', 'Temperature', `Temperatura (${part.mount})`, part.temp_c ?? null, '°C');
  }
  snapshot.disks.physical.forEach((d, idx) => {
    push(`os-pdisk-read-${idx}`, d.name, 'Disco', 'Throughput', 'Leitura Disco', d.read_mbps, 'MB/s');
    push(`os-pdisk-write-${idx}`, d.name, 'Disco', 'Throughput', 'Escrita Disco', d.write_mbps, 'MB/s');
    push(`os-pdisk-act-${idx}`, d.name, 'Disco', 'Load', 'Atividade Disco', d.activity_pct, '%');
    push(`os-pdisk-health-${idx}`, d.name, 'Disco', 'Level', 'Saúde SMART', d.health_pct, '%');
  });

  // Network
  snapshot.network.interfaces.forEach((nic, idx) => {
    push(`os-nic-rx-${idx}`, nic.name, 'Rede', 'Throughput', 'Download (Rx)', nic.rx_mbps, 'Mbps');
    push(`os-nic-tx-${idx}`, nic.name, 'Rede', 'Throughput', 'Upload (Tx)', nic.tx_mbps, 'Mbps');
  });

  // Battery
  if (snapshot.battery.present) {
    push('os-bat-pct', 'Bateria', 'Bateria', 'Level', 'Nível de Carga', snapshot.battery.percent, '%');
    push('os-bat-volt', 'Bateria', 'Bateria', 'Voltage', 'Tensão da Bateria', snapshot.battery.voltage_v, 'V');
  }

  return sensors;
}

export function pushMachineHistoryPoint(
  buffer: MachineHardwareHistoryPoint[],
  point: MachineHardwareHistoryPoint,
  limit = HISTORY_LIMIT,
): void {
  buffer.push(point);
  while (buffer.length > limit) {
    buffer.shift();
  }
}

async function collectLocalMachineHardware(): Promise<MachineHardwareSnapshot> {
  const lhmPort = getConfiguredLhmPort();
  const [lhmHttp, staticWin, osCpu] = await Promise.all([
    queryLhmFullHttp(1500),
    fetchStaticWindowsInfo(),
    Promise.resolve(sampleOsCpuPerCore()),
  ]);

  const dynWin = await fetchDynamicWindowsInfo(!lhmHttp.active);
  const lhm = lhmHttp.active ? lhmHttp : buildLhmResultFromWmi(dynWin.lhmWmiSensors);
  const linuxExtras = readLinuxSwapAndTemp();

  // 1. CPU + Núcleos
  const cores: CpuCoreMetric[] = osCpu.cores.map((osCore) => {
    const lhmCore = lhm.cpuCores.get(osCore.index);
    return {
      index: osCore.index,
      name: lhmCore?.name || osCore.name,
      load_pct: lhmCore?.load_pct ?? osCore.load_pct,
      temp_c: lhmCore?.temp_c ?? osCore.temp_c,
      clock_mhz: lhmCore?.clock_mhz ?? dynWin.cpuClockMhz ?? osCore.clock_mhz,
    };
  });

  const cpu: MachineCpuInfo = {
    model: lhm.cpuModel || staticWin.cpuModel || os.cpus()[0]?.model?.trim() || 'CPU Local',
    cores_logical: os.cpus().length,
    cores_physical: staticWin.coresPhysical,
    total_load_pct: lhm.cpuTotalLoad ?? osCpu.totalLoadPct,
    temp_c: lhm.cpuPackageTemp ?? dynWin.cpuTempFallbackC ?? linuxExtras.cpuTempC,
    clock_mhz: lhm.cpuClockMhz ?? dynWin.cpuClockMhz ?? os.cpus()[0]?.speed ?? null,
    max_clock_mhz: lhm.cpuMaxClockMhz ?? staticWin.maxClockMhz ?? null,
    power_w: lhm.cpuPowerW,
    cores,
  };

  // 2. RAM / Memória Virtual
  const ramTotal = os.totalmem();
  const ramFree = os.freemem();
  const ramUsed = Math.max(0, ramTotal - ramFree);
  const ramPct = ramTotal > 0 ? round1((ramUsed / ramTotal) * 100) : 0;

  const virtTotal =
    lhm.virtualUsedBytes !== null && lhm.virtualFreeBytes !== null
      ? lhm.virtualUsedBytes + lhm.virtualFreeBytes
      : dynWin.virtualTotalBytes ?? linuxExtras.swapTotal;
  const virtUsed = lhm.virtualUsedBytes ?? dynWin.virtualUsedBytes ?? linuxExtras.swapUsed;
  const virtFree = lhm.virtualFreeBytes ?? dynWin.virtualFreeBytes ?? linuxExtras.swapFree;
  const virtPct =
    lhm.virtualPercent ??
    (virtTotal && virtTotal > 0 && virtUsed !== null ? round1((virtUsed / virtTotal) * 100) : null);

  const memory: MachineMemoryInfo = {
    ram_used_bytes: ramUsed,
    ram_free_bytes: ramFree,
    ram_total_bytes: ramTotal,
    ram_percent: lhm.ramPercent ?? ramPct,
    virtual_used_bytes: virtUsed,
    virtual_free_bytes: virtFree,
    virtual_total_bytes: virtTotal,
    virtual_percent: virtPct,
    speed_mhz: staticWin.ramSpeedMhz,
    modules_count: staticWin.ramModulesCount,
    modules_summary: staticWin.ramModulesSummary,
  };

  // 3. GPUs / VRAM
  const gpus: MachineGpuInfo[] =
    lhm.gpus.length > 0
      ? lhm.gpus
      : staticWin.gpus.map((g) => ({
          name: g.name,
          load_pct: null,
          temp_c: null,
          vram_used_bytes: null,
          vram_total_bytes: g.vramBytes,
          vram_percent: null,
          core_clock_mhz: null,
          memory_clock_mhz: null,
          fan_rpm: null,
          fan_pct: null,
          power_w: null,
        }));

  // 4. Discos / SMART
  const partitionsWithTemp: DiskPartitionMetric[] = dynWin.partitions.map((p, idx) => ({
    ...p,
    temp_c: idx < lhm.diskTempsC.length ? lhm.diskTempsC[idx] : p.temp_c ?? null,
  }));
  const consolidated = consolidateDiskMetrics(partitionsWithTemp);

  const physicalDisks: MachinePhysicalDiskInfo[] =
    lhm.physicalDisks.length > 0
      ? lhm.physicalDisks.map((d, idx) => {
          const io = dynWin.physicalDiskIo[idx];
          return {
            ...d,
            read_mbps: d.read_mbps ?? io?.read_mbps ?? null,
            write_mbps: d.write_mbps ?? io?.write_mbps ?? null,
            activity_pct: d.activity_pct ?? io?.activity_pct ?? null,
          };
        })
      : dynWin.physicalDiskIo.map((io, idx) => ({
          name: `Disco Físico ${io.name}`,
          model: `Unidade ${io.name}`,
          temp_c: idx < lhm.diskTempsC.length ? lhm.diskTempsC[idx] : null,
          health_pct: null,
          read_mbps: io.read_mbps,
          write_mbps: io.write_mbps,
          activity_pct: io.activity_pct,
          used_percent: consolidated.diskPercent,
          size_bytes: null,
        }));

  const totalReadMbps =
    physicalDisks.some((d) => d.read_mbps !== null)
      ? round2(physicalDisks.reduce((acc, d) => acc + (d.read_mbps ?? 0), 0))
      : null;
  const totalWriteMbps =
    physicalDisks.some((d) => d.write_mbps !== null)
      ? round2(physicalDisks.reduce((acc, d) => acc + (d.write_mbps ?? 0), 0))
      : null;

  const disks: MachineDisksInfo = {
    used_bytes: consolidated.diskUsedBytes,
    free_bytes: consolidated.diskFreeBytes,
    total_bytes: consolidated.diskTotalBytes,
    percent: consolidated.diskPercent,
    read_mbps: totalReadMbps,
    write_mbps: totalWriteMbps,
    partitions: consolidated.diskPartitions,
    physical: physicalDisks,
  };

  // 5. Placa-mãe / Fans / Voltagens
  const motherboard: MachineMotherboardInfo = {
    model: lhm.motherboard.model || staticWin.motherboardModel,
    manufacturer: staticWin.motherboardManufacturer,
    chipset: lhm.motherboard.chipset,
    temperatures: lhm.motherboard.temperatures,
    fans: lhm.motherboard.fans,
    voltages: lhm.motherboard.voltages,
  };

  // 6. Rede
  const network = buildOsNetworkInterfaces(dynWin.nicPerf, lhm.nicRates);

  // 7. Bateria
  const battery: MachineBatteryInfo = dynWin.battery
    ? {
        present: true,
        status: lhm.battery?.status || dynWin.battery.status,
        percent: lhm.battery?.percent ?? dynWin.battery.percent,
        estimated_minutes: dynWin.battery.estimated_minutes,
        voltage_v: lhm.battery?.voltage_v ?? dynWin.battery.voltage_v,
        charge_rate_w: lhm.battery?.charge_rate_w ?? dynWin.battery.charge_rate_w,
        wear_level_pct: lhm.battery?.wear_level_pct ?? dynWin.battery.wear_level_pct,
      }
    : lhm.battery?.present
      ? {
          present: true,
          status: lhm.battery.status || 'Conectada',
          percent: lhm.battery.percent ?? null,
          estimated_minutes: null,
          voltage_v: lhm.battery.voltage_v ?? null,
          charge_rate_w: lhm.battery.charge_rate_w ?? null,
          wear_level_pct: lhm.battery.wear_level_pct ?? null,
        }
      : {
          present: false,
          status: 'Ausente',
          percent: null,
          estimated_minutes: null,
          voltage_v: null,
          charge_rate_w: null,
          wear_level_pct: null,
        };

  const now = new Date();
  const basePayload: Omit<MachineHardwareSnapshot, 'all_sensors' | 'history'> = {
    host: {
      hostname: os.hostname(),
      os: staticWin.osCaption || `${os.type()} ${os.release()}`,
      platform: os.platform(),
      arch: os.arch(),
      uptime_sec: Math.round(os.uptime()),
      collected_at: now.toISOString(),
      ativo_id: null,
      ativo_nome: null,
      is_remote: false,
    },
    sensor_source: lhm.active ? 'LibreHardwareMonitor' : 'psutil',
    sensor_source_detail: lhm.active ? lhm.sourceDetail : 'Modo Básico (SO / WMI / psutil)',
    lhm_active: lhm.active,
    lhm_port: lhmPort,
    cpu,
    memory,
    gpus,
    disks,
    motherboard,
    network,
    battery,
  };

  const allSensors = lhm.active ? lhm.allSensors : buildFallbackSensors(basePayload);

  const gpuTemp = gpus.find((g) => g.temp_c !== null)?.temp_c ?? null;
  const diskTemp =
    physicalDisks.find((d) => d.temp_c !== null)?.temp_c ??
    disks.partitions.find((p) => (p.temp_c ?? null) !== null)?.temp_c ??
    null;

  pushMachineHistoryPoint(historyBuffer, {
    timestamp: now.toISOString(),
    label: now.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    cpu_pct: cpu.total_load_pct,
    ram_pct: memory.ram_percent,
    cpu_temp_c: cpu.temp_c,
    gpu_temp_c: gpuTemp,
    disk_temp_c: diskTemp,
    net_rx_mbps: network.total_rx_mbps,
    net_tx_mbps: network.total_tx_mbps,
    disk_read_mbps: disks.read_mbps,
    disk_write_mbps: disks.write_mbps,
  });

  return {
    ...basePayload,
    all_sensors: allSensors,
    history: [...historyBuffer],
  };
}

interface RemoteAssetDbRow {
  id: number;
  name: string;
  ip_address: string;
  mac_address: string | null;
  cpu_usage: number | null;
  memory_usage: number | null;
  temperature_c: number | null;
  network_rx_mbps: number | null;
  network_tx_mbps: number | null;
  disk_percent: number | null;
  disk_used_bytes: number | null;
  disk_free_bytes: number | null;
  disk_total_bytes: number | null;
  disk_partitions_json: string | null;
  telemetry_source_hw: string | null;
  last_checked_at: string | null;
}

function buildRemoteAssetHardwareSnapshot(asset: RemoteAssetDbRow): MachineHardwareSnapshot {
  let partitions: DiskPartitionMetric[] = [];
  if (asset.disk_partitions_json) {
    try {
      const parsed = JSON.parse(asset.disk_partitions_json);
      if (Array.isArray(parsed)) partitions = parsed as DiskPartitionMetric[];
    } catch {
      partitions = [];
    }
  }

  const runtimeHist = getAssetHistory(asset.id);
  const history: MachineHardwareHistoryPoint[] = runtimeHist.slice(-HISTORY_LIMIT).map((r) => ({
    timestamp: r.timestamp,
    label: r.label,
    cpu_pct: r.cpu_usage,
    ram_pct: r.memory_usage,
    cpu_temp_c: r.temperature_c,
    gpu_temp_c: null,
    disk_temp_c: null,
    net_rx_mbps: r.network_rx_mbps,
    net_tx_mbps: r.network_tx_mbps,
    disk_read_mbps: null,
    disk_write_mbps: null,
  }));

  const isLhm = asset.telemetry_source_hw === 'LibreHardwareMonitor';
  const basePayload: Omit<MachineHardwareSnapshot, 'all_sensors' | 'history'> = {
    host: {
      hostname: asset.name,
      os: 'Host Remoto (Agente / SNMP)',
      platform: 'remote',
      arch: '-',
      uptime_sec: 0,
      collected_at: asset.last_checked_at || new Date().toISOString(),
      ativo_id: asset.id,
      ativo_nome: asset.name,
      is_remote: true,
    },
    sensor_source: isLhm ? 'LibreHardwareMonitor' : 'remote',
    sensor_source_detail: isLhm
      ? 'Agente Remoto + LibreHardwareMonitor'
      : `Telemetria Remota (${asset.telemetry_source_hw || 'Agente / SNMP'})`,
    lhm_active: isLhm,
    lhm_port: getConfiguredLhmPort(),
    cpu: {
      model: asset.name,
      cores_logical: 0,
      cores_physical: null,
      total_load_pct: asset.cpu_usage,
      temp_c: asset.temperature_c,
      clock_mhz: null,
      max_clock_mhz: null,
      power_w: null,
      cores: [],
    },
    memory: {
      ram_used_bytes: 0,
      ram_free_bytes: 0,
      ram_total_bytes: 0,
      ram_percent: asset.memory_usage ?? 0,
      virtual_used_bytes: null,
      virtual_free_bytes: null,
      virtual_total_bytes: null,
      virtual_percent: null,
      speed_mhz: null,
      modules_count: null,
      modules_summary: null,
    },
    gpus: [],
    disks: {
      used_bytes: asset.disk_used_bytes,
      free_bytes: asset.disk_free_bytes,
      total_bytes: asset.disk_total_bytes,
      percent: asset.disk_percent,
      read_mbps: null,
      write_mbps: null,
      partitions,
      physical: [],
    },
    motherboard: {
      model: null,
      manufacturer: null,
      chipset: null,
      temperatures: [],
      fans: [],
      voltages: [],
    },
    network: {
      total_rx_mbps: asset.network_rx_mbps ?? 0,
      total_tx_mbps: asset.network_tx_mbps ?? 0,
      interfaces: [
        {
          name: 'Interface Principal',
          ip: asset.ip_address,
          mac: asset.mac_address,
          link_speed_mbps: null,
          rx_mbps: asset.network_rx_mbps ?? 0,
          tx_mbps: asset.network_tx_mbps ?? 0,
          total_rx_bytes: null,
          total_tx_bytes: null,
          status: 'up',
        },
      ],
    },
    battery: {
      present: false,
      status: 'Indisponível (Host Remoto)',
      percent: null,
      estimated_minutes: null,
      voltage_v: null,
      charge_rate_w: null,
      wear_level_pct: null,
    },
  };

  const sensors: HardwareSensorItem[] = [];
  if (asset.cpu_usage !== null) {
    sensors.push({
      id: `rem-${asset.id}-cpu`,
      hardware: asset.name,
      categoria: 'CPU',
      tipo: 'Load',
      nome: 'CPU Total',
      valor_atual: asset.cpu_usage,
      valor_min: null,
      valor_max: null,
      unidade: '%',
    });
  }
  if (asset.temperature_c !== null) {
    sensors.push({
      id: `rem-${asset.id}-temp`,
      hardware: asset.name,
      categoria: 'CPU',
      tipo: 'Temperature',
      nome: 'Temperatura CPU',
      valor_atual: asset.temperature_c,
      valor_min: null,
      valor_max: null,
      unidade: '°C',
    });
  }
  if (asset.memory_usage !== null) {
    sensors.push({
      id: `rem-${asset.id}-ram`,
      hardware: asset.name,
      categoria: 'RAM',
      tipo: 'Load',
      nome: 'RAM Ocupada',
      valor_atual: asset.memory_usage,
      valor_min: null,
      valor_max: null,
      unidade: '%',
    });
  }
  if (asset.disk_percent !== null) {
    sensors.push({
      id: `rem-${asset.id}-disk`,
      hardware: asset.name,
      categoria: 'Disco',
      tipo: 'Load',
      nome: 'Disco Total Ocupado',
      valor_atual: asset.disk_percent,
      valor_min: null,
      valor_max: null,
      unidade: '%',
    });
  }
  for (const p of partitions) {
    sensors.push({
      id: `rem-${asset.id}-part-${p.mount}`,
      hardware: `Disco ${p.mount}`,
      categoria: 'Disco',
      tipo: 'Load',
      nome: `Partição ${p.mount}`,
      valor_atual: p.percent,
      valor_min: null,
      valor_max: null,
      unidade: '%',
    });
    if (p.temp_c !== null && p.temp_c !== undefined) {
      sensors.push({
        id: `rem-${asset.id}-part-temp-${p.mount}`,
        hardware: `Disco ${p.mount}`,
        categoria: 'Disco',
        tipo: 'Temperature',
        nome: `Temperatura ${p.mount}`,
        valor_atual: p.temp_c,
        valor_min: null,
        valor_max: null,
        unidade: '°C',
      });
    }
  }
  if (asset.network_rx_mbps !== null) {
    sensors.push({
      id: `rem-${asset.id}-rx`,
      hardware: asset.name,
      categoria: 'Rede',
      tipo: 'Throughput',
      nome: 'Download (Rx)',
      valor_atual: asset.network_rx_mbps,
      valor_min: null,
      valor_max: null,
      unidade: 'Mbps',
    });
  }
  if (asset.network_tx_mbps !== null) {
    sensors.push({
      id: `rem-${asset.id}-tx`,
      hardware: asset.name,
      categoria: 'Rede',
      tipo: 'Throughput',
      nome: 'Upload (Tx)',
      valor_atual: asset.network_tx_mbps,
      valor_min: null,
      valor_max: null,
      unidade: 'Mbps',
    });
  }

  return {
    ...basePayload,
    all_sensors: sensors,
    history,
  };
}

export async function getMachineHardwareSnapshot(ativoId?: number | null): Promise<MachineHardwareSnapshot> {
  if (ativoId && Number.isInteger(ativoId) && ativoId > 0) {
    const asset = db
      .prepare(
        `SELECT id, name, ip_address, mac_address, cpu_usage, memory_usage, temperature_c,
                network_rx_mbps, network_tx_mbps, disk_percent, disk_used_bytes, disk_free_bytes,
                disk_total_bytes, disk_partitions_json, telemetry_source_hw, last_checked_at
         FROM network_assets
         WHERE id = ?`,
      )
      .get(ativoId) as RemoteAssetDbRow | undefined;

    if (asset && !isLocalhostIp(asset.ip_address)) {
      const fullRemote = getRemoteHardwareSnapshot(asset.id);
      if (fullRemote) {
        const runtimeHist = getAssetHistory(asset.id);
        return {
          ...fullRemote,
          history: runtimeHist.slice(-HISTORY_LIMIT).map((r) => ({
            timestamp: r.timestamp,
            label: r.label,
            cpu_pct: r.cpu_usage,
            ram_pct: r.memory_usage,
            cpu_temp_c: r.temperature_c,
            gpu_temp_c: fullRemote.gpus.find((g) => g.temp_c !== null)?.temp_c ?? null,
            disk_temp_c:
              fullRemote.disks.physical.find((d) => d.temp_c !== null)?.temp_c ??
              fullRemote.disks.partitions.find((p) => (p.temp_c ?? null) !== null)?.temp_c ??
              null,
            net_rx_mbps: r.network_rx_mbps,
            net_tx_mbps: r.network_tx_mbps,
            disk_read_mbps: fullRemote.disks.read_mbps,
            disk_write_mbps: fullRemote.disks.write_mbps,
          })),
        };
      }
      return buildRemoteAssetHardwareSnapshot(asset);
    }
  }

  const now = Date.now();
  if (cachedSnapshot && now - cachedSnapshot.at < CACHE_TTL_MS) {
    return cachedSnapshot.data;
  }

  if (!inFlightCollection) {
    inFlightCollection = collectLocalMachineHardware()
      .then((snap) => {
        cachedSnapshot = { at: Date.now(), data: snap };
        return snap;
      })
      .finally(() => {
        inFlightCollection = null;
      });
  }

  return inFlightCollection;
}

/**
 * Amostrador leve em background (a cada 5s) para manter o buffer circular
 * de 60 pontos pré-populado quando o usuário abrir "Hardware da Máquina".
 */
export function startMachineHardwareSampler(): void {
  if (samplerTimer) return;
  void getMachineHardwareSnapshot().catch(() => {});
  samplerTimer = setInterval(() => {
    void getMachineHardwareSnapshot().catch(() => {});
  }, 5000);
  samplerTimer.unref?.();
}

export function stopMachineHardwareSampler(): void {
  if (samplerTimer) {
    clearInterval(samplerTimer);
    samplerTimer = null;
  }
}
