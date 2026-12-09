import dgram from 'dgram';
import type { AssetDiskVolume, SnmpVersion } from '../types/models';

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

export interface SnmpTelemetryResult {
  ok: boolean;
  sysName: string | null;
  sysDescr: string | null;
  uptimeSec: number | null;
  cpuUsage: number | null;
  memoryUsage: number | null;
  temperatureC: number | null;
  networkRxMbps: number | null;
  networkTxMbps: number | null;
  diskUsagePct?: number | null;
  diskUsedGb?: number | null;
  diskTotalGb?: number | null;
  diskVolumes?: AssetDiskVolume[];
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
    // Two's complement for negative integers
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

export async function snmpGet(
  target: SnmpTarget,
  oids: string[],
  timeoutMs = 1300,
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

  // Em SNMPv1, se um OID não existe, errorStatus = 2 (noSuchName) falha o pacote inteiro;
  // nesse caso, fazemos fallback individual quando há mais de 1 OID.
  if (res.errorStatus !== 0) {
    if (oids.length > 1) {
      const results: SnmpVarBind[] = [];
      for (const oid of oids) {
        const single = await snmpGet(target, [oid], Math.min(timeoutMs, 800));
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
  maxRows = 36,
  timeoutMs = 1000,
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
// MULTI-VENDOR TELEMETRY COLLECTOR (CPU, MEM, TEMP, TRAFFIC)
// ============================================================

interface TrafficCounterSnapshot {
  inBytes: bigint;
  outBytes: bigint;
  timestampMs: number;
  is64Bit: boolean;
}

const previousTrafficByAsset = new Map<number, TrafficCounterSnapshot>();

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
  return null;
}

function asBigInt(val: SnmpVarBind['value'] | undefined): bigint | null {
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return BigInt(Math.trunc(val));
  }
  return null;
}

async function collectCpuViaSnmp(target: SnmpTarget): Promise<number | null> {
  // 1. HOST-RESOURCES-MIB: hrProcessorLoad (média de todos os núcleos)
  const hrCpu = await snmpWalk(target, '1.3.6.1.2.1.25.3.3.1.2', 32, 900);
  const loads = hrCpu
    .map((vb) => asNumber(vb.value))
    .filter((v): v is number => v !== null && v >= 0 && v <= 100);
  if (loads.length > 0) {
    const avg = loads.reduce((acc, n) => acc + n, 0) / loads.length;
    return Number(avg.toFixed(1));
  }

  // 2. UCD-SNMP-MIB (Linux/Ubiquiti/pfSense) + Cisco CPU 5s
  const fallbackOids = [
    '1.3.6.1.4.1.2021.11.11.0', // ssCpuIdle
    '1.3.6.1.4.1.9.9.109.1.1.1.1.6.1', // Cisco cpmCPUTotal5secRev
    '1.3.6.1.4.1.9.9.109.1.1.1.1.3.1', // Cisco cpmCPUTotal5sec
  ];
  const res = await snmpGet(target, fallbackOids, 950);
  if (!res) return null;

  const idle = asNumber(res.find((v) => v.oid === '1.3.6.1.4.1.2021.11.11.0')?.value);
  if (idle !== null && idle >= 0 && idle <= 100) {
    return Number((100 - idle).toFixed(1));
  }

  for (const ciscoOid of [
    '1.3.6.1.4.1.9.9.109.1.1.1.1.6.1',
    '1.3.6.1.4.1.9.9.109.1.1.1.1.3.1',
  ]) {
    const val = asNumber(res.find((v) => v.oid === ciscoOid)?.value);
    if (val !== null && val >= 0 && val <= 100) {
      return Number(val.toFixed(1));
    }
  }

  return null;
}

async function collectMemoryViaSnmp(target: SnmpTarget): Promise<number | null> {
  // 1. UCD-SNMP-MIB (rápido, 1 único pacote UDP)
  const ucdOids = [
    '1.3.6.1.4.1.2021.4.5.0', // memTotalReal
    '1.3.6.1.4.1.2021.4.6.0', // memAvailReal
    '1.3.6.1.4.1.2021.4.14.0', // memBuffer
    '1.3.6.1.4.1.2021.4.15.0', // memCached
    '1.3.6.1.4.1.9.9.48.1.1.1.5.1', // Cisco ciscoMemoryPoolUsed
    '1.3.6.1.4.1.9.9.48.1.1.1.6.1', // Cisco ciscoMemoryPoolFree
  ];
  const ucd = await snmpGet(target, ucdOids, 950);
  if (ucd) {
    const total = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.5.0')?.value);
    const avail = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.6.0')?.value);
    if (total !== null && total > 0 && avail !== null && avail >= 0) {
      const buffer = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.14.0')?.value) ?? 0;
      const cached = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.2021.4.15.0')?.value) ?? 0;
      const effectiveFree = Math.min(total, avail + Math.max(0, buffer) + Math.max(0, cached));
      const pct = ((total - effectiveFree) / total) * 100;
      if (pct >= 0 && pct <= 100) return Number(pct.toFixed(1));
    }

    const ciscoUsed = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.9.9.48.1.1.1.5.1')?.value);
    const ciscoFree = asNumber(ucd.find((v) => v.oid === '1.3.6.1.4.1.9.9.48.1.1.1.6.1')?.value);
    if (ciscoUsed !== null && ciscoFree !== null && ciscoUsed + ciscoFree > 0) {
      return Number(((ciscoUsed / (ciscoUsed + ciscoFree)) * 100).toFixed(1));
    }
  }

  // 2. HOST-RESOURCES-MIB: hrStorageTable (Windows, MikroTik, Linux, Switches)
  const types = await snmpWalk(target, '1.3.6.1.2.1.25.2.3.1.2', 24, 900);
  const ramEntry = types.find((vb) => vb.value === '1.3.6.1.2.1.25.2.1.2');
  if (ramEntry) {
    const idx = ramEntry.oid.split('.').pop();
    if (idx) {
      const details = await snmpGet(
        target,
        [`1.3.6.1.2.1.25.2.3.1.5.${idx}`, `1.3.6.1.2.1.25.2.3.1.6.${idx}`],
        900,
      );
      if (details) {
        const size = asNumber(details.find((v) => v.oid.endsWith(`.5.${idx}`))?.value);
        const used = asNumber(details.find((v) => v.oid.endsWith(`.6.${idx}`))?.value);
        if (size !== null && size > 0 && used !== null && used >= 0) {
          const pct = Math.min(100, Math.max(0, (used / size) * 100));
          return Number(pct.toFixed(1));
        }
      }
    }
  }

  return null;
}

async function collectTemperatureViaSnmp(target: SnmpTarget): Promise<number | null> {
  // MikroTik & sensores comuns em 1 único pacote Get
  const tempOids = [
    '1.3.6.1.4.1.14988.1.1.3.10.0', // MikroTik mtxrHlTemperature (décimos de °C)
    '1.3.6.1.4.1.14988.1.1.3.11.0', // MikroTik mtxrHlProcessorTemperature (décimos de °C)
    '1.3.6.1.4.1.2021.13.16.2.1.3.1', // LM-SENSORS-MIB (miligraus °C)
    '1.3.6.1.4.1.9.9.13.1.3.1.3.1', // Cisco ciscoEnvMonTemperatureStatusValue (°C)
  ];
  const res = await snmpGet(target, tempOids, 900);
  if (!res) return null;

  for (const vb of res) {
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

async function collectTrafficViaSnmp(
  assetId: number | null,
  target: SnmpTarget,
): Promise<{ rxMbps: number | null; txMbps: number | null }> {
  // Tenta contadores de 64 bits (IF-MIB ifHCInOctets/ifHCOutOctets) para v2c; fallback para 32 bits
  let is64Bit = target.version === '2c';
  let inRows = is64Bit
    ? await snmpWalk(target, '1.3.6.1.2.1.31.1.1.1.6', 32, 900)
    : [];
  let outRows =
    inRows.length > 0
      ? await snmpWalk(target, '1.3.6.1.2.1.31.1.1.1.10', 32, 900)
      : [];

  if (inRows.length === 0 || outRows.length === 0) {
    is64Bit = false;
    inRows = await snmpWalk(target, '1.3.6.1.2.1.2.2.1.10', 32, 900);
    outRows =
      inRows.length > 0
        ? await snmpWalk(target, '1.3.6.1.2.1.2.2.1.16', 32, 900)
        : [];
  }

  if (inRows.length === 0 || outRows.length === 0) {
    return { rxMbps: null, txMbps: null };
  }

  // Ignora loopback se houver múltiplas interfaces (ifType == 24)
  let loopbackIndices = new Set<string>();
  if (inRows.length > 1) {
    const typeRows = await snmpWalk(target, '1.3.6.1.2.1.2.2.1.3', 32, 800);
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
    return { rxMbps: null, txMbps: null };
  }

  const prev = previousTrafficByAsset.get(assetId);
  previousTrafficByAsset.set(assetId, {
    inBytes: totalIn,
    outBytes: totalOut,
    timestampMs: nowMs,
    is64Bit,
  });

  if (!prev || prev.is64Bit !== is64Bit) {
    return { rxMbps: null, txMbps: null };
  }

  const elapsedSec = (nowMs - prev.timestampMs) / 1000;
  if (elapsedSec <= 0.2 || elapsedSec > 300) {
    return { rxMbps: null, txMbps: null };
  }

  const deltaIn = computeCounterDeltaBytes(prev.inBytes, totalIn, is64Bit);
  const deltaOut = computeCounterDeltaBytes(prev.outBytes, totalOut, is64Bit);

  const rxMbps = Number(((Number(deltaIn) * 8) / (elapsedSec * 1_000_000)).toFixed(2));
  const txMbps = Number(((Number(deltaOut) * 8) / (elapsedSec * 1_000_000)).toFixed(2));

  return {
    rxMbps: Number.isFinite(rxMbps) && rxMbps >= 0 ? rxMbps : null,
    txMbps: Number.isFinite(txMbps) && txMbps >= 0 ? txMbps : null,
  };
}

async function collectDiskViaSnmp(target: SnmpTarget): Promise<{
  diskUsagePct: number | null;
  diskUsedGb: number | null;
  diskTotalGb: number | null;
  diskVolumes: AssetDiskVolume[];
}> {
  // HOST-RESOURCES-MIB: hrStorageTable — hrStorageFixedDisk = 1.3.6.1.2.1.25.2.1.4
  const types = await snmpWalk(target, '1.3.6.1.2.1.25.2.3.1.2', 24, 900);
  const diskEntries = types.filter((vb) => vb.value === '1.3.6.1.2.1.25.2.1.4');
  if (diskEntries.length === 0) {
    return { diskUsagePct: null, diskUsedGb: null, diskTotalGb: null, diskVolumes: [] };
  }

  const volumes: AssetDiskVolume[] = [];
  let sumTotalGb = 0;
  let sumUsedGb = 0;

  for (const entry of diskEntries.slice(0, 8)) {
    const idx = entry.oid.split('.').pop();
    if (!idx) continue;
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
    if (!details) continue;
    const descr = String(details.find((v) => v.oid.endsWith(`.3.${idx}`))?.value ?? `Disco ${idx}`).trim();
    const allocUnits = asNumber(details.find((v) => v.oid.endsWith(`.4.${idx}`))?.value) ?? 0;
    const size = asNumber(details.find((v) => v.oid.endsWith(`.5.${idx}`))?.value) ?? 0;
    const used = asNumber(details.find((v) => v.oid.endsWith(`.6.${idx}`))?.value) ?? 0;
    if (allocUnits <= 0 || size <= 0 || used < 0) continue;

    const totalGb = Number(((size * allocUnits) / 1024 ** 3).toFixed(1));
    const usedGb = Number(((used * allocUnits) / 1024 ** 3).toFixed(1));
    const freeGb = Number(Math.max(0, totalGb - usedGb).toFixed(1));
    const usedPct = Number(Math.min(100, Math.max(0, (used / size) * 100)).toFixed(1));

    sumTotalGb += totalGb;
    sumUsedGb += usedGb;
    volumes.push({
      name: descr.slice(0, 40),
      used_pct: usedPct,
      used_gb: usedGb,
      total_gb: totalGb,
      free_gb: freeGb,
      temperature_c: null,
    });
  }

  if (volumes.length === 0) {
    return { diskUsagePct: null, diskUsedGb: null, diskTotalGb: null, diskVolumes: [] };
  }

  const aggPct =
    sumTotalGb > 0
      ? Number(Math.min(100, (sumUsedGb / sumTotalGb) * 100).toFixed(1))
      : volumes[0].used_pct;

  return {
    diskUsagePct: aggPct,
    diskUsedGb: Number(sumUsedGb.toFixed(1)),
    diskTotalGb: Number(sumTotalGb.toFixed(1)),
    diskVolumes: volumes,
  };
}

export async function collectSnmpTelemetry(
  assetId: number | null,
  target: SnmpTarget,
): Promise<SnmpTelemetryResult> {
  const sysOids = [
    '1.3.6.1.2.1.1.1.0', // sysDescr
    '1.3.6.1.2.1.1.3.0', // sysUpTime (TimeTicks = centésimos de segundo)
    '1.3.6.1.2.1.1.5.0', // sysName
  ];

  const sysRes = await snmpGet(target, sysOids, 1400);
  if (!sysRes || sysRes.length === 0) {
    return {
      ok: false,
      sysName: null,
      sysDescr: null,
      uptimeSec: null,
      cpuUsage: null,
      memoryUsage: null,
      temperatureC: null,
      networkRxMbps: null,
      networkTxMbps: null,
      error: `Sem resposta SNMP (${target.host}:${target.port}, v${target.version}). Verifique se o serviço SNMP está ativo, a community está correta e a porta UDP ${target.port} liberada.`,
    };
  }

  const sysDescrRaw = sysRes.find((v) => v.oid === '1.3.6.1.2.1.1.1.0')?.value;
  const sysNameRaw = sysRes.find((v) => v.oid === '1.3.6.1.2.1.1.5.0')?.value;
  const uptimeTicks = asNumber(sysRes.find((v) => v.oid === '1.3.6.1.2.1.1.3.0')?.value);

  const [cpuUsage, memoryUsage, temperatureC, traffic, disk] = await Promise.all([
    collectCpuViaSnmp(target),
    collectMemoryViaSnmp(target),
    collectTemperatureViaSnmp(target),
    collectTrafficViaSnmp(assetId, target),
    collectDiskViaSnmp(target),
  ]);

  return {
    ok: true,
    sysName: typeof sysNameRaw === 'string' && sysNameRaw ? sysNameRaw : null,
    sysDescr: typeof sysDescrRaw === 'string' && sysDescrRaw ? sysDescrRaw : null,
    uptimeSec: uptimeTicks !== null && uptimeTicks >= 0 ? Math.floor(uptimeTicks / 100) : null,
    cpuUsage,
    memoryUsage,
    temperatureC,
    networkRxMbps: traffic.rxMbps,
    networkTxMbps: traffic.txMbps,
    diskUsagePct: disk.diskUsagePct,
    diskUsedGb: disk.diskUsedGb,
    diskTotalGb: disk.diskTotalGb,
    diskVolumes: disk.diskVolumes,
  };
}
