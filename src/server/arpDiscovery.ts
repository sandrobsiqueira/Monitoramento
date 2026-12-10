import { execFile, spawn, type ChildProcess } from 'child_process';
import dgram from 'dgram';
import dns from 'dns';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { performance } from 'perf_hooks';
import type {
  ArpScanMode,
  ArpScanProgressEvent,
  ArpScanRequest,
  ArpScanResult,
  ArpScanSpeed,
  DiscoveredDevice,
  LocalSubnetOption,
} from '../types/models';
import {
  intToIpv4,
  ipv4ToInt,
  isValidCidrSubnet,
  isValidIpv4,
  MAX_ARP_RANGE_HOSTS,
  normalizeMacAddress,
  parseIpRangeNotation,
  parseSubnetInput,
  prefixToNetmask,
  validateIpRange,
} from '../utils/validation';
import { recordAuditLog } from './auditService';
import { db, mapInventoryRow, type RawInventoryRow } from './db';
import { resolveVendorFromMac, suggestAssetType } from './ouiLookup';

export interface RawArpEntry {
  ip_address: string;
  mac_address: string;
  is_local_host?: boolean;
}

export interface DeviceFingerprint {
  modelo: string | null;
  firmware: string | null;
  hostname: string | null;
}

function ipToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIp(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join('.');
}

function netmaskToPrefix(netmask: string): number {
  const num = ipToInt(netmask);
  let bits = 0;
  for (let i = 31; i >= 0; i -= 1) {
    if ((num & (1 << i)) !== 0) bits += 1;
    else break;
  }
  return bits;
}

export interface CidrBounds {
  network: number;
  broadcast: number;
  prefix: number;
  netmask: string;
  totalHosts: number;
  baseIp: string;
  normalizedCidr: string;
}

export function getCidrBounds(cidr: string, extraMask?: string): CidrBounds | null {
  const parsed = parseSubnetInput(cidr, extraMask);
  if (!parsed) return null;
  return {
    network: parsed.networkInt,
    broadcast: parsed.broadcastInt,
    prefix: parsed.prefix,
    netmask: parsed.netmask,
    totalHosts: parsed.totalHosts,
    baseIp: parsed.inputIp,
    normalizedCidr: parsed.cidr,
  };
}

export function expandCidrHosts(cidr: string, maxHosts = 1024): string[] {
  const bounds = getCidrBounds(cidr);
  if (!bounds) return [];

  const hosts: string[] = [];
  const limit = Math.min(bounds.totalHosts, Math.max(0, maxHosts));
  for (let i = 0; i < limit; i += 1) {
    hosts.push(intToIp((bounds.network + 1 + i) >>> 0));
  }
  return hosts;
}

export function buildSweepTargetsForCidr(
  cidr: string,
  knownIpsInCidr: string[] = [],
  localIpsInCidr: string[] = [],
  maxTargets = 1024,
): { hosts: string[]; targetedBlocks: string[]; isLargeSubnet: boolean } {
  const bounds = getCidrBounds(cidr);
  if (!bounds) {
    return { hosts: [], targetedBlocks: [], isLargeSubnet: false };
  }

  // Sub-redes de /22 a /30 (até 1022 hosts): varredura completa da faixa
  if (bounds.totalHosts <= maxTargets) {
    return {
      hosts: expandCidrHosts(cidr, maxTargets),
      targetedBlocks: [bounds.normalizedCidr],
      isLargeSubnet: false,
    };
  }

  // Sub-redes amplas (/8 a /21): varredura inteligente nos blocos /24 ativos dentro do CIDR
  // + todos os IPs já conhecidos na tabela ARP / inventário, evitando estouro de memória/tempo
  const blockNets: number[] = [];
  const blockSet = new Set<number>();
  const addBlockForIp = (ip: string) => {
    if (!isIpInCidr(ip, cidr)) return;
    const blockNet = (ipToInt(ip) & 0xffffff00) >>> 0;
    if (!blockSet.has(blockNet)) {
      blockSet.add(blockNet);
      blockNets.push(blockNet);
    }
  };

  for (const localIp of localIpsInCidr) addBlockForIp(localIp);
  addBlockForIp(bounds.baseIp);
  for (const knownIp of knownIpsInCidr) addBlockForIp(knownIp);
  if (blockNets.length === 0) {
    blockNets.push((bounds.network & 0xffffff00) >>> 0);
  }

  const maxBlocks = Math.max(1, Math.floor(maxTargets / 254));
  const selectedBlocks = blockNets.slice(0, maxBlocks);
  const targetSet = new Set<string>();

  for (const knownIp of knownIpsInCidr) {
    if (!isIpInCidr(knownIp, cidr)) continue;
    const knownInt = ipToInt(knownIp);
    if (knownInt > bounds.network && knownInt < bounds.broadcast) {
      targetSet.add(knownIp);
    }
  }

  for (const blockNet of selectedBlocks) {
    for (let hostOctet = 1; hostOctet <= 254; hostOctet += 1) {
      const addr = (blockNet + hostOctet) >>> 0;
      if (addr <= bounds.network || addr >= bounds.broadcast) continue;
      targetSet.add(intToIp(addr));
      if (targetSet.size >= maxTargets) break;
    }
    if (targetSet.size >= maxTargets) break;
  }

  return {
    hosts: Array.from(targetSet),
    targetedBlocks: selectedBlocks.map((b) => `${intToIp(b)}/24`),
    isLargeSubnet: true,
  };
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  const bounds = getCidrBounds(cidr);
  if (!bounds || !isValidIpv4(ip)) return false;
  const mask = bounds.prefix === 0 ? 0 : (0xffffffff << (32 - bounds.prefix)) >>> 0;
  return ((ipToInt(ip) & mask) >>> 0) === bounds.network;
}

