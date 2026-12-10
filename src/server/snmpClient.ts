import dgram from 'dgram';
import type { DiskPartitionMetric, SnmpVersion } from '../types/models';
import { normalizeDiskMountLabel } from '../utils/validation';
import { consolidateDiskMetrics, type ConsolidatedDiskSummary } from './hardwareMonitor';

export interface SnmpTarget {
  host: string;
  port: number;
  community: string;
  version: SnmpVersion;
}

export interface SnmpVarBind {
  oid: string;
  tag: number;
  value: number | bigint | string | null;
}

export interface SnmpResponsePacket {
  requestId: number;
  errorStatus: number;
  errorIndex: number;
  varbinds: SnmpVarBind[];
}

export type SnmpVendorProfile =
  | 'aruba_hp'
  | 'ruckus_brocade'
  | 'cisco'
  | 'enterasys_extreme'
  | 'fortigate'
  | 'ups'
  | 'mikrotik'
  | 'generic';

export interface SnmpTelemetryResult {
  ok: boolean;
  vendor: SnmpVendorProfile;
  sysName: string | null;
  sysDescr: string | null;
  sysObjectId: string | null;
  sysLocation: string | null;
  firmware: string | null;
  uptimeSec: number | null;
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
  activeInterfaces: number | null;
  error?: string;
}

// ============================================================
// ASN.1 BER ENCODER / DECODER FOR SNMP v1 & v2c (RFC 1157/3416)
// ============================================================

const TAG_INTEGER = 0x02;
const TAG_OCTET_STRING = 0x04;
const TAG_NULL = 0x05;
const TAG_OID = 0x06;
const TAG_SEQUENCE = 0x30;
const TAG_IP_ADDRESS = 0x40;
const TAG_COUNTER32 = 0x41;
const TAG_GAUGE32 = 0x42;
const TAG_TIMETICKS = 0x43;
const TAG_COUNTER64 = 0x46;
const TAG_NO_SUCH_OBJECT = 0x80;
const TAG_NO_SUCH_INSTANCE = 0x81;
const TAG_END_OF_MIB_VIEW = 0x82;
const PDU_GET_REQUEST = 0xa0;
const PDU_GET_NEXT_REQUEST = 0xa1;
const PDU_GET_RESPONSE = 0xa2;

let nextReqId = Math.floor(Math.random() * 0x3fffffff) + 1;
function allocateRequestId(): number {
  nextReqId = (nextReqId + 1) & 0x7fffffff;
  if (nextReqId === 0) nextReqId = 1;
  return nextReqId;
}

export function encodeLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let remaining = len;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function wrapTlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}

export function encodeInteger(num: number): Buffer {
  let n = Math.trunc(num);
  if (n === 0) return wrapTlv(TAG_INTEGER, Buffer.from([0]));

  const bytes: number[] = [];
  if (n > 0) {
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    if ((bytes[0] & 0x80) !== 0) bytes.unshift(0x00);
  } else {
    let remaining = n;
    while (remaining < -1 || bytes.length === 0) {
      bytes.unshift(remaining & 0xff);
      remaining >>= 8;
    }
    if ((bytes[0] & 0x80) === 0) bytes.unshift(0xff);
  }
  return wrapTlv(TAG_INTEGER, Buffer.from(bytes));
}

export function encodeOctetString(str: string): Buffer {
  return wrapTlv(TAG_OCTET_STRING, Buffer.from(str, 'utf8'));
}

export function encodeOid(oidStr: string): Buffer {
  const parts = oidStr
    .trim()
    .replace(/^\./, '')
    .split('.')
    .map((p) => Number(p));

  if (parts.length < 2 || parts.some((p) => !Number.isInteger(p) || p < 0)) {
    throw new Error(`OID inválido: ${oidStr}`);
  }

  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    if (val < 128) {
      out.push(val);
    } else {
      const encoded: number[] = [val & 0x7f];
      val = Math.floor(val / 128);
      while (val > 0) {
        encoded.unshift((val & 0x7f) | 0x80);
        val = Math.floor(val / 128);
      }
      out.push(...encoded);
    }
  }
  return wrapTlv(TAG_OID, Buffer.from(out));
}

export function encodeSnmpRequest(params: {
  pduType: typeof PDU_GET_REQUEST | typeof PDU_GET_NEXT_REQUEST;
  version: SnmpVersion;
  community: string;
  requestId: number;
  oids: string[];
}): Buffer {
  const versionInt = params.version === '1' ? 0 : 1;
  const varbindItems = params.oids.map((oid) =>
    wrapTlv(TAG_SEQUENCE, Buffer.concat([encodeOid(oid), Buffer.from([TAG_NULL, 0x00])])),
  );
  const varbindList = wrapTlv(TAG_SEQUENCE, Buffer.concat(varbindItems));

  const pduBody = Buffer.concat([
    encodeInteger(params.requestId),
    encodeInteger(0), // error-status
    encodeInteger(0), // error-index
    varbindList,
  ]);
  const pdu = wrapTlv(params.pduType, pduBody);

  const msgBody = Buffer.concat([
    encodeInteger(versionInt),
    encodeOctetString(params.community || 'public'),
    pdu,
  ]);
  return wrapTlv(TAG_SEQUENCE, msgBody);
}

interface TlvElement {
  tag: number;
  valueStart: number;
  valueEnd: number;
  nextOffset: number;
}

function readTlv(buf: Buffer, offset: number): TlvElement | null {
  if (offset + 2 > buf.length) return null;
  const tag = buf[offset];
  let cursor = offset + 1;
  let len = buf[cursor];
  cursor += 1;

  if ((len & 0x80) !== 0) {
    const numBytes = len & 0x7f;
    if (numBytes === 0 || numBytes > 4 || cursor + numBytes > buf.length) return null;
    len = 0;
    for (let i = 0; i < numBytes; i += 1) {
      len = (len << 8) | buf[cursor + i];
    }
    cursor += numBytes;
  }

  if (len < 0 || cursor + len > buf.length) return null;
  return {
    tag,
    valueStart: cursor,
    valueEnd: cursor + len,
    nextOffset: cursor + len,
  };
}

function decodeSignedInt(buf: Buffer, start: number, end: number): number {
  if (start >= end) return 0;
  let val = (buf[start] & 0x80) !== 0 ? -1 : 0;
  for (let i = start; i < end; i += 1) {
    val = (val << 8) | buf[i];
  }
  return val;
}

function decodeUnsignedBigInt(buf: Buffer, start: number, end: number): bigint {
  let val = 0n;
  for (let i = start; i < end; i += 1) {
    val = (val << 8n) | BigInt(buf[i]);
  }
  return val;
}

export function decodeOid(buf: Buffer, start: number, end: number): string {
  if (start >= end) return '';
  const first = buf[start];
  const parts: number[] = [Math.floor(first / 40), first % 40];
  let current = 0;
  for (let i = start + 1; i < end; i += 1) {
    const b = buf[i];
    current = current * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(current);
      current = 0;
    }
  }
  return parts.join('.');
}

