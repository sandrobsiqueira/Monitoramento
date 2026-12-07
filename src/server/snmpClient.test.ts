import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'dgram';
import {
  collectSnmpTelemetry,
  computeCounterDeltaBytes,
  decodeOid,
  decodeSnmpResponse,
  encodeInteger,
  encodeLength,
  encodeOctetString,
  encodeOid,
  encodeSnmpRequest,
  snmpGet,
  snmpWalk,
} from './snmpClient';

function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}

function buildMockSnmpResponse(params: {
  version: '1' | '2c';
  community: string;
  requestId: number;
  varbinds: Array<{ oid: string; tag: number; rawValue: Buffer }>;
}): Buffer {
  const vbBuffers = params.varbinds.map((vb) =>
    tlv(0x30, Buffer.concat([encodeOid(vb.oid), tlv(vb.tag, vb.rawValue)])),
  );
  const pdu = tlv(
    0xa2,
    Buffer.concat([
      encodeInteger(params.requestId),
      encodeInteger(0),
      encodeInteger(0),
      tlv(0x30, Buffer.concat(vbBuffers)),
    ]),
  );
  return tlv(
    0x30,
    Buffer.concat([
      encodeInteger(params.version === '1' ? 0 : 1),
      encodeOctetString(params.community),
      pdu,
    ]),
  );
}

test('encodeOid and decodeOid round-trip standard and enterprise OIDs accurately', () => {
  const oids = [
    '1.3.6.1.2.1.1.1.0',
    '1.3.6.1.2.1.25.3.3.1.2.1',
    '1.3.6.1.4.1.14988.1.1.3.10.0',
    '1.3.6.1.4.1.2021.4.5.0',
  ];
  for (const oid of oids) {
    const encoded = encodeOid(oid);
    assert.equal(encoded[0], 0x06);
    const decoded = decodeOid(encoded, 2, encoded.length);
    assert.equal(decoded, oid);
  }
});

test('encodeSnmpRequest and decodeSnmpResponse handle integers, strings, timeticks and counter64', () => {
  const req = encodeSnmpRequest({
    pduType: 0xa0,
    version: '2c',
    community: 'public',
    requestId: 123456,
    oids: ['1.3.6.1.2.1.1.1.0'],
  });
  assert.equal(req[0], 0x30);

  const resp = buildMockSnmpResponse({
    version: '2c',
    community: 'public',
    requestId: 123456,
    varbinds: [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('MikroTik RB750Gr3', 'utf8') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: Buffer.from([0x00, 0x09, 0x3a, 0x80]) }, // 604800 ticks = 6048s
      { oid: '1.3.6.1.2.1.31.1.1.1.6.1', tag: 0x46, rawValue: Buffer.from([0x01, 0x00, 0x00, 0x00, 0x00]) }, // 4294967296n
    ],
  });

  const decoded = decodeSnmpResponse(resp);
  assert.ok(decoded);
  assert.equal(decoded.requestId, 123456);
  assert.equal(decoded.varbinds.length, 3);
  assert.equal(decoded.varbinds[0].value, 'MikroTik RB750Gr3');
  assert.equal(decoded.varbinds[1].value, 604800);
  assert.equal(decoded.varbinds[2].value, 4294967296n);
});

test('computeCounterDeltaBytes handles normal increments and 32-bit counter wraparound', () => {
  assert.equal(computeCounterDeltaBytes(1000n, 2500n, false), 1500n);
  // 32-bit wrap: 0xFFFFFF00 -> 0x00000100 = 512 bytes
  assert.equal(computeCounterDeltaBytes(0xffffff00n, 0x100n, false), 512n);
  assert.equal(computeCounterDeltaBytes(10000000000n, 10000500000n, true), 500000n);
});