export function isIpInRange(ip: string, startInt: number, endInt: number): boolean {
  if (!isValidIpv4(ip)) return false;
  const val = ipv4ToInt(ip);
  return val >= startInt && val <= endInt;
}

export function expandIpRangeHosts(
  ipInicial: string,
  ipFinal: string,
  maxHosts = MAX_ARP_RANGE_HOSTS,
): string[] {
  const validation = validateIpRange(ipInicial, ipFinal, maxHosts);
  if (!validation.valid) return [];
  const hosts: string[] = [];
  for (let addr = validation.startInt; addr <= validation.endInt; addr += 1) {
    hosts.push(intToIpv4(addr >>> 0));
  }
  return hosts;
}

export function detectLocalSubnets(): {
  subnets: LocalSubnetOption[];
  defaultSubnet: string;
} {
  const interfaces = os.networkInterfaces();
  const seenCidrs = new Set<string>();
  const subnets: LocalSubnetOption[] = [];

  for (const [ifaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const rawPrefix = netmaskToPrefix(info.netmask || '255.255.255.0');
      const clampedPrefix = Math.max(8, Math.min(30, rawPrefix));
      const mask = (0xffffffff << (32 - clampedPrefix)) >>> 0;
      const networkIp = intToIp((ipToInt(info.address) & mask) >>> 0);
      const cidr = `${networkIp}/${clampedPrefix}`;
      if (seenCidrs.has(cidr)) continue;
      seenCidrs.add(cidr);
      subnets.push({
        interface_name: ifaceName,
        ip_address: info.address,
        netmask: info.netmask || '255.255.255.0',
        cidr,
      });
    }
  }

  // Prioriza redes LAN comuns (evitando VirtualBox 192.168.56.x como padrão se houver outra LAN)
  const preferred =
    subnets.find((s) => /^192\.168\./.test(s.ip_address) && !s.ip_address.startsWith('192.168.56.')) ??
    subnets.find((s) => /^10\./.test(s.ip_address)) ??
    subnets[0];

  return {
    subnets,
    defaultSubnet: preferred?.cidr ?? '192.168.1.0/24',
  };
}

function isUsableUnicastMac(mac: string): boolean {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) return false;
  if (normalized === 'FF:FF:FF:FF:FF:FF' || normalized === '00:00:00:00:00:00') {
    return false;
  }
  // Ignora MACs multicast (bit 0 do primeiro octeto = 1, ex.: 01:00:5E:xx:xx:xx)
  const firstByte = parseInt(normalized.slice(0, 2), 16);
  if ((firstByte & 0x01) !== 0) return false;
  return true;
}

function isUsableUnicastIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  // Ignora multicast (224-239), reservado/broadcast global (240-255), loopback (127) e 0.x.x.x
  if (parts[0] === 0 || parts[0] === 127 || parts[0] >= 224) return false;
  return true;
}

export function parseArpTableOutput(output: string, platform: NodeJS.Platform): RawArpEntry[] {
  const entriesByIp = new Map<string, RawArpEntry>();
  const lines = output.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (platform === 'win32') {
      // Exemplo Windows PT-BR/EN:
      // 192.168.1.1           c0-94-ad-5e-49-46     dinâmico
      const match = /^(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{2}(?:-[0-9a-fA-F]{2}){5})\s+(\S+)/.exec(
        trimmed,
      );
      if (!match) continue;
      const ip = match[1];
      const mac = normalizeMacAddress(match[2]);
      if (!mac || !isUsableUnicastIp(ip) || !isUsableUnicastMac(mac)) continue;
      entriesByIp.set(ip, { ip_address: ip, mac_address: mac });
    } else {
      // Linux `ip neigh`: 192.168.1.1 dev eth0 lladdr c0:94:ad:5e:49:46 REACHABLE
      const ipNeighMatch = /^(\d{1,3}(?:\.\d{1,3}){3})\s+.*lladdr\s+([0-9a-fA-F:]{17})/i.exec(
        trimmed,
      );
      if (ipNeighMatch) {
        const ip = ipNeighMatch[1];
        const mac = normalizeMacAddress(ipNeighMatch[2]);
        if (mac && isUsableUnicastIp(ip) && isUsableUnicastMac(mac)) {
          entriesByIp.set(ip, { ip_address: ip, mac_address: mac });
        }
        continue;
      }

      // macOS / Unix `arp -an`: ? (192.168.1.1) at c0:94:ad:5e:49:46 on en0
      const arpAnMatch = /\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})/i.exec(
        trimmed,
      );
      if (arpAnMatch) {
        const ip = arpAnMatch[1];
        const paddedMac = arpAnMatch[2]
          .split(':')
          .map((p) => p.padStart(2, '0'))
          .join(':');
        const mac = normalizeMacAddress(paddedMac);
        if (mac && isUsableUnicastIp(ip) && isUsableUnicastMac(mac)) {
          entriesByIp.set(ip, { ip_address: ip, mac_address: mac });
        }
      }
    }
  }

  return Array.from(entriesByIp.values());
}

const activePingChildren = new Set<ChildProcess>();
let activeScannerChild: ChildProcess | null = null;

function killActiveScannerChild(): void {
  const child = activeScannerChild;
  if (!child) return;
  try {
    if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
      child.stdin.write('STOP\n');
      child.stdin.end();
    }
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      if (!child.killed && child.exitCode === null) {
        child.kill();
      }
    } catch {
      // ignore
    }
  }, 350).unref?.();
}

function killActivePingChildren(): void {
  killActiveScannerChild();
  for (const child of activePingChildren) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
  activePingChildren.clear();
}