export function decodeSnmpResponse(buf: Buffer): SnmpResponsePacket | null {
  const outer = readTlv(buf, 0);
  if (!outer || outer.tag !== TAG_SEQUENCE) return null;

  const verEl = readTlv(buf, outer.valueStart);
  if (!verEl || verEl.tag !== TAG_INTEGER) return null;

  const commEl = readTlv(buf, verEl.nextOffset);
  if (!commEl || commEl.tag !== TAG_OCTET_STRING) return null;

  const pduEl = readTlv(buf, commEl.nextOffset);
  if (!pduEl || pduEl.tag !== PDU_GET_RESPONSE) return null;

  const reqEl = readTlv(buf, pduEl.valueStart);
  if (!reqEl || reqEl.tag !== TAG_INTEGER) return null;
  const requestId = decodeSignedInt(buf, reqEl.valueStart, reqEl.valueEnd);

  const errStatusEl = readTlv(buf, reqEl.nextOffset);
  if (!errStatusEl || errStatusEl.tag !== TAG_INTEGER) return null;
  const errorStatus = decodeSignedInt(buf, errStatusEl.valueStart, errStatusEl.valueEnd);

  const errIndexEl = readTlv(buf, errStatusEl.nextOffset);
  if (!errIndexEl || errIndexEl.tag !== TAG_INTEGER) return null;
  const errorIndex = decodeSignedInt(buf, errIndexEl.valueStart, errIndexEl.valueEnd);

  const vbListEl = readTlv(buf, errIndexEl.nextOffset);
  if (!vbListEl || vbListEl.tag !== TAG_SEQUENCE) return null;

  const varbinds: SnmpVarBind[] = [];
  let cursor = vbListEl.valueStart;
  while (cursor < vbListEl.valueEnd) {
    const vbEl = readTlv(buf, cursor);
    if (!vbEl || vbEl.tag !== TAG_SEQUENCE) break;

    const oidEl = readTlv(buf, vbEl.valueStart);
    if (!oidEl || oidEl.tag !== TAG_OID) break;
    const oid = decodeOid(buf, oidEl.valueStart, oidEl.valueEnd);

    const valEl = readTlv(buf, oidEl.nextOffset);
    if (!valEl) break;

    let value: number | bigint | string | null = null;
    switch (valEl.tag) {
      case TAG_INTEGER:
        value = decodeSignedInt(buf, valEl.valueStart, valEl.valueEnd);
        break;
      case TAG_COUNTER32:
      case TAG_GAUGE32:
      case TAG_TIMETICKS:
        value = Number(decodeUnsignedBigInt(buf, valEl.valueStart, valEl.valueEnd));
        break;
      case TAG_COUNTER64:
        value = decodeUnsignedBigInt(buf, valEl.valueStart, valEl.valueEnd);
        break;
      case TAG_OCTET_STRING:
        value = buf
          .subarray(valEl.valueStart, valEl.valueEnd)
          .toString('utf8')
          .replace(/\0/g, '')
          .replace(/[\r\n\t]+/g, ' ')
          .replace(/\s{2,}/g, ' ')
          .trim();
        break;
      case TAG_OID:
        value = decodeOid(buf, valEl.valueStart, valEl.valueEnd);
        break;
      case TAG_IP_ADDRESS:
        if (valEl.valueEnd - valEl.valueStart === 4) {
          value = `${buf[valEl.valueStart]}.${buf[valEl.valueStart + 1]}.${buf[valEl.valueStart + 2]}.${buf[valEl.valueStart + 3]}`;
        }
        break;
      case TAG_NULL:
      case TAG_NO_SUCH_OBJECT:
      case TAG_NO_SUCH_INSTANCE:
      case TAG_END_OF_MIB_VIEW:
      default:
        value = null;
        break;
    }

    varbinds.push({ oid, tag: valEl.tag, value });
    cursor = vbEl.nextOffset;
  }

  return { requestId, errorStatus, errorIndex, varbinds };
}

// ============================================================
// UDP TRANSPORT: SNMP GET & WALK
// ============================================================

function sendSnmpUdp(
  target: SnmpTarget,
  packet: Buffer,
  expectedRequestId: number,
  timeoutMs: number,
): Promise<SnmpResponsePacket | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;

    const finish = (res: SnmpResponsePacket | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(res);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on('error', () => finish(null));
    socket.on('message', (msg) => {
      const decoded = decodeSnmpResponse(msg);
      if (decoded && decoded.requestId === expectedRequestId) {
        finish(decoded);
      }
    });

    socket.send(packet, target.port || 161, target.host, (err) => {
      if (err) finish(null);
    });
  });
}

function isValidVarBind(vb: SnmpVarBind | undefined): vb is SnmpVarBind {
  if (!vb) return false;
  if (
    vb.tag === TAG_NO_SUCH_OBJECT ||
    vb.tag === TAG_NO_SUCH_INSTANCE ||
    vb.tag === TAG_END_OF_MIB_VIEW ||
    vb.tag === TAG_NULL
  ) {
    return false;
  }
  return vb.value !== null && vb.value !== undefined;
}

export async function snmpGet(
  target: SnmpTarget,
  oids: string[],
  timeoutMs = 1400,
): Promise<SnmpVarBind[] | null> {
  if (oids.length === 0) return [];
  const requestId = allocateRequestId();
  const packet = encodeSnmpRequest({
    pduType: PDU_GET_REQUEST,
    version: target.version,
    community: target.community,
    requestId,
    oids,
  });
  const res = await sendSnmpUdp(target, packet, requestId, timeoutMs);
  if (!res) return null;

  // Em SNMPv1 ou agentes estritos, errorStatus != 0 invalida o pacote inteiro:
  // fazemos fallback individual por OID para nunca abortar as demais métricas.
  if (res.errorStatus !== 0) {
    if (oids.length > 1) {
      const results: SnmpVarBind[] = [];
      for (const oid of oids) {
        const single = await snmpGet(target, [oid], Math.min(timeoutMs, 850));
        if (single && single.length > 0) {
          results.push(single[0]);
        }
      }
      return results;
    }
    return [];
  }

  return res.varbinds;
}

export async function snmpWalk(
  target: SnmpTarget,
  baseOid: string,
  maxRows = 48,
  timeoutMs = 1100,
): Promise<SnmpVarBind[]> {
  const results: SnmpVarBind[] = [];
  const prefix = `${baseOid}.`;
  let currentOid = baseOid;

  for (let i = 0; i < maxRows; i += 1) {
    const requestId = allocateRequestId();
    const packet = encodeSnmpRequest({
      pduType: PDU_GET_NEXT_REQUEST,
      version: target.version,
      community: target.community,
      requestId,
      oids: [currentOid],
    });
    const res = await sendSnmpUdp(target, packet, requestId, timeoutMs);
    if (!res || res.errorStatus !== 0 || res.varbinds.length === 0) break;

    const vb = res.varbinds[0];
    if (
      !vb.oid ||
      vb.oid === currentOid ||
      vb.tag === TAG_END_OF_MIB_VIEW ||
      vb.tag === TAG_NO_SUCH_OBJECT ||
      vb.tag === TAG_NO_SUCH_INSTANCE ||
      !vb.oid.startsWith(prefix)
    ) {
      break;
    }

    results.push(vb);
    currentOid = vb.oid;
  }

  return results;
}

// ============================================================
// VENDOR DETECTION & FIRMWARE PARSING
// ============================================================

export function detectSnmpVendor(
  sysObjectId: string | null,
  sysDescr: string | null,
): SnmpVendorProfile {
  const oid = (sysObjectId ?? '').replace(/^\./, '').trim();
  const descr = (sysDescr ?? '').toLowerCase();

  // Aruba / HP / HPE (ProCurve .11, Aruba Networks .14823, AOS-CX .47196, Comware/H3C .25506, FastPath/1920S/1930 .4413/.11)
  if (
    oid.startsWith('1.3.6.1.4.1.11.') ||
    oid.startsWith('1.3.6.1.4.1.14823.') ||
    oid.startsWith('1.3.6.1.4.1.47196.') ||
    oid.startsWith('1.3.6.1.4.1.25506.') ||
    /\b(aruba|procurve|hp\s|hpe\s|hewlett|comware|officeconnect|instant\s*on|aos-cx|aos-s|jl\d{3}|j\d{4}[a-z]?)\b/.test(
      descr,
    )
  ) {
    return 'aruba_hp';
  }

  // Ruckus / Brocade / Foundry (.1991, Ruckus Wireless .25053)
  if (
    oid.startsWith('1.3.6.1.4.1.1991.') ||
    oid.startsWith('1.3.6.1.4.1.25053.') ||
    /\b(ruckus|brocade|fastiron|foundry|icx\s?\d+)\b/.test(descr)
  ) {
    return 'ruckus_brocade';
  }

  // Cisco (.9)
  if (
    oid.startsWith('1.3.6.1.4.1.9.') ||
    /\b(cisco|catalyst|nexus|nx-os|ios-xe|sg\d{3}|cbs\d{3})\b/.test(descr)
  ) {
    return 'cisco';
  }

  // Enterasys (.5624) / Extreme Networks (.1916)
  if (
    oid.startsWith('1.3.6.1.4.1.5624.') ||
    oid.startsWith('1.3.6.1.4.1.1916.') ||
    /\b(enterasys|extreme\s?networks|extremexos|exos|voss|securestack)\b/.test(descr)
  ) {
    return 'enterasys_extreme';
  }

  // Firewalls FortiGate / Fortinet (.12356)
  if (
    oid.startsWith('1.3.6.1.4.1.12356.') ||
    /\b(fortigate|fortios|fortinet|fg\d{2,4}[a-z]?)\b/.test(descr)
  ) {
    return 'fortigate';
  }

  // Nobreaks / UPS: APC PowerNet-MIB (.318) e Padrão RFC 1628 UPS-MIB (1.3.6.1.2.1.33)
  if (
    oid.startsWith('1.3.6.1.4.1.318.') ||
    oid.startsWith('1.3.6.1.2.1.33') ||
    /\b(smart-ups|symmetra|apc\s|powernet|nobreak|no-break|\bups\b|eaton\s|liebert|vertiv|cyberpower|tripp\s*lite|nhs\s|ragtech)\b/.test(
      descr,
    )
  ) {
    return 'ups';
  }

  // MikroTik (.14988)
  if (oid.startsWith('1.3.6.1.4.1.14988.') || /\b(mikrotik|routeros|swos)\b/.test(descr)) {
    return 'mikrotik';
  }

  return 'generic';
}