test('snmpGet, snmpWalk and collectSnmpTelemetry collect CPU, memory, temperature and uptime over UDP', async () => {
  // Tabela MIB simulada em ordem lexicográfica
  const mibEntries: Array<{ oid: string; tag: number; rawValue: Buffer }> = [
    { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Switch Core MikroTik CRS326', 'utf8') },
    { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: Buffer.from([0x00, 0x05, 0x7e, 0x40]) }, // 360000 ticks = 3600s
    { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SW-CORE-01', 'utf8') },
    { oid: '1.3.6.1.2.1.25.3.3.1.2.1', tag: 0x02, rawValue: Buffer.from([30]) }, // Core 1: 30%
    { oid: '1.3.6.1.2.1.25.3.3.1.2.2', tag: 0x02, rawValue: Buffer.from([50]) }, // Core 2: 50% (média 40%)
    { oid: '1.3.6.1.4.1.2021.4.5.0', tag: 0x02, rawValue: Buffer.from([0x00, 0x0f, 0x42, 0x40]) }, // total 1,000,000
    { oid: '1.3.6.1.4.1.2021.4.6.0', tag: 0x02, rawValue: Buffer.from([0x00, 0x06, 0x1a, 0x80]) }, // avail 400,000 (60% usado)
    { oid: '1.3.6.1.4.1.14988.1.1.3.10.0', tag: 0x02, rawValue: Buffer.from([0x01, 0xc2]) }, // 450 -> 45.0°C
  ];

  const server = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => {
    server.bind(0, '127.0.0.1', () => resolve());
  });
  const port = server.address().port;

  server.on('message', (msg, rinfo) => {
    // Extrai PDU type (0xA0 = Get, 0xA1 = GetNext) e requestId do pacote recebido
    const pduIdx = msg.indexOf(0xa0) !== -1 ? msg.indexOf(0xa0) : msg.indexOf(0xa1);
    const isNext = msg[pduIdx] === 0xa1;
    // Decodifica reescrevendo temporariamente o tag PDU para 0xA2 para reutilizar decodeSnmpResponse
    const clone = Buffer.from(msg);
    clone[pduIdx] = 0xa2;
    const req = decodeSnmpResponse(clone);
    if (!req) return;

    const outVbs: Array<{ oid: string; tag: number; rawValue: Buffer }> = [];
    for (const vb of req.varbinds) {
      if (isNext) {
        const nextEntry = mibEntries.find((m) => compareOid(m.oid, vb.oid) > 0);
        if (nextEntry) {
          outVbs.push(nextEntry);
        } else {
          outVbs.push({ oid: vb.oid, tag: 0x82, rawValue: Buffer.alloc(0) });
        }
      } else {
        const exact = mibEntries.find((m) => m.oid === vb.oid);
        if (exact) {
          outVbs.push(exact);
        } else {
          outVbs.push({ oid: vb.oid, tag: 0x80, rawValue: Buffer.alloc(0) });
        }
      }
    }

    const reply = buildMockSnmpResponse({
      version: '2c',
      community: 'public',
      requestId: req.requestId,
      varbinds: outVbs,
    });
    server.send(reply, rinfo.port, rinfo.address);
  });

  try {
    const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
    const getRes = await snmpGet(target, ['1.3.6.1.2.1.1.5.0']);
    assert.ok(getRes && getRes[0].value === 'SW-CORE-01');

    const walkCpu = await snmpWalk(target, '1.3.6.1.2.1.25.3.3.1.2');
    assert.equal(walkCpu.length, 2);

    const telemetry = await collectSnmpTelemetry(9999, target);
    assert.equal(telemetry.ok, true);
    assert.equal(telemetry.sysName, 'SW-CORE-01');
    assert.equal(telemetry.sysDescr, 'Switch Core MikroTik CRS326');
    assert.equal(telemetry.uptimeSec, 3600);
    assert.equal(telemetry.cpuUsage, 40);
    assert.equal(telemetry.memoryUsage, 60);
    assert.equal(telemetry.temperatureC, 45);
  } finally {
    server.close();
  }
});

function compareOid(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? -1;
    const vb = pb[i] ?? -1;
    if (va !== vb) return va - vb;
  }
  return 0;
}