function quickPingForArpPopulation(
  ip: string,
  timeoutMs = 300,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();

  const platform = process.platform;
  const args =
    platform === 'win32'
      ? ['-n', '1', '-w', String(timeoutMs), ip]
      : platform === 'darwin'
        ? ['-c', '1', '-W', String(timeoutMs), ip]
        : ['-c', '1', '-W', '1', ip];

  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (child) activePingChildren.delete(child);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    };

    const onAbort = () => {
      if (child) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      finish();
    };

    if (signal) {
      if (signal.aborted) {
        finish();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child = execFile('ping', args, { timeout: Math.max(700, timeoutMs + 500), windowsHide: true }, () => {
      finish();
    });
    activePingChildren.add(child);
  });
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results: R[] = [];
  let idx = 0;

  async function next(): Promise<void> {
    while (idx < items.length) {
      if (signal?.aborted) break;
      const current = idx;
      idx += 1;
      const value = await worker(items[current]);
      results[current] = value;
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results.filter((item): item is R => item !== undefined);
}

function readOsArpTable(): Promise<RawArpEntry[]> {
  const platform = process.platform;
  const cmd = platform === 'win32' ? 'arp' : platform === 'linux' ? 'ip' : 'arp';
  const args = platform === 'win32' ? ['-a'] : platform === 'linux' ? ['neigh', 'show'] : ['-an'];

  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout) => {
      if (err && !stdout) {
        if (platform === 'linux') {
          // Fallback para `arp -an` caso `ip` não exista
          execFile('arp', ['-an'], { timeout: 5000, maxBuffer: 512 * 1024 }, (_e2, out2) => {
            resolve(parseArpTableOutput(out2 ?? '', platform));
          });
          return;
        }
        resolve([]);
        return;
      }
      resolve(parseArpTableOutput(stdout ?? '', platform));
    });
  });
}

// Consulta SNMP v1/v2c GetRequest (community "public") para OID 1.3.6.1.2.1.1.1.0 (sysDescr)
export function parseSnmpSysDescrFromPacket(buf: Buffer): string | null {
  // Procura o OID 1.3.6.1.2.1.1.1.0 (06 08 2b 06 01 02 01 01 01 00) seguido de OctetString (0x04)
  const oidNeedle = Buffer.from([0x06, 0x08, 0x2b, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00]);
  const pos = buf.indexOf(oidNeedle);
  if (pos === -1) return null;

  let cursor = pos + oidNeedle.length;
  if (cursor + 2 > buf.length || buf[cursor] !== 0x04) return null;
  cursor += 1;

  let len = buf[cursor];
  cursor += 1;
  if ((len & 0x80) !== 0) {
    const numBytes = len & 0x7f;
    if (numBytes === 0 || numBytes > 2 || cursor + numBytes > buf.length) return null;
    len = 0;
    for (let i = 0; i < numBytes; i += 1) {
      len = (len << 8) | buf[cursor + i];
    }
    cursor += numBytes;
  }

  if (len <= 0 || cursor + len > buf.length) return null;
  const text = buf
    .subarray(cursor, cursor + len)
    .toString('utf8')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text || null;
}

function probeSnmpSysDescr(ip: string, timeoutMs = 550): Promise<string | null> {
  // Pacote SNMPv2c GetRequest (community: "public", OID: 1.3.6.1.2.1.1.1.0)
  const requestPacket = Buffer.from([
    0x30, 0x29,
    0x02, 0x01, 0x01,
    0x04, 0x06, 0x70, 0x75, 0x62, 0x6c, 0x69, 0x63,
    0xa0, 0x1c,
    0x02, 0x04, 0x12, 0x34, 0x56, 0x78,
    0x02, 0x01, 0x00,
    0x02, 0x01, 0x00,
    0x30, 0x0e,
    0x30, 0x0c,
    0x06, 0x08, 0x2b, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00,
    0x05, 0x00,
  ]);

  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(val);
    };

    const timer = setTimeout(() => done(null), timeoutMs);
    socket.on('error', () => done(null));
    socket.on('message', (msg) => {
      done(parseSnmpSysDescrFromPacket(msg));
    });
    socket.send(requestPacket, 161, ip, (err) => {
      if (err) done(null);
    });
  });
}

function probeSshBanner(ip: string, timeoutMs = 550): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(val);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => done(null));
    socket.on('error', () => done(null));
    socket.on('data', (chunk) => {
      const firstLine = chunk.toString('utf8').split(/\r?\n/)[0]?.trim() ?? '';
      done(firstLine.startsWith('SSH-') ? firstLine.slice(0, 90) : null);
    });
    socket.connect(22, ip);
  });
}

function probeHttpBanner(ip: string, port = 80, timeoutMs = 650): Promise<{
  server: string | null;
  title: string | null;
}> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: { server: string | null; title: string | null }) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = http.request(
      {
        host: ip,
        port,
        path: '/',
        method: 'GET',
        timeout: timeoutMs,
        headers: { 'User-Agent': 'NetPulse-Discovery/1.1' },
      },
      (res) => {
        const serverHeader =
          typeof res.headers.server === 'string' && res.headers.server.trim()
            ? res.headers.server.trim().slice(0, 80)
            : null;
        let body = '';
        res.on('data', (chunk: Buffer) => {
          if (body.length < 4096) {
            body += chunk.toString('utf8');
          }
        });
        res.on('end', () => {
          const titleMatch = /<title[^>]*>([^<]{2,80})<\/title>/i.exec(body);
          const title = titleMatch
            ? titleMatch[1].replace(/\s+/g, ' ').trim()
            : null;
          done({ server: serverHeader, title });
        });
        res.on('error', () => done({ server: serverHeader, title: null }));
      },
    );

    req.on('timeout', () => {
      req.destroy();
      done({ server: null, title: null });
    });
    req.on('error', () => done({ server: null, title: null }));
    req.end();
  });
}