export function extractFirmwareFromSysDescr(sysDescr: string | null): string | null {
  if (!sysDescr) return null;
  const text = sysDescr.trim();
  if (!text) return null;

  const patterns: RegExp[] = [
    // Aruba / HP AOS-S: "revision WC.16.11.0018" ou "YA.16.10.0020"
    /\brevision\s+([A-Za-z]{1,4}\.\d+(?:\.\d+)+)/i,
    // Aruba AOS-CX: "FL.10.12.1000" / "GL.10.09..."
    /\b([A-Z]{2}\.\d{2}\.\d{2}\.\d{3,4}[A-Za-z0-9._-]*)/,
    // Cisco IOS / NX-OS: "Version 15.2(7)E6" / "Version 17.9.4a"
    /\bversion\s+([0-9]+(?:\.[0-9]+)+(?:[()a-zA-Z0-9._-]+)?)/i,
    // Ruckus / Brocade: "Version 08.0.95gT213" / "FI 09.0.10"
    /\b(0?\d+\.\d+\.\d+[a-zA-Z0-9_-]*)\b/,
    // ExtremeXOS / Enterasys: "ExtremeXOS version 31.7.1.4" / "Firmware 06.81.03"
    /\bfirmware(?:\s+version)?\s+([0-9]+(?:\.[0-9]+)+[a-zA-Z0-9._-]*)/i,
    // MikroTik: "RouterOS 7.14.2"
    /\b(?:routeros|swos)\s+v?([0-9]+(?:\.[0-9]+)+[a-zA-Z0-9._-]*)/i,
    // Genérico: "v1.2.3"
    /\bv(\d+\.\d+(?:\.\d+)*[a-zA-Z0-9._-]*)\b/i,
  ];

  for (const regex of patterns) {
    const m = regex.exec(text);
    if (m && m[1]) {
      return m[1].replace(/[,;)]+$/, '').trim();
    }
  }
  return null;
}

// ============================================================
// MULTI-VENDOR TELEMETRY COLLECTOR (CPU, MEM, TEMP, TRAFFIC)
// ============================================================

interface TrafficCounterSnapshot {
  inBytes: bigint;
  outBytes: bigint;
  timestampMs: number;
  is64Bit: boolean;
}

const previousTrafficByAsset = new Map<number, TrafficCounterSnapshot>();

export function clearSnmpTrafficBaseline(assetId: number): void {
  previousTrafficByAsset.delete(assetId);
}

export function computeCounterDeltaBytes(
  prev: bigint,
  curr: bigint,
  is64Bit: boolean,
): bigint {
  if (curr >= prev) return curr - prev;
  // Trata wraparound de contador de 32 bits (Counter32)
  if (!is64Bit) {
    const wrap32 = 0x100000000n;
    if (prev < wrap32 && curr < wrap32) {
      return wrap32 - prev + curr;
    }
  }
  return 0n;
}

function asNumber(val: SnmpVarBind['value'] | undefined): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'bigint') return Number(val);
  if (typeof val === 'string') {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asBigInt(val: SnmpVarBind['value'] | undefined): bigint | null {
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return BigInt(Math.trunc(val));
  }
  return null;
}

function clampPct(value: number): number | null {
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return Number(value.toFixed(1));
}

async function safeMetric<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

async function getSingleNumber(
  target: SnmpTarget,
  oid: string,
  timeoutMs = 950,
): Promise<number | null> {
  const res = await snmpGet(target, [oid], timeoutMs);
  if (!res || res.length === 0) return null;
  const vb = res.find((v) => v.oid === oid);
  if (!isValidVarBind(vb)) return null;
  return asNumber(vb.value);
}

async function walkAveragePercent(
  target: SnmpTarget,
  baseOid: string,
  options?: { divideBy10IfOver100?: boolean; maxRows?: number },
): Promise<number | null> {
  const rows = await snmpWalk(target, baseOid, options?.maxRows ?? 32, 950);
  const values: number[] = [];
  for (const vb of rows) {
    if (!isValidVarBind(vb)) continue;
    let num = asNumber(vb.value);
    if (num === null) continue;
    if (options?.divideBy10IfOver100 && num > 100 && num <= 1000) {
      num = num / 10;
    }
    if (num >= 0 && num <= 100) {
      values.push(num);
    }
  }
  if (values.length === 0) return null;
  const avg = values.reduce((acc, n) => acc + n, 0) / values.length;
  return clampPct(avg);
}

// ---------- GENERIC FALLBACK COLLECTORS ----------

async function collectCpuGeneric(target: SnmpTarget): Promise<number | null> {
  // 1. HOST-RESOURCES-MIB: hrProcessorLoad (média de todos os núcleos)
  const hrAvg = await walkAveragePercent(target, '1.3.6.1.2.1.25.3.3.1.2', { maxRows: 32 });
  if (hrAvg !== null) return hrAvg;

  // 2. UCD-SNMP-MIB: ssCpuIdle (Linux / Ubiquiti / pfSense)
  const idle = await getSingleNumber(target, '1.3.6.1.4.1.2021.11.11.0', 900);
  if (idle !== null && idle >= 0 && idle <= 100) {
    return clampPct(100 - idle);
  }
  return null;
}

async function collectMemoryGeneric(target: SnmpTarget): Promise<number | null> {
  // 1. HOST-RESOURCES-MIB: hrStorageTable filtrando RAM física (Windows, Câmeras IP Linux, MikroTik, Switches)
  const types = await snmpWalk(target, '1.3.6.1.2.1.25.2.3.1.2', 24, 900);
  const ramEntries = types.filter((vb) => vb.value === '1.3.6.1.2.1.25.2.1.2');
  for (const ramEntry of ramEntries) {
    const idx = ramEntry.oid.split('.').pop();
    if (!idx) continue;
    const details = await snmpGet(
      target,
      [`1.3.6.1.2.1.25.2.3.1.5.${idx}`, `1.3.6.1.2.1.25.2.3.1.6.${idx}`],
      900,
    );
    if (details) {
      const size = asNumber(details.find((v) => v.oid.endsWith(`.5.${idx}`))?.value);
      const used = asNumber(details.find((v) => v.oid.endsWith(`.6.${idx}`))?.value);
      if (size !== null && size > 0 && used !== null && used >= 0) {
        const pct = clampPct(Math.min(100, Math.max(0, (used / size) * 100)));
        if (pct !== null) return pct;
      }
    }
  }

  // 2. Fallback: UCD-SNMP-MIB (Câmeras IP Linux embarcado, Linux/BSD, Ubiquiti, pfSense)
  const ucd = await snmpGet(
    target,
    [
      '1.3.6.1.4.1.2021.4.5.0', // memTotalReal
      '1.3.6.1.4.1.2021.4.6.0', // memAvailReal
      '1.3.6.1.4.1.2021.4.14.0', // memBuffer
      '1.3.6.1.4.1.2021.4.15.0', // memCached
    ],
    950,
  );
  if (ucd) {
    const total = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.5.0')?.value);
    const avail = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.6.0')?.value);
    if (total !== null && total > 0 && avail !== null && avail >= 0) {
      const buffer = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.14.0')?.value) ?? 0;
      const cached = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.15.0')?.value) ?? 0;
      const effectiveFree = Math.min(total, avail + Math.max(0, buffer) + Math.max(0, cached));
      const pct = clampPct(((total - effectiveFree) / total) * 100);
      if (pct !== null) return pct;
    }
  }

  return null;
}

