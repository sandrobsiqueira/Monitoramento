import { execFile } from 'child_process';
import dgram from 'dgram';
import dns from 'dns';
import http from 'http';
import net from 'net';
import os from 'os';
import { performance } from 'perf_hooks';
import type {
  ArpScanResult,
  DiscoveredDevice,
  LocalSubnetOption,
} from '../types/models';
import { isValidCidrSubnet, normalizeMacAddress } from '../utils/validation';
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

export function expandCidrHosts(cidr: string): string[] {
  if (!isValidCidrSubnet(cidr)) return [];
  const [ipPart, prefixStr] = cidr.trim().split('/');
  const prefix = Number(prefixStr);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipToInt(ipPart) & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;

  const hosts: string[] = [];
  for (let addr = network + 1; addr < broadcast; addr += 1) {
    hosts.push(intToIp(addr));
  }
  return hosts;
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  if (!isValidCidrSubnet(cidr)) return false;
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return false;
  const [netIp, prefixStr] = cidr.trim().split('/');
  const prefix = Number(prefixStr);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((ipToInt(ip) & mask) >>> 0) === ((ipToInt(netIp) & mask) >>> 0);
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
      const clampedPrefix = Math.max(24, Math.min(30, rawPrefix));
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
  // Ignora multicast (224-239), broadcast (255), loopback (127), link-local zero (0)
  if (parts[0] === 0 || parts[0] === 127 || parts[0] >= 224) return false;
  if (parts[3] === 255 || parts[3] === 0) return false;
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

function quickPingForArpPopulation(ip: string): Promise<void> {
  const platform = process.platform;
  const args =
    platform === 'win32'
      ? ['-n', '1', '-w', '300', ip]
      : platform === 'darwin'
        ? ['-c', '1', '-W', '300', ip]
        : ['-c', '1', '-W', '1', ip];

  return new Promise((resolve) => {
    execFile('ping', args, { timeout: 900, windowsHide: true }, () => {
      resolve();
    });
  });
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;

  async function next(): Promise<void> {
    while (idx < items.length) {
      const current = idx;
      idx += 1;
      results[current] = await worker(items[current]);
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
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

export function getLastArpScanResult(): ArpScanResult | null {
  return lastScanResult;
}

export async function runArpDiscoveryScan(subnetInput?: string): Promise<ArpScanResult> {
  const startedAt = performance.now();
  const { defaultSubnet } = detectLocalSubnets();
  const subnet = subnetInput?.trim() || defaultSubnet;

  if (!isValidCidrSubnet(subnet)) {
    throw new Error('Sub-rede CIDR inválida. Use um formato entre /24 e /30 (ex.: 192.168.1.0/24).');
  }

  const hostsToSweep = expandCidrHosts(subnet);
  // 1. Varredura rápida paralela para popular a tabela ARP do sistema operacional
  await runWithConcurrency(hostsToSweep, 42, (ip) => quickPingForArpPopulation(ip));

  // 2. Leitura da tabela ARP do SO
  const arpEntries = await readOsArpTable();
  const byMac = new Map<string, RawArpEntry>();

  for (const entry of arpEntries) {
    if (!isIpInCidr(entry.ip_address, subnet)) continue;
    byMac.set(entry.mac_address, entry);
  }

  // 3. Inclui a própria interface local se pertencer à sub-rede varrida
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && isIpInCidr(info.address, subnet)) {
        const mac = normalizeMacAddress(info.mac);
        if (mac && isUsableUnicastMac(mac)) {
          byMac.set(mac, {
            ip_address: info.address,
            mac_address: mac,
            is_local_host: true,
          });
        }
      }
    }
  }

  const rawDevices = Array.from(byMac.values()).sort(
    (a, b) => ipToInt(a.ip_address) - ipToInt(b.ip_address),
  );

  const nowIso = new Date().toISOString();

  // 4. Resolução OUI + Fingerprinting (SNMP/HTTP/SSH/DNS) em paralelo
  const enriched = await runWithConcurrency(rawDevices, 10, async (entry): Promise<DiscoveredDevice> => {
    const [fabricante, fingerprint] = await Promise.all([
      resolveVendorFromMac(entry.mac_address, true),
      probeDeviceFingerprint(entry.ip_address, Boolean(entry.is_local_host)),
    ]);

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

      // Conciliação automática: atualiza IP (DHCP), ultima_verificacao e completa metadados vazios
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

      // Se o IP mudou por DHCP e está integrado ao monitoramento contínuo, atualiza também em network_assets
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
  });

  const result: ArpScanResult = {
    subnet,
    scanned_at: nowIso,
    duration_ms: Math.round(performance.now() - startedAt),
    summary: {
      total_found: enriched.length,
      pendentes: enriched.filter((d) => d.sync_status === 'pendente').length,
      cadastrados: enriched.filter((d) => d.sync_status === 'cadastrado').length,
      ips_atualizados: enriched.filter((d) => d.sync_status === 'ip_atualizado').length,
    },
    devices: enriched,
  };

  lastScanResult = result;
  return result;
}