function reverseDnsLookup(ip: string, timeoutMs = 450): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    dns.reverse(ip, (err, hostnames) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err || !hostnames || hostnames.length === 0) {
        resolve(null);
        return;
      }
      resolve(hostnames[0].replace(/\.$/, ''));
    });
  });
}

export function extractModelAndFirmware(params: {
  snmpDescr: string | null;
  sshBanner: string | null;
  httpServer: string | null;
  httpTitle: string | null;
}): { modelo: string | null; firmware: string | null } {
  let modelo: string | null = null;
  let firmware: string | null = null;

  if (params.snmpDescr) {
    const desc = params.snmpDescr;
    modelo = desc.length > 75 ? `${desc.slice(0, 72)}...` : desc;
    const fwMatch =
      /(?:version|ver\.?|firmware|fw|v)\s*[:=]?\s*([0-9]+(?:\.[0-9A-Za-z_-]+)+)/i.exec(desc) ??
      /\b([0-9]+\.[0-9]+(?:\.[0-9A-Za-z_-]+)+)\b/.exec(desc);
    if (fwMatch) {
      firmware = fwMatch[1].slice(0, 48);
    }
  }

  if (!modelo && params.httpTitle && !/^(login|sign in|index|404|403|error|document)$/i.test(params.httpTitle)) {
    modelo = params.httpTitle;
  }

  if (!firmware && params.sshBanner) {
    firmware = params.sshBanner;
  } else if (!firmware && params.httpServer) {
    firmware = params.httpServer;
  }

  return { modelo, firmware };
}

async function probeDeviceFingerprint(ip: string, isLocal: boolean): Promise<DeviceFingerprint> {
  if (isLocal) {
    return {
      hostname: os.hostname(),
      modelo: `${os.type()} ${os.arch()}`,
      firmware: `${os.platform()} ${os.release()}`,
    };
  }

  const [hostname, snmpDescr, sshBanner, httpInfo] = await Promise.all([
    reverseDnsLookup(ip),
    probeSnmpSysDescr(ip),
    probeSshBanner(ip),
    probeHttpBanner(ip, 80),
  ]);

  const { modelo, firmware } = extractModelAndFirmware({
    snmpDescr,
    sshBanner,
    httpServer: httpInfo.server,
    httpTitle: httpInfo.title,
  });

  return { hostname, modelo, firmware };
}

let lastScanResult: ArpScanResult | null = null;
let activeScanController: AbortController | null = null;

export function getLastArpScanResult(): ArpScanResult | null {
  return lastScanResult;
}

export function isArpScanRunning(): boolean {
  return activeScanController !== null && !activeScanController.signal.aborted;
}

export function stopActiveArpScan(): { stopped: boolean; wasRunning: boolean } {
  const wasRunning = activeScanController !== null;
  if (activeScanController && !activeScanController.signal.aborted) {
    activeScanController.abort();
  }
  killActivePingChildren();
  return { stopped: true, wasRunning };
}

export function clearLastArpScanResult(): void {
  lastScanResult = null;
}

export interface ArpScanStreamCallbacks {
  onStart?: (info: {
    subnet: string;
    netmask: string | null;
    modo: ArpScanMode;
    total_targets: number;
    velocidade: ArpScanSpeed;
    max_workers: number;
    started_at: string;
  }) => void;
  onDevice?: (device: DiscoveredDevice) => void;
  onProgress?: (progress: ArpScanProgressEvent) => void;
}

export const ARP_SPEED_WORKERS: Record<ArpScanSpeed, number> = {
  leve: 32,
  normal: 64,
  turbo: 128,
};

export function resolveScanSpeed(
  velocidade?: string | null,
  maxWorkers?: number | null,
): { velocidade: ArpScanSpeed; maxWorkers: number } {
  const norm = String(velocidade ?? '').trim().toLowerCase();
  let speed: ArpScanSpeed =
    norm === 'leve' || norm === 'turbo' || norm === 'normal' ? (norm as ArpScanSpeed) : 'normal';
  let workers = ARP_SPEED_WORKERS[speed];

  if (typeof maxWorkers === 'number' && Number.isFinite(maxWorkers)) {
    workers = Math.max(8, Math.min(128, Math.round(maxWorkers)));
    if (workers <= 32) speed = 'leve';
    else if (workers >= 96) speed = 'turbo';
    else speed = 'normal';
  }
  return { velocidade: speed, maxWorkers: workers };
}