async function collectEntitySensorTemperature(target: SnmpTarget): Promise<number | null> {
  // ENTITY-SENSOR-MIB (RFC 3433):
  // .1 = entPhySensorType (8 = celsius)
  // .2 = entPhySensorScale (8 = milli, 9 = units)
  // .3 = entPhySensorPrecision (casas decimais)
  // .4 = entPhySensorValue
  const types = await snmpWalk(target, '1.3.6.1.2.1.99.1.1.1.1', 40, 900);
  const celsiusIndices = types
    .filter((vb) => isValidVarBind(vb) && asNumber(vb.value) === 8)
    .map((vb) => vb.oid.split('.').pop() ?? '')
    .filter(Boolean);

  if (celsiusIndices.length > 0) {
    for (const idx of celsiusIndices.slice(0, 6)) {
      const details = await snmpGet(
        target,
        [
          `1.3.6.1.2.1.99.1.1.1.2.${idx}`,
          `1.3.6.1.2.1.99.1.1.1.3.${idx}`,
          `1.3.6.1.2.1.99.1.1.1.4.${idx}`,
        ],
        850,
      );
      if (!details) continue;
      const scale = asNumber(details.find((v) => v.oid.endsWith(`.2.${idx}`))?.value);
      const precision = asNumber(details.find((v) => v.oid.endsWith(`.3.${idx}`))?.value) ?? 0;
      const rawVal = asNumber(details.find((v) => v.oid.endsWith(`.4.${idx}`))?.value);
      if (rawVal === null || rawVal <= 0) continue;

      let celsius = rawVal;
      if (scale === 8) {
        // milli-celsius
        celsius = rawVal / 1000;
      } else if (precision > 0 && precision <= 4) {
        celsius = rawVal / Math.pow(10, precision);
      } else if (rawVal > 1000) {
        celsius = rawVal / 1000;
      } else if (rawVal > 150) {
        celsius = rawVal / 10;
      }

      if (celsius >= 5 && celsius <= 130) {
        return Number(celsius.toFixed(1));
      }
    }
  }

  // Fallback direto em entPhySensorValue quando o agente só expõe .4
  const rawVals = await snmpWalk(target, '1.3.6.1.2.1.99.1.1.1.4', 16, 850);
  for (const vb of rawVals) {
    if (!isValidVarBind(vb)) continue;
    const raw = asNumber(vb.value);
    if (raw === null) continue;
    const celsius = raw > 1000 ? raw / 1000 : raw > 150 ? raw / 10 : raw;
    if (celsius >= 10 && celsius <= 120) {
      return Number(celsius.toFixed(1));
    }
  }

  return null;
}

async function collectTemperatureGeneric(target: SnmpTarget): Promise<number | null> {
  const entityTemp = await collectEntitySensorTemperature(target);
  if (entityTemp !== null) return entityTemp;

  const res = await snmpGet(
    target,
    [
      '1.3.6.1.4.1.14988.1.1.3.10.0', // MikroTik mtxrHlTemperature (décimos de °C)
      '1.3.6.1.4.1.14988.1.1.3.11.0', // MikroTik mtxrHlProcessorTemperature (décimos de °C)
      '1.3.6.1.4.1.2021.13.16.2.1.3.1', // LM-SENSORS-MIB (miligraus °C)
    ],
    900,
  );
  if (!res) return null;

  for (const vb of res) {
    if (!isValidVarBind(vb)) continue;
    const raw = asNumber(vb.value);
    if (raw === null || raw <= 0) continue;

    let celsius = raw;
    if (vb.oid.startsWith('1.3.6.1.4.1.14988.')) {
      celsius = raw > 150 ? raw / 10 : raw;
    } else if (vb.oid.startsWith('1.3.6.1.4.1.2021.13.')) {
      celsius = raw > 1000 ? raw / 1000 : raw;
    }
    if (celsius >= 5 && celsius <= 130) {
      return Number(celsius.toFixed(1));
    }
  }
  return null;
}

// ---------- ARUBA / HP (AOS-S, PROCURVE, AOS-CX, FASTPATH, COMWARE) ----------