function findFastScannerPythonScript(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'scripts', 'arp_fast_scanner.py'),
    path.resolve(path.dirname(process.execPath), '..', '..', 'scripts', 'arp_fast_scanner.py'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function buildPowerShellSendArpScript(
  modo: ArpScanMode,
  subnet: string,
  ipInicial: string | null,
  ipFinal: string | null,
  maxWorkers: number,
): string {
  // Motor fallback Win32 SendARP nativo em .NET P/Invoke (zero Python, zero Nmap/Npcap)
  const targetExpr =
    modo === 'faixa' && ipInicial && ipFinal
      ? `$s = [System.Net.IPAddress]::Parse('${ipInicial}').GetAddressBytes(); [Array]::Reverse($s); $startU = [BitConverter]::ToUInt32($s,0); $e = [System.Net.IPAddress]::Parse('${ipFinal}').GetAddressBytes(); [Array]::Reverse($e); $endU = [BitConverter]::ToUInt32($e,0)`
      : (() => {
          const b = getCidrBounds(subnet)!;
          const cap = Math.min(b.totalHosts, MAX_ARP_RANGE_HOSTS);
          const first = (b.network + 1) >>> 0;
          const last = (b.network + cap) >>> 0;
          return `$startU = [uint32]${first}; $endU = [uint32]${last}`;
        })();

  return `
$code = @"
using System;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
public static class FastArpNative {
  [DllImport("iphlpapi.dll", ExactSpelling=true)]
  public static extern int SendARP(uint destIp, uint srcIp, byte[] macAddr, ref uint phyAddrLen);
  public static void Run(uint startU, uint endU, int workers) {
    long total = (long)endU - (long)startU + 1;
    object lk = new object();
    int checkedCount = 0;
    int foundCount = 0;
    long lastTick = Environment.TickCount;
    Console.WriteLine("{\\"type\\":\\"start\\",\\"total\\":" + total + ",\\"max_workers\\":" + workers + ",\\"engine\\":\\"dotnet_sendarp\\"}");
    Console.Out.Flush();
    var opts = new ParallelOptions { MaxDegreeOfParallelism = workers };
    Parallel.For(0L, total, opts, i => {
      uint addr = (uint)(startU + i);
      byte[] b = BitConverter.GetBytes(addr);
      Array.Reverse(b);
      string ipStr = new IPAddress(b).ToString();
      uint netOrder = BitConverter.ToUInt32(b, 0);
      byte[] mac = new byte[8];
      uint len = 6;
      string macStr = null;
      try {
        int res = SendARP(netOrder, 0, mac, ref len);
        if (res == 0 && len == 6) {
          bool allZero = true, allFf = true;
          for (int k = 0; k < 6; k++) {
            if (mac[k] != 0) allZero = false;
            if (mac[k] != 255) allFf = false;
          }
          if (!allZero && !allFf && (mac[0] & 1) == 0) {
            macStr = string.Format("{0:X2}:{1:X2}:{2:X2}:{3:X2}:{4:X2}:{5:X2}", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
          }
        }
      } catch {}
      lock (lk) {
        checkedCount++;
        if (macStr != null) {
          foundCount++;
          Console.WriteLine("{\\"type\\":\\"device\\",\\"ip\\":\\"" + ipStr + "\\",\\"mac\\":\\"" + macStr + "\\"}");
          Console.Out.Flush();
        }
        long now = Environment.TickCount;
        if (checkedCount == total || checkedCount % 16 == 0 || (now - lastTick) >= 250) {
          lastTick = now;
          Console.WriteLine("{\\"type\\":\\"progress\\",\\"checked\\":" + checkedCount + ",\\"total\\":" + total + ",\\"found\\":" + foundCount + "}");
          Console.Out.Flush();
        }
      }
    });
    Console.WriteLine("{\\"type\\":\\"done\\",\\"checked\\":" + checkedCount + ",\\"total\\":" + total + ",\\"found\\":" + foundCount + ",\\"interrupted\\":false}");
    Console.Out.Flush();
  }
}
"@
Add-Type -TypeDefinition $code -Language CSharp
${targetExpr}
[FastArpNative]::Run($startU, $endU, ${maxWorkers})
`.trim();
}

function runNativeNdjsonScanner(params: {
  modo: ArpScanMode;
  subnet: string;
  ipInicial: string | null;
  ipFinal: string | null;
  maxWorkers: number;
  signal: AbortSignal;
  onRawDevice: (ip: string, mac: string) => void;
  onProgress: (checked: number, total: number) => void;
}): Promise<{ ok: boolean; checked: number; total: number; engine: string }> {
  return new Promise((resolve) => {
    const pyScript = findFastScannerPythonScript();
    const runChild = (cmd: string, args: string[], engineName: string, onFailFallback?: () => void) => {
      let settled = false;
      let sawValidEvent = false;
      let lastChecked = 0;
      let lastTotal = 0;

      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (activeScannerChild === child) activeScannerChild = null;
        params.signal.removeEventListener('abort', onAbort);
        resolve({ ok, checked: lastChecked, total: lastTotal, engine: engineName });
      };

      let child: ChildProcess;
      try {
        child = spawn(cmd, args, {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch {
        if (onFailFallback) {
          onFailFallback();
          return;
        }
        finish(false);
        return;
      }

      activeScannerChild = child;

      const onAbort = () => {
        killActiveScannerChild();
      };
      if (params.signal.aborted) {
        onAbort();
      } else {
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      if (child.stdout) {
        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) return;
          try {
            const evt = JSON.parse(trimmed) as {
              type?: string;
              ip?: string;
              mac?: string;
              checked?: number;
              total?: number;
            };
            if (evt.type === 'start') {
              sawValidEvent = true;
              lastTotal = Number(evt.total ?? 0);
            } else if (evt.type === 'device' && evt.ip && evt.mac) {
              sawValidEvent = true;
              params.onRawDevice(evt.ip, evt.mac);
            } else if (evt.type === 'progress') {
              sawValidEvent = true;
              lastChecked = Number(evt.checked ?? lastChecked);
              lastTotal = Number(evt.total ?? lastTotal);
              params.onProgress(lastChecked, lastTotal);
            } else if (evt.type === 'done') {
              sawValidEvent = true;
              lastChecked = Number(evt.checked ?? lastChecked);
              lastTotal = Number(evt.total ?? lastTotal);
              params.onProgress(lastChecked, lastTotal);
            }
          } catch {
            // ignora linhas não JSON
          }
        });
      }

      child.on('error', () => {
        if (!sawValidEvent && onFailFallback) {
          if (activeScannerChild === child) activeScannerChild = null;
          params.signal.removeEventListener('abort', onAbort);
          onFailFallback();
          return;
        }
        finish(sawValidEvent);
      });

      child.on('close', (code) => {
        if (!sawValidEvent && code !== 0 && !params.signal.aborted && onFailFallback) {
          if (activeScannerChild === child) activeScannerChild = null;
          params.signal.removeEventListener('abort', onAbort);
          onFailFallback();
          return;
        }
        finish(sawValidEvent || params.signal.aborted);
      });
    };

    const runDotNetFallback = () => {
      if (process.platform !== 'win32') {
        resolve({ ok: false, checked: 0, total: 0, engine: 'none' });
        return;
      }
      const psScript = buildPowerShellSendArpScript(
        params.modo,
        params.subnet,
        params.ipInicial,
        params.ipFinal,
        params.maxWorkers,
      );
      runChild(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        'dotnet_sendarp',
      );
    };

    if (pyScript) {
      const pyArgs = [
        pyScript,
        '--mode',
        params.modo,
        '--workers',
        String(params.maxWorkers),
      ];
      if (params.modo === 'faixa') {
        pyArgs.push('--ip-start', params.ipInicial ?? '', '--ip-end', params.ipFinal ?? '');
      } else {
        pyArgs.push('--subnet', params.subnet);
      }
      const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
      runChild(pyCmd, pyArgs, 'python_sendarp', runDotNetFallback);
    } else {
      runDotNetFallback();
    }
  });
}

async function reconcileSingleEntry(
  entry: RawArpEntry,
  nowIso: string,
  collectBanners: boolean,
  aborted: boolean,
): Promise<DiscoveredDevice> {
  // Fase rápida: resolução OUI local em memória (sem chamadas externas bloqueantes)
  const fabricante = await resolveVendorFromMac(entry.mac_address, false);
  let fingerprint: DeviceFingerprint = entry.is_local_host
    ? {
        hostname: os.hostname(),
        modelo: `${os.type()} ${os.arch()}`,
        firmware: `${os.platform()} ${os.release()}`,
      }
    : { hostname: null, modelo: null, firmware: null };

  if (collectBanners && !aborted && !entry.is_local_host) {
    fingerprint = await probeDeviceFingerprint(entry.ip_address, false);
  }

  const existingRow = db
    .prepare('SELECT * FROM inventory_assets WHERE mac_address = ?')
    .get(entry.mac_address) as RawInventoryRow | undefined;

  const suggestedAssetType = suggestAssetType({
    ipAddress: entry.ip_address,
    fabricante,
    modelo: fingerprint.modelo,
    hostname: fingerprint.hostname,
  });

  const suggestedName =
    fingerprint.hostname ||
    (entry.is_local_host ? os.hostname() : null) ||
    `${fabricante.split(/[\s/]/)[0]}-${entry.ip_address.split('.').pop()}`;

  if (existingRow) {
    const ipChanged = existingRow.ip_address !== entry.ip_address;
    const previousIp = ipChanged ? existingRow.ip_address : null;

    const nextVendor =
      (!existingRow.fabricante || existingRow.fabricante === 'Fabricante Desconhecido') &&
      fabricante !== 'Fabricante Desconhecido'
        ? fabricante
        : existingRow.fabricante;
    const nextModel = existingRow.modelo || fingerprint.modelo || '';
    const nextFirmware = existingRow.firmware ?? fingerprint.firmware ?? null;

    db.prepare(
      `UPDATE inventory_assets
       SET ip_address = ?,
           fabricante = ?,
           modelo = ?,
           firmware = ?,
           ultima_verificacao = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      entry.ip_address,
      nextVendor,
      nextModel,
      nextFirmware,
      nowIso,
      nowIso,
      existingRow.id,
    );

    if (ipChanged && existingRow.network_asset_id) {
      db.prepare('UPDATE network_assets SET ip_address = ? WHERE id = ?').run(
        entry.ip_address,
        existingRow.network_asset_id,
      );
    }

    if (ipChanged) {
      recordAuditLog({
        context: { usuario_nome: 'sistema (ARP Scan)' },
        entidade: 'Ativo',
        entidade_id: existingRow.id,
        acao: 'UPDATE',
        dados_anteriores: {
          nome: existingRow.nome,
          ip_address: existingRow.ip_address,
          mac_address: existingRow.mac_address,
        },
        dados_novos: {
          nome: existingRow.nome,
          ip_address: entry.ip_address,
          mac_address: existingRow.mac_address,
          motivo: 'Conciliação automática de IP via DHCP (ARP Scan)',
        },
      });
    }

    const updatedRow = db
      .prepare(
        `SELECT inv.*,
                na.status AS monitoring_status,
                na.last_ping_ms AS last_ping_ms,
                g.nome AS grupo_nome,
                g.cor AS grupo_cor,
                g.icone AS grupo_icone
         FROM inventory_assets inv
         LEFT JOIN network_assets na ON na.id = inv.network_asset_id
         LEFT JOIN grupos_ativos g ON g.id = inv.grupo_id
         WHERE inv.id = ?`,
      )
      .get(existingRow.id) as RawInventoryRow;

    return {
      ip_address: entry.ip_address,
      mac_address: entry.mac_address,
      fabricante: nextVendor,
      hostname: fingerprint.hostname,
      modelo: nextModel || null,
      firmware: nextFirmware,
      suggested_name: updatedRow.nome,
      suggested_asset_type: updatedRow.asset_type,
      sync_status: ipChanged ? 'ip_atualizado' : 'cadastrado',
      previous_ip: previousIp,
      inventory_asset_id: updatedRow.id,
      inventory_asset: mapInventoryRow(updatedRow),
      is_local_host: Boolean(entry.is_local_host),
      discovered_at: nowIso,
    };
  }

  return {
    ip_address: entry.ip_address,
    mac_address: entry.mac_address,
    fabricante,
    hostname: fingerprint.hostname,
    modelo: fingerprint.modelo,
    firmware: fingerprint.firmware,
    suggested_name: suggestedName,
    suggested_asset_type: suggestedAssetType,
    sync_status: 'pendente',
    previous_ip: null,
    inventory_asset_id: null,
    inventory_asset: null,
    is_local_host: Boolean(entry.is_local_host),
    discovered_at: nowIso,
  };
}

export async function runArpDiscoveryScan(
  input?: string | ArpScanRequest,
  callbacks?: ArpScanStreamCallbacks,
): Promise<ArpScanResult> {
  const startedAt = performance.now();
  const { defaultSubnet } = detectLocalSubnets();

  let modo: ArpScanMode = 'cidr';
  let subnet = '';
  let extraMask: string | undefined;
  let ipInicial: string | null = null;
  let ipFinal: string | null = null;
  let speedInput: string | undefined;
  let workersInput: number | undefined;
  let collectBanners = false;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    const parsedRange = parseIpRangeNotation(trimmed);
    if (parsedRange) {
      modo = 'faixa';
      ipInicial = parsedRange.ip_inicial;
      ipFinal = parsedRange.ip_final;
    } else {
      modo = 'cidr';
      subnet = trimmed || defaultSubnet;
    }
  } else if (input && typeof input === 'object') {
    speedInput = input.velocidade;
    workersInput = input.max_workers;
    collectBanners = Boolean(input.coletar_banners);
    extraMask = typeof input.mascara === 'string' && input.mascara.trim() ? input.mascara.trim() : undefined;

    const rawRangeStr =
      typeof input.faixa === 'string' && input.faixa.trim()
        ? input.faixa.trim()
        : typeof input.subnet === 'string' && input.subnet.includes('-')
          ? input.subnet.trim()
          : typeof input.cidr === 'string' && input.cidr.includes('-')
            ? input.cidr.trim()
            : '';

    const hasExplicitRange =
      input.modo === 'faixa' ||
      Boolean(input.ip_inicial?.trim()) ||
      Boolean(input.ip_final?.trim()) ||
      Boolean(rawRangeStr);

    if (hasExplicitRange) {
      modo = 'faixa';
      if (input.ip_inicial?.trim() || input.ip_final?.trim()) {
        ipInicial = (input.ip_inicial ?? '').trim();
        ipFinal = (input.ip_final ?? '').trim();
      } else {
        const parsed = parseIpRangeNotation(rawRangeStr);
        if (!parsed) {
          throw new Error(
            'Faixa de IPs inválida. Informe IP inicial e IP final válidos (ex.: 192.168.1.10 até 192.168.1.50).',
          );
        }
        ipInicial = parsed.ip_inicial;
        ipFinal = parsed.ip_final;
      }
    } else {
      modo = 'cidr';
      subnet = (input.subnet ?? input.cidr ?? input.subrede ?? '').trim() || defaultSubnet;
    }
  } else {
    modo = 'cidr';
    subnet = defaultSubnet;
  }

  const { velocidade, maxWorkers } = resolveScanSpeed(speedInput, workersInput);

  let cidrBounds: CidrBounds | null = null;
  let rangeBounds: { startInt: number; endInt: number; count: number } | null = null;
  let totalTargets = 0;
  let netmaskDisplay: string | null = null;

  if (modo === 'faixa') {
    const check = validateIpRange(ipInicial ?? '', ipFinal ?? '', MAX_ARP_RANGE_HOSTS);
    if (!check.valid) {
      throw new Error(check.error ?? 'Faixa de IPs inválida.');
    }
    rangeBounds = { startInt: check.startInt, endInt: check.endInt, count: check.count };
    totalTargets = check.count;
    subnet = `Faixa ${ipInicial} - ${ipFinal}`;
  } else {
    cidrBounds = getCidrBounds(subnet, extraMask);
    if (!cidrBounds) {
      throw new Error(
        'Sub-rede ou máscara inválida. Use CIDR entre /8 e /30 (ex.: 192.168.1.0/24, 10.81.0.0/20) ou máscara decimal completa (ex.: 10.81.0.0/255.255.240.0).',
      );
    }
    subnet = cidrBounds.normalizedCidr;
    netmaskDisplay = cidrBounds.netmask;
    totalTargets = Math.min(cidrBounds.totalHosts, MAX_ARP_RANGE_HOSTS);
  }

  const matchesTarget = (ip: string): boolean => {
    if (modo === 'faixa' && rangeBounds) {
      return isIpInRange(ip, rangeBounds.startInt, rangeBounds.endInt);
    }
    return isIpInCidr(ip, subnet);
  };

  // Encerra qualquer varredura anterior antes de iniciar a nova
  if (activeScanController) {
    activeScanController.abort();
    killActivePingChildren();
  }

  const controller = new AbortController();
  activeScanController = controller;
  const { signal } = controller;

  const nowIso = new Date().toISOString();
  const discoveredByMac = new Map<string, DiscoveredDevice>();
  const pendingReconciles: Promise<void>[] = [];
  let lastCheckedCount = 0;

  const buildSnapshotResult = (interrupted: boolean, note?: string): ArpScanResult => {
    const devices = Array.from(discoveredByMac.values()).sort(
      (a, b) => ipToInt(a.ip_address) - ipToInt(b.ip_address),
    );
    return {
      subnet,
      netmask: netmaskDisplay,
      modo,
      velocidade,
      max_workers: maxWorkers,
      ip_inicial: ipInicial,
      ip_final: ipFinal,
      total_targets: totalTargets,
      scanned_at: nowIso,
      duration_ms: Math.round(performance.now() - startedAt),
      interrupted,
      scan_note: note,
      summary: {
        total_found: devices.length,
        pendentes: devices.filter((d) => d.sync_status === 'pendente').length,
        cadastrados: devices.filter((d) => d.sync_status === 'cadastrado').length,
        ips_atualizados: devices.filter((d) => d.sync_status === 'ip_atualizado').length,
      },
      devices,
    };
  };

  const enqueueDiscovered = (entry: RawArpEntry) => {
    const normMac = normalizeMacAddress(entry.mac_address);
    if (!normMac || !isUsableUnicastMac(normMac) || !isUsableUnicastIp(entry.ip_address)) return;
    if (!matchesTarget(entry.ip_address)) return;
    if (modo === 'cidr' && cidrBounds) {
      const entryInt = ipToInt(entry.ip_address);
      if (entryInt === cidrBounds.network || entryInt === cidrBounds.broadcast) return;
    }
    if (discoveredByMac.has(normMac)) return;

    // Reserva imediatamente para evitar duplicação concorrente
    discoveredByMac.set(normMac, {
      ip_address: entry.ip_address,
      mac_address: normMac,
      fabricante: 'Identificando...',
      hostname: null,
      modelo: null,
      firmware: null,
      suggested_name: entry.ip_address,
      suggested_asset_type: 'servidor',
      sync_status: 'pendente',
      previous_ip: null,
      inventory_asset_id: null,
      inventory_asset: null,
      is_local_host: Boolean(entry.is_local_host),
      discovered_at: nowIso,
    });

    const job = reconcileSingleEntry(
      { ...entry, mac_address: normMac },
      nowIso,
      collectBanners,
      signal.aborted,
    )
      .then((dev) => {
        discoveredByMac.set(normMac, dev);
        lastScanResult = buildSnapshotResult(signal.aborted);
        callbacks?.onDevice?.(dev);
      })
      .catch(() => {
        // mantém entrada se erro transitório
      });
    pendingReconciles.push(job);
  };

  try {
    callbacks?.onStart?.({
      subnet,
      netmask: netmaskDisplay,
      modo,
      total_targets: totalTargets,
      velocidade,
      max_workers: maxWorkers,
      started_at: nowIso,
    });

    // 1. Inclui imediatamente a interface local caso pertença ao alvo
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) continue;
      for (const info of entries) {
        if (info.family === 'IPv4' && !info.internal && matchesTarget(info.address)) {
          const mac = normalizeMacAddress(info.mac);
          if (mac && isUsableUnicastMac(mac)) {
            enqueueDiscovered({
              ip_address: info.address,
              mac_address: mac,
              is_local_host: true,
            });
          }
        }
      }
    }

    // 2. Executa motor nativo de alta velocidade (Win32 SendARP via Python ctypes ou .NET P/Invoke)
    const nativeRes = await runNativeNdjsonScanner({
      modo,
      subnet,
      ipInicial,
      ipFinal,
      maxWorkers,
      signal,
      onRawDevice: (ip, mac) => {
        enqueueDiscovered({ ip_address: ip, mac_address: mac });
      },
      onProgress: (checked, total) => {
        lastCheckedCount = checked;
        const safeTotal = total > 0 ? total : totalTargets;
        const pct = safeTotal > 0 ? Math.min(100, Math.round((checked / safeTotal) * 100)) : 0;
        callbacks?.onProgress?.({
          verificados: checked,
          total: safeTotal,
          encontrados: discoveredByMac.size,
          percentual: pct,
          velocidade,
          max_workers: maxWorkers,
          subnet,
          netmask: netmaskDisplay,
        });
      },
    });

    // 3. Fallback legado (somente se nem Python nem .NET SendARP puderam executar)
    if (!nativeRes.ok && !signal.aborted) {
      const hosts =
        modo === 'faixa' && ipInicial && ipFinal
          ? expandIpRangeHosts(ipInicial, ipFinal, MAX_ARP_RANGE_HOSTS)
          : expandCidrHosts(subnet, Math.min(totalTargets, 4096));
      let checkedFallback = 0;
      await runWithConcurrency(
        hosts,
        Math.min(maxWorkers, 64),
        async (ip) => {
          await quickPingForArpPopulation(ip, 220, signal);
          checkedFallback += 1;
          if (checkedFallback % 16 === 0 || checkedFallback === hosts.length) {
            const pct = hosts.length > 0 ? Math.min(100, Math.round((checkedFallback / hosts.length) * 100)) : 0;
            callbacks?.onProgress?.({
              verificados: checkedFallback,
              total: hosts.length,
              encontrados: discoveredByMac.size,
              percentual: pct,
              velocidade,
              max_workers: maxWorkers,
              subnet,
              netmask: netmaskDisplay,
            });
          }
        },
        signal,
      );
      const arpEntries = await readOsArpTable();
      for (const entry of arpEntries) {
        enqueueDiscovered(entry);
      }
      lastCheckedCount = checkedFallback;
    }

    // Aguarda conciliação final de todos os dispositivos descobertos
    await Promise.all(pendingReconciles);

    const interrupted = signal.aborted;
    const largeNote =
      !interrupted && modo === 'cidr' && cidrBounds && cidrBounds.totalHosts > MAX_ARP_RANGE_HOSTS
        ? `Sub-rede /${cidrBounds.prefix} (${prefixToNetmask(cidrBounds.prefix)}) limitada com segurança aos primeiros ${MAX_ARP_RANGE_HOSTS.toLocaleString('pt-BR')} hosts.`
        : undefined;
    const scanNote = interrupted
      ? `Varredura interrompida pelo usuário (${lastCheckedCount.toLocaleString('pt-BR')}/${totalTargets.toLocaleString('pt-BR')} IPs verificados). Exibindo ${discoveredByMac.size} dispositivo(s) encontrados.`
      : largeNote;

    const result = buildSnapshotResult(interrupted, scanNote);
    lastScanResult = result;
    return result;
  } finally {
    killActivePingChildren();
    if (activeScanController === controller) {
      activeScanController = null;
    }
  }
}