async function collectCpuArubaHp(target: SnmpTarget): Promise<number | null> {
  // 1. AOS-S / ProCurve / Aruba 2530 / 2930F / 3810 / 5400R: hpSwitchCpuStat
  const hpCpu = await getSingleNumber(target, '1.3.6.1.4.1.11.2.14.11.5.1.9.6.1.0', 950);
  if (hpCpu !== null && hpCpu >= 0 && hpCpu <= 100) {
    return clampPct(hpCpu);
  }

  // 2. Aruba AOS-CX (arubaWiredSystemInfoCpu)
  const aosCxCpu = await walkAveragePercent(target, '1.3.6.1.4.1.47196.4.1.1.3.22.1.0.1.1.2', {
    maxRows: 16,
  });
  if (aosCxCpu !== null) return aosCxCpu;

  // 3. HPE OfficeConnect / Instant On 1920S / 1930 (Broadcom FastPath string "5 Secs ( 12.34% )")
  const fastPathRes = await snmpGet(target, ['1.3.6.1.4.1.4413.1.1.1.1.4.9.0'], 900);
  if (fastPathRes && fastPathRes.length > 0 && isValidVarBind(fastPathRes[0])) {
    const raw = fastPathRes[0].value;
    if (typeof raw === 'string') {
      const m = /5\s*secs?\s*\(\s*([\d.]+)\s*%/i.exec(raw) || /([\d.]+)\s*%/.exec(raw);
      if (m) {
        const pct = clampPct(Number(m[1]));
        if (pct !== null) return pct;
      }
    } else {
      const n = asNumber(raw);
      if (n !== null) {
        const pct = clampPct(n);
        if (pct !== null) return pct;
      }
    }
  }

  // 4. HPE Comware / H3C (hh3cEntityExtCpuUsage)
  const comwareCpu = await walkAveragePercent(target, '1.3.6.1.4.1.25506.2.6.1.1.1.1.6', {
    maxRows: 24,
  });
  if (comwareCpu !== null) return comwareCpu;

  // 5. Fallback: HOST-RESOURCES-MIB (hrProcessorLoad) e genérico
  return collectCpuGeneric(target);
}

async function collectMemoryArubaHp(target: SnmpTarget): Promise<number | null> {
  // 1. AOS-S / ProCurve: hpLocalMemTable
  // .5 = hpLocalMemTotalBytes, .6 = hpLocalMemFreeBytes, .7 = hpLocalMemAllocBytes
  const direct = await snmpGet(
    target,
    [
      '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.5.1',
      '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.6.1',
      '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.7.1',
    ],
    950,
  );
  if (direct) {
    const total = asNumber(
      direct.find((v) => v.oid === '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.5.1')?.value,
    );
    const free = asNumber(
      direct.find((v) => v.oid === '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.6.1')?.value,
    );
    const alloc = asNumber(
      direct.find((v) => v.oid === '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.7.1')?.value,
    );
    if (total !== null && total > 0) {
      if (alloc !== null && alloc >= 0) {
        const pct = clampPct((alloc / total) * 100);
        if (pct !== null) return pct;
      }
      if (free !== null && free >= 0 && free <= total) {
        const pct = clampPct(((total - free) / total) * 100);
        if (pct !== null) return pct;
      }
    }
  }

  // Fallback walk em hpLocalMemTable (suporte a stacks / múltiplos slots / índices diferentes de .1)
  const [totalRows, allocRows, freeRows] = await Promise.all([
    snmpWalk(target, '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.5', 16, 900),
    snmpWalk(target, '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.7', 16, 900),
    snmpWalk(target, '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.6', 16, 900),
  ]);
  if (totalRows.length > 0) {
    let sumTotal = 0;
    let sumAlloc = 0;
    let sumFree = 0;
    for (const r of totalRows) {
      const n = asNumber(r.value);
      if (n !== null && n > 0) sumTotal += n;
    }
    for (const r of allocRows) {
      const n = asNumber(r.value);
      if (n !== null && n >= 0) sumAlloc += n;
    }
    for (const r of freeRows) {
      const n = asNumber(r.value);
      if (n !== null && n >= 0) sumFree += n;
    }
    if (sumTotal > 0) {
      if (allocRows.length > 0 && sumAlloc >= 0) {
        const pct = clampPct((sumAlloc / sumTotal) * 100);
        if (pct !== null) return pct;
      }
      if (freeRows.length > 0 && sumFree >= 0 && sumFree <= sumTotal) {
        const pct = clampPct(((sumTotal - sumFree) / sumTotal) * 100);
        if (pct !== null) return pct;
      }
    }
  }

  // 2. Aruba AOS-CX (arubaWiredSystemInfoMemory)
  const aosCxMem = await walkAveragePercent(target, '1.3.6.1.4.1.47196.4.1.1.3.22.1.0.1.1.3', {
    maxRows: 16,
  });
  if (aosCxMem !== null) return aosCxMem;

  // 3. HPE FastPath / 1920S / 1930 (free & total memory)
  const fpMem = await snmpGet(
    target,
    ['1.3.6.1.4.1.4413.1.1.1.1.4.1.0', '1.3.6.1.4.1.4413.1.1.1.1.4.2.0'],
    900,
  );
  if (fpMem) {
    const free = asNumber(fpMem.find((v) => v.oid === '1.3.6.1.4.1.4413.1.1.1.1.4.1.0')?.value);
    const total = asNumber(fpMem.find((v) => v.oid === '1.3.6.1.4.1.4413.1.1.1.1.4.2.0')?.value);
    if (total !== null && total > 0 && free !== null && free >= 0 && free <= total) {
      const pct = clampPct(((total - free) / total) * 100);
      if (pct !== null) return pct;
    }
  }

  // 4. HPE Comware / H3C (hh3cEntityExtMemUsage)
  const comwareMem = await walkAveragePercent(target, '1.3.6.1.4.1.25506.2.6.1.1.1.1.8', {
    maxRows: 24,
  });
  if (comwareMem !== null) return comwareMem;

  // 5. Fallback: HOST-RESOURCES-MIB (hrStorageTable)
  return collectMemoryGeneric(target);
}

async function collectTemperatureArubaHp(target: SnmpTarget): Promise<number | null> {
  // 1. ENTITY-SENSOR-MIB (RFC 3433)
  const entityTemp = await collectEntitySensorTemperature(target);
  if (entityTemp !== null) return entityTemp;

  // 2. Aruba AOS-CX (arubaWiredTempSensorTemperature em miligraus)
  const aosCxTemps = await snmpWalk(target, '1.3.6.1.4.1.47196.4.1.1.3.11.3.1.1.7', 16, 900);
  for (const vb of aosCxTemps) {
    if (!isValidVarBind(vb)) continue;
    const raw = asNumber(vb.value);
    if (raw === null || raw <= 0) continue;
    const celsius = raw > 1000 ? raw / 1000 : raw > 150 ? raw / 10 : raw;
    if (celsius >= 10 && celsius <= 120) {
      return Number(celsius.toFixed(1));
    }
  }

  // 3. hpicfSensorTable (1.3.6.1.4.1.11.2.14.11.1.2.6.1.4)
  // Nota: em alguns modelos AOS-S, .4 retorna status enum (1=unknown..5=notPresent);
  // filtramos estritamente valores plausíveis de temperatura (>= 10°C e <= 120°C)
  // para nunca confundir status enum "4 (good)" com 4°C.
  const hpSensors = await snmpWalk(target, '1.3.6.1.4.1.11.2.14.11.1.2.6.1.4', 16, 900);
  for (const vb of hpSensors) {
    if (!isValidVarBind(vb)) continue;
    const raw = asNumber(vb.value);
    if (raw !== null && raw >= 10 && raw <= 120) {
      return Number(raw.toFixed(1));
    }
  }

  // 4. HPE Comware / H3C (hh3cEntityExtTemperature)
  const comwareTemps = await snmpWalk(target, '1.3.6.1.4.1.25506.2.6.1.1.1.1.12', 16, 900);
  for (const vb of comwareTemps) {
    if (!isValidVarBind(vb)) continue;
    const raw = asNumber(vb.value);
    if (raw !== null && raw >= 10 && raw <= 120) {
      return Number(raw.toFixed(1));
    }
  }

  return null;
}

// ---------- RUCKUS / BROCADE (ICX / FASTIRON) ----------

async function collectCpuRuckusBrocade(target: SnmpTarget): Promise<number | null> {
  // 1. snAgGblCpuUtilData (.35.0)
  const direct = await getSingleNumber(target, '1.3.6.1.4.1.1991.1.1.2.1.35.0', 950);
  if (direct !== null) {
    const pct = clampPct(direct);
    if (pct !== null) return pct;
  }

  // 2. Fallback: snAgCpuUtilTable (.11.1.1.4)
  const tableAvg = await walkAveragePercent(target, '1.3.6.1.4.1.1991.1.1.2.11.1.1.4', {
    maxRows: 24,
  });
  if (tableAvg !== null) return tableAvg;

  return collectCpuGeneric(target);
}

async function collectMemoryRuckusBrocade(target: SnmpTarget): Promise<number | null> {
  // snAgGblDynMemUtil (.53.0) — já retorna percentual (0..100)
  const direct = await getSingleNumber(target, '1.3.6.1.4.1.1991.1.1.2.1.53.0', 950);
  if (direct !== null) {
    const pct = clampPct(direct);
    if (pct !== null) return pct;
  }
  return collectMemoryGeneric(target);
}

async function collectTemperatureRuckusBrocade(target: SnmpTarget): Promise<number | null> {
  // snChasActualTemperature (.1.1.1.18.0) reporta em unidades de 0.5°C -> dividir por 2
  const raw = await getSingleNumber(target, '1.3.6.1.4.1.1991.1.1.1.1.18.0', 950);
  if (raw !== null && raw > 0) {
    const celsius = raw / 2;
    if (celsius >= 5 && celsius <= 130) {
      return Number(celsius.toFixed(1));
    }
  }
  return collectTemperatureGeneric(target);
}

// ---------- CISCO (IOS / CATALYST / NEXUS / SMALL BUSINESS) ----------

async function collectCpuCisco(target: SnmpTarget): Promise<number | null> {
  // 1. CISCO-PROCESS-MIB: cpmCPUTotal1minRev (.7), cpmCPUTotal5minRev (.8), cpmCPUTotal5secRev (.6)
  for (const baseOid of [
    '1.3.6.1.4.1.9.9.109.1.1.1.1.7',
    '1.3.6.1.4.1.9.9.109.1.1.1.1.8',
    '1.3.6.1.4.1.9.9.109.1.1.1.1.6',
    '1.3.6.1.4.1.9.9.109.1.1.1.1.3',
  ]) {
    const avg = await walkAveragePercent(target, baseOid, { maxRows: 16 });
    if (avg !== null) return avg;
  }

  // 2. Fallback: OLD-CISCO-CPU-MIB avgBusy1 (.9.2.1.56.0)
  const legacy = await getSingleNumber(target, '1.3.6.1.4.1.9.2.1.56.0', 900);
  if (legacy !== null) {
    const pct = clampPct(legacy);
    if (pct !== null) return pct;
  }

  return collectCpuGeneric(target);
}

async function collectMemoryCisco(target: SnmpTarget): Promise<number | null> {
  // CISCO-MEMORY-POOL-MIB: .5 = Used, .6 = Free -> Used / (Used + Free) * 100
  const direct = await snmpGet(
    target,
    ['1.3.6.1.4.1.9.9.48.1.1.1.5.1', '1.3.6.1.4.1.9.9.48.1.1.1.6.1'],
    950,
  );
  if (direct) {
    const used = asNumber(direct.find((v) => v.oid === '1.3.6.1.4.1.9.9.48.1.1.1.5.1')?.value);
    const free = asNumber(direct.find((v) => v.oid === '1.3.6.1.4.1.9.9.48.1.1.1.6.1')?.value);
    if (used !== null && free !== null && used >= 0 && free >= 0 && used + free > 0) {
      const pct = clampPct((used / (used + free)) * 100);
      if (pct !== null) return pct;
    }
  }

  // Walk fallback para pools com índice diferente de .1
  const [usedRows, freeRows] = await Promise.all([
    snmpWalk(target, '1.3.6.1.4.1.9.9.48.1.1.1.5', 16, 900),
    snmpWalk(target, '1.3.6.1.4.1.9.9.48.1.1.1.6', 16, 900),
  ]);
  if (usedRows.length > 0 && freeRows.length > 0) {
    const freeByIdx = new Map<string, number>();
    for (const r of freeRows) {
      const idx = r.oid.split('.').pop() ?? '';
      const val = asNumber(r.value);
      if (idx && val !== null && val >= 0) freeByIdx.set(idx, val);
    }
    let sumUsed = 0;
    let sumFree = 0;
    for (const r of usedRows) {
      const idx = r.oid.split('.').pop() ?? '';
      const usedVal = asNumber(r.value);
      const freeVal = freeByIdx.get(idx);
      if (usedVal !== null && usedVal >= 0 && freeVal !== undefined) {
        sumUsed += usedVal;
        sumFree += freeVal;
      }
    }
    if (sumUsed + sumFree > 0) {
      const pct = clampPct((sumUsed / (sumUsed + sumFree)) * 100);
      if (pct !== null) return pct;
    }
  }

  return collectMemoryGeneric(target);
}

async function collectTemperatureCisco(target: SnmpTarget): Promise<number | null> {
  // CISCO-ENVMON-MIB: ciscoEnvMonTemperatureStatusValue (.13.1.3.1.3)
  const rows = await snmpWalk(target, '1.3.6.1.4.1.9.9.13.1.3.1.3', 16, 900);
  for (const vb of rows) {
    if (!isValidVarBind(vb)) continue;
    const raw = asNumber(vb.value);
    if (raw !== null && raw >= 5 && raw <= 130) {
      return Number(raw.toFixed(1));
    }
  }
  return collectTemperatureGeneric(target);
}

// ---------- ENTERASYS / EXTREME NETWORKS ----------

async function collectCpuEnterasysExtreme(target: SnmpTarget): Promise<number | null> {
  // 1. Enterasys: etsysResourceCpuLoad5min (.5624.1.2.49.1.1.1.1.4) — pode retornar décimos de % (0..1000)
  const enterasysCpu = await walkAveragePercent(target, '1.3.6.1.4.1.5624.1.2.49.1.1.1.1.4', {
    divideBy10IfOver100: true,
    maxRows: 16,
  });
  if (enterasysCpu !== null) return enterasysCpu;

  // 2. Extreme Networks: extremeCpuMonitorTotalUtilization (.1916.1.32.1.2.0)
  const extremeCpu = await getSingleNumber(target, '1.3.6.1.4.1.1916.1.32.1.2.0', 950);
  if (extremeCpu !== null) {
    const pct = clampPct(extremeCpu);
    if (pct !== null) return pct;
  }

  return collectCpuGeneric(target);
}

async function collectMemoryEnterasysExtreme(target: SnmpTarget): Promise<number | null> {
  // 1. Enterasys: etsysResourceStorageTable (.5624.1.2.49.1.3.1.1.4 Total e .5 Free)
  const [entSizeRows, entFreeRows] = await Promise.all([
    snmpWalk(target, '1.3.6.1.4.1.5624.1.2.49.1.3.1.1.4', 16, 900),
    snmpWalk(target, '1.3.6.1.4.1.5624.1.2.49.1.3.1.1.5', 16, 900),
  ]);
  if (entSizeRows.length > 0 && entFreeRows.length > 0) {
    let sumTotal = 0;
    let sumFree = 0;
    for (const r of entSizeRows) {
      const v = asNumber(r.value);
      if (v !== null && v > 0) sumTotal += v;
    }
    for (const r of entFreeRows) {
      const v = asNumber(r.value);
      if (v !== null && v >= 0) sumFree += v;
    }
    if (sumTotal > 0 && sumFree <= sumTotal) {
      const pct = clampPct(((sumTotal - sumFree) / sumTotal) * 100);
      if (pct !== null) return pct;
    }
  }

  // 2. Extreme Networks: extremeMemoryMonitorSystemTable (.1916.1.32.2.2.1.2 Total, .3 Free)
  const [extTotalRows, extFreeRows] = await Promise.all([
    snmpWalk(target, '1.3.6.1.4.1.1916.1.32.2.2.1.2', 16, 900),
    snmpWalk(target, '1.3.6.1.4.1.1916.1.32.2.2.1.3', 16, 900),
  ]);
  if (extTotalRows.length > 0 && extFreeRows.length > 0) {
    let sumTotal = 0;
    let sumFree = 0;
    for (const r of extTotalRows) {
      const v = asNumber(r.value);
      if (v !== null && v > 0) sumTotal += v;
    }
    for (const r of extFreeRows) {
      const v = asNumber(r.value);
      if (v !== null && v >= 0) sumFree += v;
    }
    if (sumTotal > 0 && sumFree <= sumTotal) {
      const pct = clampPct(((sumTotal - sumFree) / sumTotal) * 100);
      if (pct !== null) return pct;
    }
  }

  return collectMemoryGeneric(target);
}

async function collectTemperatureEnterasysExtreme(target: SnmpTarget): Promise<number | null> {
  // 1. Extreme Networks: extremeCurrentTemperature (.1916.1.1.1.8.0)
  const extTemp = await getSingleNumber(target, '1.3.6.1.4.1.1916.1.1.1.8.0', 900);
  if (extTemp !== null && extTemp >= 5 && extTemp <= 130) {
    return Number(extTemp.toFixed(1));
  }
  // 2. ENTITY-SENSOR-MIB e fallback genérico
  return collectTemperatureGeneric(target);
}

// ---------- FIREWALLS FORTIGATE (FORTINET — 1.3.6.1.4.1.12356) ----------

async function collectCpuFortiGate(target: SnmpTarget): Promise<number | null> {
  // fgSysCpuUsage: 1.3.6.1.4.1.12356.101.4.1.3.0
  const fgCpu = await getSingleNumber(target, '1.3.6.1.4.1.12356.101.4.1.3.0', 950);
  if (fgCpu !== null) {
    const pct = clampPct(fgCpu);
    if (pct !== null) return pct;
  }
  return collectCpuGeneric(target);
}

async function collectMemoryFortiGate(target: SnmpTarget): Promise<number | null> {
  // fgSysMemUsage: 1.3.6.1.4.1.12356.101.4.1.4.0
  const fgMem = await getSingleNumber(target, '1.3.6.1.4.1.12356.101.4.1.4.0', 950);
  if (fgMem !== null) {
    const pct = clampPct(fgMem);
    if (pct !== null) return pct;
  }
  return collectMemoryGeneric(target);
}

async function collectTemperatureFortiGate(target: SnmpTarget): Promise<number | null> {
  // fgHwSensorEntName (.1.2) + fgHwSensorEntValue (.1.3)
  const [nameRows, valRows] = await Promise.all([
    snmpWalk(target, '1.3.6.1.4.1.12356.101.4.3.2.1.2', 40, 950),
    snmpWalk(target, '1.3.6.1.4.1.12356.101.4.3.2.1.3', 40, 950),
  ]);

  if (valRows.length > 0) {
    const nameByIdx = new Map<string, string>();
    for (const r of nameRows) {
      const idx = r.oid.split('.').pop() ?? '';
      if (idx && typeof r.value === 'string') {
        nameByIdx.set(idx, r.value.toLowerCase());
      }
    }

    // Prioriza sensores explicitamente identificados como temperatura/térmicos
    for (const r of valRows) {
      if (!isValidVarBind(r)) continue;
      const idx = r.oid.split('.').pop() ?? '';
      const sensorName = nameByIdx.get(idx) ?? '';
      const raw = asNumber(r.value);
      if (raw === null) continue;
      const celsius = raw > 1000 ? raw / 1000 : raw > 150 ? raw / 10 : raw;
      if (
        celsius >= 10 &&
        celsius <= 120 &&
        /(temp|thermal|dts|cpu|board|die|ambient|inlet|outlet|core)/.test(sensorName)
      ) {
        return Number(celsius.toFixed(1));
      }
    }

    // Se o modelo não trouxer nomes nos sensores, usa o primeiro valor plausível
    if (nameRows.length === 0) {
      for (const r of valRows) {
        if (!isValidVarBind(r)) continue;
        const raw = asNumber(r.value);
        if (raw === null) continue;
        const celsius = raw > 1000 ? raw / 1000 : raw > 150 ? raw / 10 : raw;
        if (celsius >= 10 && celsius <= 120) {
          return Number(celsius.toFixed(1));
        }
      }
    }
  }

  return collectTemperatureGeneric(target);
}

// ---------- NOBREAKS / UPS (RFC 1628 UPS-MIB & APC PowerNet-MIB) ----------

async function collectUpsLoadPercent(target: SnmpTarget): Promise<number | null> {
  // 1. APC PowerNet-MIB: upsAdvOutputLoad (.318.1.1.1.4.2.3.0)
  // 2. Padrão RFC 1628 UPS-MIB: upsOutputPercentLoad (.33.1.4.4.1.5.1)
  const direct = await snmpGet(
    target,
    ['1.3.6.1.4.1.318.1.1.1.4.2.3.0', '1.3.6.1.2.1.33.1.4.4.1.5.1'],
    950,
  );
  if (direct) {
    for (const oid of ['1.3.6.1.4.1.318.1.1.1.4.2.3.0', '1.3.6.1.2.1.33.1.4.4.1.5.1']) {
      const vb = direct.find((v) => v.oid === oid);
      if (isValidVarBind(vb)) {
        const val = asNumber(vb.value);
        if (val !== null) {
          const pct = clampPct(val);
          if (pct !== null) return pct;
        }
      }
    }
  }

  // Fallback walk para nobreaks trifásicos em RFC 1628 (upsOutputPercentLoad)
  const walkAvg = await walkAveragePercent(target, '1.3.6.1.2.1.33.1.4.4.1.5', { maxRows: 8 });
  if (walkAvg !== null) return walkAvg;

  return null;
}

async function collectUpsBatteryPercent(target: SnmpTarget): Promise<number | null> {
  // 1. APC PowerNet-MIB: upsAdvBatteryCapacity (.318.1.1.1.2.2.1.0)
  // 2. Padrão RFC 1628 UPS-MIB: upsEstimatedChargeRemaining (.33.1.2.4.0)
  const direct = await snmpGet(
    target,
    ['1.3.6.1.4.1.318.1.1.1.2.2.1.0', '1.3.6.1.2.1.33.1.2.4.0'],
    950,
  );
  if (direct) {
    for (const oid of ['1.3.6.1.4.1.318.1.1.1.2.2.1.0', '1.3.6.1.2.1.33.1.2.4.0']) {
      const vb = direct.find((v) => v.oid === oid);
      if (isValidVarBind(vb)) {
        const val = asNumber(vb.value);
        if (val !== null) {
          const pct = clampPct(val);
          if (pct !== null) return pct;
        }
      }
    }
  }
  return null;
}

async function collectUpsTemperature(target: SnmpTarget): Promise<number | null> {
  // 1. APC PowerNet-MIB: upsAdvBatteryTemperature (.318.1.1.1.2.2.2.0)
  // 2. Padrão RFC 1628 UPS-MIB: upsBatteryTemperature (.33.1.2.7.0)
  const direct = await snmpGet(
    target,
    ['1.3.6.1.4.1.318.1.1.1.2.2.2.0', '1.3.6.1.2.1.33.1.2.7.0'],
    950,
  );
  if (direct) {
    for (const oid of ['1.3.6.1.4.1.318.1.1.1.2.2.2.0', '1.3.6.1.2.1.33.1.2.7.0']) {
      const vb = direct.find((v) => v.oid === oid);
      if (isValidVarBind(vb)) {
        const raw = asNumber(vb.value);
        if (raw !== null && raw >= 5 && raw <= 100) {
          return Number(raw.toFixed(1));
        }
      }
    }
  }
  return collectTemperatureGeneric(target);
}

// ---------- DISPATCHER POR FABRICANTE ----------

async function collectCpuByVendor(
  vendor: SnmpVendorProfile,
  target: SnmpTarget,
): Promise<number | null> {
  switch (vendor) {
    case 'aruba_hp':
      return collectCpuArubaHp(target);
    case 'ruckus_brocade':
      return collectCpuRuckusBrocade(target);
    case 'cisco':
      return collectCpuCisco(target);
    case 'enterasys_extreme':
      return collectCpuEnterasysExtreme(target);
    case 'fortigate':
      return collectCpuFortiGate(target);
    case 'ups':
      return (await collectUpsLoadPercent(target)) ?? collectCpuGeneric(target);
    default:
      return collectCpuGeneric(target);
  }
}

async function collectMemoryByVendor(
  vendor: SnmpVendorProfile,
  target: SnmpTarget,
): Promise<number | null> {
  switch (vendor) {
    case 'aruba_hp':
      return collectMemoryArubaHp(target);
    case 'ruckus_brocade':
      return collectMemoryRuckusBrocade(target);
    case 'cisco':
      return collectMemoryCisco(target);
    case 'enterasys_extreme':
      return collectMemoryEnterasysExtreme(target);
    case 'fortigate':
      return collectMemoryFortiGate(target);
    case 'ups':
      return (await collectUpsBatteryPercent(target)) ?? collectMemoryGeneric(target);
    default:
      return collectMemoryGeneric(target);
  }
}

async function collectTemperatureByVendor(
  vendor: SnmpVendorProfile,
  target: SnmpTarget,
): Promise<number | null> {
  switch (vendor) {
    case 'aruba_hp':
      return collectTemperatureArubaHp(target);
    case 'ruckus_brocade':
      return collectTemperatureRuckusBrocade(target);
    case 'cisco':
      return collectTemperatureCisco(target);
    case 'enterasys_extreme':
      return collectTemperatureEnterasysExtreme(target);
    case 'fortigate':
      return collectTemperatureFortiGate(target);
    case 'ups':
      return collectUpsTemperature(target);
    default:
      return collectTemperatureGeneric(target);
  }
}

// ---------- HOST-RESOURCES-MIB DISCO (hrStorageTable — hrStorageFixedDisk) ----------

const HR_STORAGE_FIXED_DISK_OID = '1.3.6.1.2.1.25.2.1.4';

async function collectDiskViaSnmp(target: SnmpTarget): Promise<ConsolidatedDiskSummary> {
  const empty: ConsolidatedDiskSummary = {
    diskUsedBytes: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
    diskPercent: null,
    diskPartitions: [],
  };

  // hrStorageType: 1.3.6.1.2.1.25.2.3.1.2 — filtra EXCLUSIVAMENTE hrStorageFixedDisk (.25.2.1.4)
  const typeRows = await snmpWalk(target, '1.3.6.1.2.1.25.2.3.1.2', 48, 950);
  const fixedDiskIndices = typeRows
    .filter((vb) => isValidVarBind(vb) && String(vb.value ?? '').replace(/^\./, '') === HR_STORAGE_FIXED_DISK_OID)
    .map((vb) => vb.oid.split('.').pop() ?? '')
    .filter(Boolean);

  if (fixedDiskIndices.length === 0) {
    return empty;
  }

  const partitions: DiskPartitionMetric[] = [];
  const seenMounts = new Set<string>();

  for (const idx of fixedDiskIndices.slice(0, 24)) {
    const details = await snmpGet(
      target,
      [
        `1.3.6.1.2.1.25.2.3.1.3.${idx}`, // hrStorageDescr
        `1.3.6.1.2.1.25.2.3.1.4.${idx}`, // hrStorageAllocationUnits
        `1.3.6.1.2.1.25.2.3.1.5.${idx}`, // hrStorageSize
        `1.3.6.1.2.1.25.2.3.1.6.${idx}`, // hrStorageUsed
      ],
      900,
    );
    if (!details || details.length === 0) continue;

    const rawDescr = details.find((v) => v.oid === `1.3.6.1.2.1.25.2.3.1.3.${idx}`)?.value;
    const allocUnits = asNumber(details.find((v) => v.oid === `1.3.6.1.2.1.25.2.3.1.4.${idx}`)?.value);
    const sizeUnits = asNumber(details.find((v) => v.oid === `1.3.6.1.2.1.25.2.3.1.5.${idx}`)?.value);
    const usedUnits = asNumber(details.find((v) => v.oid === `1.3.6.1.2.1.25.2.3.1.6.${idx}`)?.value);

    if (
      allocUnits === null ||
      allocUnits <= 0 ||
      sizeUnits === null ||
      sizeUnits <= 0 ||
      usedUnits === null ||
      usedUnits < 0
    ) {
      continue;
    }

    // Trata inteiros 32-bit com sinal negativo em alguns agentes SNMP de discos > 2TB
    const safeSize = sizeUnits < 0 ? sizeUnits + 0x100000000 : sizeUnits;
    const safeUsed = usedUnits < 0 ? usedUnits + 0x100000000 : usedUnits;

    const totalBytes = safeSize * allocUnits;
    const usedBytes = Math.min(totalBytes, safeUsed * allocUnits);
    const freeBytes = Math.max(0, totalBytes - usedBytes);
    if (totalBytes <= 0) continue;

    const mount = normalizeDiskMountLabel(typeof rawDescr === 'string' ? rawDescr : `Disco ${idx}`);
    if (seenMounts.has(mount)) continue;
    seenMounts.add(mount);

    partitions.push({
      mount,
      fstype: 'SNMP FixedDisk',
      used_bytes: Math.round(usedBytes),
      free_bytes: Math.round(freeBytes),
      total_bytes: Math.round(totalBytes),
      percent: Number(((usedBytes / totalBytes) * 100).toFixed(1)),
      temp_c: null,
    });
  }

  return consolidateDiskMetrics(partitions);
}

// ---------- IF-MIB TRAFFIC & INTERFACES ----------

async function collectTrafficViaSnmp(
  assetId: number | null,
  target: SnmpTarget,
): Promise<{
  rxMbps: number | null;
  txMbps: number | null;
  activeInterfaces: number | null;
}> {
  // Conta interfaces ativas (ifOperStatus == 1 -> up) de forma isolada
  const operRows = await safeMetric(
    () => snmpWalk(target, '1.3.6.1.2.1.2.2.1.8', 64, 850),
    [],
  );
  const activeInterfaces =
    operRows.length > 0
      ? operRows.filter((r) => isValidVarBind(r) && asNumber(r.value) === 1).length
      : null;

  // Tenta contadores de 64 bits (IF-MIB ifHCInOctets/ifHCOutOctets) para v2c; fallback para 32 bits
  let is64Bit = target.version === '2c';
  let inRows = is64Bit
    ? await snmpWalk(target, '1.3.6.1.2.1.31.1.1.1.6', 64, 950)
    : [];
  let outRows =
    inRows.length > 0
      ? await snmpWalk(target, '1.3.6.1.2.1.31.1.1.1.10', 64, 950)
      : [];

  if (inRows.length === 0 || outRows.length === 0) {
    is64Bit = false;
    inRows = await snmpWalk(target, '1.3.6.1.2.1.2.2.1.10', 64, 950);
    outRows =
      inRows.length > 0
        ? await snmpWalk(target, '1.3.6.1.2.1.2.2.1.16', 64, 950)
        : [];
  }

  if (inRows.length === 0 || outRows.length === 0) {
    return { rxMbps: null, txMbps: null, activeInterfaces };
  }

  // Ignora loopback se houver múltiplas interfaces (ifType == 24)
  let loopbackIndices = new Set<string>();
  if (inRows.length > 1) {
    const typeRows = await snmpWalk(target, '1.3.6.1.2.1.2.2.1.3', 64, 800);
    loopbackIndices = new Set(
      typeRows
        .filter((r) => asNumber(r.value) === 24)
        .map((r) => r.oid.split('.').pop() ?? ''),
    );
  }

  let totalIn = 0n;
  for (const row of inRows) {
    const idx = row.oid.split('.').pop() ?? '';
    if (loopbackIndices.has(idx)) continue;
    const val = asBigInt(row.value);
    if (val !== null) totalIn += val;
  }

  let totalOut = 0n;
  for (const row of outRows) {
    const idx = row.oid.split('.').pop() ?? '';
    if (loopbackIndices.has(idx)) continue;
    const val = asBigInt(row.value);
    if (val !== null) totalOut += val;
  }

  const nowMs = Date.now();
  if (assetId === null) {
    // Em teste pontual sem histórico anterior, ainda não há delta de tempo
    return { rxMbps: null, txMbps: null, activeInterfaces };
  }

  const prev = previousTrafficByAsset.get(assetId);
  previousTrafficByAsset.set(assetId, {
    inBytes: totalIn,
    outBytes: totalOut,
    timestampMs: nowMs,
    is64Bit,
  });

  if (!prev || prev.is64Bit !== is64Bit) {
    return { rxMbps: null, txMbps: null, activeInterfaces };
  }

  const elapsedSec = (nowMs - prev.timestampMs) / 1000;
  if (elapsedSec <= 0.2 || elapsedSec > 300) {
    return { rxMbps: null, txMbps: null, activeInterfaces };
  }

  const deltaIn = computeCounterDeltaBytes(prev.inBytes, totalIn, is64Bit);
  const deltaOut = computeCounterDeltaBytes(prev.outBytes, totalOut, is64Bit);

  const rxMbps = Number(((Number(deltaIn) * 8) / (elapsedSec * 1_000_000)).toFixed(2));
  const txMbps = Number(((Number(deltaOut) * 8) / (elapsedSec * 1_000_000)).toFixed(2));

  return {
    rxMbps: Number.isFinite(rxMbps) && rxMbps >= 0 ? rxMbps : null,
    txMbps: Number.isFinite(txMbps) && txMbps >= 0 ? txMbps : null,
    activeInterfaces,
  };
}

// ============================================================
// ENTRY POINT PRINCIPAL DE TELEMETRIA SNMP
// ============================================================

export async function collectSnmpTelemetry(
  assetId: number | null,
  target: SnmpTarget,
): Promise<SnmpTelemetryResult> {
  const sysOids = [
    '1.3.6.1.2.1.1.1.0', // sysDescr
    '1.3.6.1.2.1.1.2.0', // sysObjectID
    '1.3.6.1.2.1.1.3.0', // sysUpTime (TimeTicks = centésimos de segundo)
    '1.3.6.1.2.1.1.5.0', // sysName
    '1.3.6.1.2.1.1.6.0', // sysLocation
  ];

  const sysRes = await snmpGet(target, sysOids, 1500);
  if (!sysRes || sysRes.length === 0) {
    return {
      ok: false,
      vendor: 'generic',
      sysName: null,
      sysDescr: null,
      sysObjectId: null,
      sysLocation: null,
      firmware: null,
      uptimeSec: null,
      cpuUsage: null,
      memoryUsage: null,
      temperatureC: null,
      networkRxMbps: null,
      networkTxMbps: null,
      diskUsedBytes: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
      diskPercent: null,
      diskPartitions: [],
      activeInterfaces: null,
      error: `Sem resposta SNMP (${target.host}:${target.port}, v${target.version}). Verifique se o serviço SNMP está ativo, a community está correta e a porta UDP ${target.port} liberada.`,
    };
  }

  const getStr = (oid: string): string | null => {
    const vb = sysRes.find((v) => v.oid === oid);
    if (!isValidVarBind(vb)) return null;
    if (typeof vb.value === 'string' && vb.value.trim()) return vb.value.trim();
    return null;
  };

  const sysDescr = getStr('1.3.6.1.2.1.1.1.0');
  const sysObjectId = getStr('1.3.6.1.2.1.1.2.0');
  const sysName = getStr('1.3.6.1.2.1.1.5.0');
  const sysLocation = getStr('1.3.6.1.2.1.1.6.0');
  const uptimeTicks = asNumber(sysRes.find((v) => v.oid === '1.3.6.1.2.1.1.3.0')?.value);

  let vendor = detectSnmpVendor(sysObjectId, sysDescr);
  const firmware = extractFirmwareFromSysDescr(sysDescr);

  // Tratamento individual de erro por métrica: falha/timeout/NoSuchObject em uma métrica nunca aborta as demais
  let [cpuUsage, memoryUsage, temperatureC, traffic, disk] = await Promise.all([
    safeMetric(() => collectCpuByVendor(vendor, target), null),
    safeMetric(() => collectMemoryByVendor(vendor, target), null),
    safeMetric(() => collectTemperatureByVendor(vendor, target), null),
    safeMetric(
      () => collectTrafficViaSnmp(assetId, target),
      { rxMbps: null, txMbps: null, activeInterfaces: null },
    ),
    safeMetric(() => collectDiskViaSnmp(target), {
      diskUsedBytes: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
      diskPercent: null,
      diskPartitions: [],
    }),
  ]);

  // Detecção automática de Nobreak/UPS genérico (RFC 1628 / APC) caso sysObjectID não identifique o fabricante
  if (vendor === 'generic' && cpuUsage === null && memoryUsage === null) {
    const [upsLoad, upsBat, upsTemp] = await Promise.all([
      safeMetric(() => collectUpsLoadPercent(target), null),
      safeMetric(() => collectUpsBatteryPercent(target), null),
      temperatureC === null ? safeMetric(() => collectUpsTemperature(target), null) : Promise.resolve(temperatureC),
    ]);
    if (upsLoad !== null || upsBat !== null) {
      vendor = 'ups';
      cpuUsage = upsLoad;
      memoryUsage = upsBat;
      if (temperatureC === null && upsTemp !== null) {
        temperatureC = upsTemp;
      }
    }
  }

  return {
    ok: true,
    vendor,
    sysName,
    sysDescr,
    sysObjectId,
    sysLocation,
    firmware,
    uptimeSec: uptimeTicks !== null && uptimeTicks >= 0 ? Math.floor(uptimeTicks / 100) : null,
    cpuUsage,
    memoryUsage,
    temperatureC,
    networkRxMbps: traffic.rxMbps,
    networkTxMbps: traffic.txMbps,
    diskUsedBytes: disk.diskUsedBytes,
    diskFreeBytes: disk.diskFreeBytes,
    diskTotalBytes: disk.diskTotalBytes,
    diskPercent: disk.diskPercent,
    diskPartitions: disk.diskPartitions,
    activeInterfaces: traffic.activeInterfaces,
  };
}
