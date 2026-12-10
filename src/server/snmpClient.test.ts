import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'dgram';
import {
  collectSnmpTelemetry,
  computeCounterDeltaBytes,
  decodeOid,
  decodeSnmpResponse,
  detectSnmpVendor,
  encodeInteger,
  encodeLength,
  encodeOctetString,
  encodeOid,
  encodeSnmpRequest,
  extractFirmwareFromSysDescr,
  snmpGet,
  snmpWalk,
} from './snmpClient';

function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}

function encodeRawIntValue(n: number): Buffer {
  const full = encodeInteger(n);
  // strip tag + 1-byte length
  return full.subarray(2);
}

function encodeRawOidValue(oid: string): Buffer {
  const full = encodeOid(oid);
  return full.subarray(2);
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

async function withMockSnmpServer(
  entries: Array<{ oid: string; tag: number; rawValue: Buffer }>,
  fn: (port: number) => Promise<void>,
): Promise<void> {
  const sorted = [...entries].sort((a, b) => compareOid(a.oid, b.oid));
  const server = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => {
    server.bind(0, '127.0.0.1', () => resolve());
  });
  const port = server.address().port;

  server.on('message', (msg, rinfo) => {
    const pduIdx = msg.indexOf(0xa0) !== -1 ? msg.indexOf(0xa0) : msg.indexOf(0xa1);
    const isNext = msg[pduIdx] === 0xa1;
    const clone = Buffer.from(msg);
    clone[pduIdx] = 0xa2;
    const req = decodeSnmpResponse(clone);
    if (!req) return;

    const outVbs: Array<{ oid: string; tag: number; rawValue: Buffer }> = [];
    for (const vb of req.varbinds) {
      if (isNext) {
        const nextEntry = sorted.find((m) => compareOid(m.oid, vb.oid) > 0);
        if (nextEntry) {
          outVbs.push(nextEntry);
        } else {
          outVbs.push({ oid: vb.oid, tag: 0x82, rawValue: Buffer.alloc(0) });
        }
      } else {
        const exact = sorted.find((m) => m.oid === vb.oid);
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
    await fn(port);
  } finally {
    server.close();
  }
}

test('encodeOid and decodeOid round-trip standard and enterprise OIDs accurately', () => {
  const oids = [
    '1.3.6.1.2.1.1.1.0',
    '1.3.6.1.2.1.25.3.3.1.2.1',
    '1.3.6.1.4.1.11.2.14.11.5.1.9.6.1.0',
    '1.3.6.1.4.1.1991.1.1.2.1.35.0',
    '1.3.6.1.4.1.14988.1.1.3.10.0',
  ];
  for (const oid of oids) {
    const encoded = encodeOid(oid);
    assert.equal(encoded[0], 0x06);
    const decoded = decodeOid(encoded, 2, encoded.length);
    assert.equal(decoded, oid);
  }
});

test('detectSnmpVendor and extractFirmwareFromSysDescr recognize Aruba/HP, Ruckus, Cisco and Enterasys/Extreme', () => {
  assert.equal(
    detectSnmpVendor('1.3.6.1.4.1.11.2.3.7.11.161', 'Aruba JL253A 2930F-24G-4SFP+ Switch, revision WC.16.11.0018'),
    'aruba_hp',
  );
  assert.equal(
    extractFirmwareFromSysDescr('Aruba JL253A 2930F-24G-4SFP+ Switch, revision WC.16.11.0018, ROM WC.16.01.0008'),
    'WC.16.11.0018',
  );
  assert.equal(
    detectSnmpVendor('1.3.6.1.4.1.1991.1.3.62.2.1', 'Ruckus Wireless, Inc. ICX7150-24P, IronWare Version 08.0.95gT213'),
    'ruckus_brocade',
  );
  assert.equal(
    extractFirmwareFromSysDescr('Ruckus Wireless, Inc. ICX7150-24P, IronWare Version 08.0.95gT213'),
    '08.0.95gT213',
  );
  assert.equal(
    detectSnmpVendor('1.3.6.1.4.1.9.1.2066', 'Cisco IOS Software, C2960X Software, Version 15.2(7)E6'),
    'cisco',
  );
  assert.equal(
    detectSnmpVendor('1.3.6.1.4.1.5624.2.1.132', 'Enterasys Networks, Inc. B5G124-48P2'),
    'enterasys_extreme',
  );
  assert.equal(
    detectSnmpVendor('1.3.6.1.4.1.1916.2.186', 'ExtremeXOS (X440G2-24p-10G4) version 31.7.1.4'),
    'enterasys_extreme',
  );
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
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: Buffer.from([0x00, 0x09, 0x3a, 0x80]) },
      { oid: '1.3.6.1.2.1.31.1.1.1.6.1', tag: 0x46, rawValue: Buffer.from([0x01, 0x00, 0x00, 0x00, 0x00]) },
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
  assert.equal(computeCounterDeltaBytes(0xffffff00n, 0x100n, false), 512n);
  assert.equal(computeCounterDeltaBytes(10000000000n, 10000500000n, true), 500000n);
});

test('collectSnmpTelemetry collects Aruba / HP AOS-S CPU, hpLocalMemTable memory, firmware, location and ignores unsupported temp sensor status enum', async () => {
  await withMockSnmpServer(
    [
      {
        oid: '1.3.6.1.2.1.1.1.0',
        tag: 0x04,
        rawValue: Buffer.from('Aruba JL253A 2930F-24G-4SFP+ Switch, revision WC.16.11.0018', 'utf8'),
      },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.11.2.3.7.11.161') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(8640000) }, // 86400s = 1d
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SW-ARUBA-CORE', 'utf8') },
      { oid: '1.3.6.1.2.1.1.6.0', tag: 0x04, rawValue: Buffer.from('Rack Principal - Sala TI', 'utf8') },
      { oid: '1.3.6.1.2.1.2.2.1.8.1', tag: 0x02, rawValue: encodeRawIntValue(1) }, // up
      { oid: '1.3.6.1.2.1.2.2.1.8.2', tag: 0x02, rawValue: encodeRawIntValue(2) }, // down
      // hpicfSensorStatus = 4 (good) — NÃO deve ser interpretado como 4°C
      { oid: '1.3.6.1.4.1.11.2.14.11.1.2.6.1.4.1', tag: 0x02, rawValue: encodeRawIntValue(4) },
      // hpLocalMemTable: Total 200MB, Alloc 85MB -> 42.5%
      { oid: '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.5.1', tag: 0x02, rawValue: encodeRawIntValue(200_000_000) },
      { oid: '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.6.1', tag: 0x02, rawValue: encodeRawIntValue(115_000_000) },
      { oid: '1.3.6.1.4.1.11.2.14.11.5.1.1.2.1.1.1.7.1', tag: 0x02, rawValue: encodeRawIntValue(85_000_000) },
      // hpSwitchCpuStat: 18%
      { oid: '1.3.6.1.4.1.11.2.14.11.5.1.9.6.1.0', tag: 0x02, rawValue: encodeRawIntValue(18) },
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'aruba_hp');
      assert.equal(res.sysName, 'SW-ARUBA-CORE');
      assert.equal(res.sysLocation, 'Rack Principal - Sala TI');
      assert.equal(res.firmware, 'WC.16.11.0018');
      assert.equal(res.uptimeSec, 86400);
      assert.equal(res.cpuUsage, 18);
      assert.equal(res.memoryUsage, 42.5);
      assert.equal(res.temperatureC, null);
      assert.equal(res.activeInterfaces, 1);
    },
  );
});

test('collectSnmpTelemetry collects Ruckus / Brocade CPU, Memory and 0.5°C Temperature', async () => {
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Ruckus ICX7150-48P Version 08.0.95gT213', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.1991.1.3.62.2.1') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(120000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SW-RUCKUS-01', 'utf8') },
      { oid: '1.3.6.1.4.1.1991.1.1.1.1.18.0', tag: 0x02, rawValue: encodeRawIntValue(93) }, // 93 / 2 = 46.5°C
      { oid: '1.3.6.1.4.1.1991.1.1.2.1.35.0', tag: 0x02, rawValue: encodeRawIntValue(27) }, // 27%
      { oid: '1.3.6.1.4.1.1991.1.1.2.1.53.0', tag: 0x02, rawValue: encodeRawIntValue(54) }, // 54%
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'ruckus_brocade');
      assert.equal(res.cpuUsage, 27);
      assert.equal(res.memoryUsage, 54);
      assert.equal(res.temperatureC, 46.5);
    },
  );
});

test('collectSnmpTelemetry collects Cisco CPU, Memory Pool and Temperature', async () => {
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Cisco IOS Software, Catalyst 2960X, Version 15.2(7)E6', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.9.1.2066') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(500000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SW-CISCO-2960X', 'utf8') },
      { oid: '1.3.6.1.4.1.9.9.13.1.3.1.3.1005', tag: 0x02, rawValue: encodeRawIntValue(39) }, // 39°C
      { oid: '1.3.6.1.4.1.9.9.48.1.1.1.5.1', tag: 0x02, rawValue: encodeRawIntValue(70_000_000) },
      { oid: '1.3.6.1.4.1.9.9.48.1.1.1.6.1', tag: 0x02, rawValue: encodeRawIntValue(30_000_000) }, // 70%
      { oid: '1.3.6.1.4.1.9.9.109.1.1.1.1.7.1', tag: 0x02, rawValue: encodeRawIntValue(33) }, // 33%
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'cisco');
      assert.equal(res.cpuUsage, 33);
      assert.equal(res.memoryUsage, 70);
      assert.equal(res.temperatureC, 39);
    },
  );
});

test('collectSnmpTelemetry collects Enterasys / Extreme CPU (tenths of %), Memory and Temperature', async () => {
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Enterasys Networks B5G124-48P2 Firmware 06.81.03', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.5624.2.1.132') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(200000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SW-ENTERASYS-01', 'utf8') },
      { oid: '1.3.6.1.2.1.99.1.1.1.1.10', tag: 0x02, rawValue: encodeRawIntValue(8) }, // celsius
      { oid: '1.3.6.1.2.1.99.1.1.1.2.10', tag: 0x02, rawValue: encodeRawIntValue(9) }, // units
      { oid: '1.3.6.1.2.1.99.1.1.1.3.10', tag: 0x02, rawValue: encodeRawIntValue(1) }, // precision 1
      { oid: '1.3.6.1.2.1.99.1.1.1.4.10', tag: 0x02, rawValue: encodeRawIntValue(415) }, // 41.5°C
      { oid: '1.3.6.1.4.1.5624.1.2.49.1.1.1.1.4.1', tag: 0x02, rawValue: encodeRawIntValue(245) }, // 24.5%
      { oid: '1.3.6.1.4.1.5624.1.2.49.1.3.1.1.4.1', tag: 0x02, rawValue: encodeRawIntValue(100_000) }, // Total
      { oid: '1.3.6.1.4.1.5624.1.2.49.1.3.1.1.5.1', tag: 0x02, rawValue: encodeRawIntValue(35_000) }, // Free -> 65%
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'enterasys_extreme');
      assert.equal(res.cpuUsage, 24.5);
      assert.equal(res.memoryUsage, 65);
      assert.equal(res.temperatureC, 41.5);
    },
  );
});

test('snmpGet, snmpWalk and collectSnmpTelemetry collect MikroTik / Generic HOST-RESOURCES + UCD metrics over UDP', async () => {
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Switch Core MikroTik CRS326 RouterOS 7.14.2', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.14988.1') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: Buffer.from([0x00, 0x05, 0x7e, 0x40]) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SW-CORE-01', 'utf8') },
      { oid: '1.3.6.1.2.1.25.3.3.1.2.1', tag: 0x02, rawValue: Buffer.from([30]) },
      { oid: '1.3.6.1.2.1.25.3.3.1.2.2', tag: 0x02, rawValue: Buffer.from([50]) },
      { oid: '1.3.6.1.4.1.2021.4.5.0', tag: 0x02, rawValue: Buffer.from([0x00, 0x0f, 0x42, 0x40]) },
      { oid: '1.3.6.1.4.1.2021.4.6.0', tag: 0x02, rawValue: Buffer.from([0x00, 0x06, 0x1a, 0x80]) },
      { oid: '1.3.6.1.4.1.14988.1.1.3.10.0', tag: 0x02, rawValue: Buffer.from([0x01, 0xc2]) },
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const getRes = await snmpGet(target, ['1.3.6.1.2.1.1.5.0']);
      assert.ok(getRes && getRes[0].value === 'SW-CORE-01');

      const walkCpu = await snmpWalk(target, '1.3.6.1.2.1.25.3.3.1.2');
      assert.equal(walkCpu.length, 2);

      const telemetry = await collectSnmpTelemetry(9999, target);
      assert.equal(telemetry.ok, true);
      assert.equal(telemetry.vendor, 'mikrotik');
      assert.equal(telemetry.firmware, '7.14.2');
      assert.equal(telemetry.sysName, 'SW-CORE-01');
      assert.equal(telemetry.uptimeSec, 3600);
      assert.equal(telemetry.cpuUsage, 40);
      assert.equal(telemetry.memoryUsage, 60);
      assert.equal(telemetry.temperatureC, 45);
    },
  );
});

test('collectSnmpTelemetry collects FortiGate CPU, Memory and Hardware Temperature Sensor', async () => {
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('FortiGate-100F v7.2.8', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.12356.101.1.1006') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(900000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('FW-BORDA-01', 'utf8') },
      { oid: '1.3.6.1.4.1.12356.101.4.1.3.0', tag: 0x02, rawValue: encodeRawIntValue(14) }, // CPU 14%
      { oid: '1.3.6.1.4.1.12356.101.4.1.4.0', tag: 0x02, rawValue: encodeRawIntValue(48) }, // Mem 48%
      { oid: '1.3.6.1.4.1.12356.101.4.3.2.1.2.1', tag: 0x04, rawValue: Buffer.from('FAN1 Speed', 'utf8') },
      { oid: '1.3.6.1.4.1.12356.101.4.3.2.1.2.2', tag: 0x04, rawValue: Buffer.from('CPU Core Temp', 'utf8') },
      { oid: '1.3.6.1.4.1.12356.101.4.3.2.1.3.1', tag: 0x04, rawValue: Buffer.from('4200', 'utf8') },
      { oid: '1.3.6.1.4.1.12356.101.4.3.2.1.3.2', tag: 0x04, rawValue: Buffer.from('47', 'utf8') },
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'fortigate');
      assert.equal(res.cpuUsage, 14);
      assert.equal(res.memoryUsage, 48);
      assert.equal(res.temperatureC, 47);
    },
  );
});

test('collectSnmpTelemetry collects APC PowerNet-MIB and RFC 1628 UPS-MIB load, battery and temperature', async () => {
  // 1. APC Smart-UPS (.318)
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('APC Web/SNMP Management Card Smart-UPS 3000', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.318.1.3.27') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(450000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('UPS-RACK-01', 'utf8') },
      { oid: '1.3.6.1.4.1.318.1.1.1.2.2.1.0', tag: 0x42, rawValue: encodeRawIntValue(100) }, // Bateria 100%
      { oid: '1.3.6.1.4.1.318.1.1.1.2.2.2.0', tag: 0x42, rawValue: encodeRawIntValue(28) }, // Temp 28°C
      { oid: '1.3.6.1.4.1.318.1.1.1.4.2.3.0', tag: 0x42, rawValue: encodeRawIntValue(37) }, // Carga 37%
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'ups');
      assert.equal(res.cpuUsage, 37);
      assert.equal(res.memoryUsage, 100);
      assert.equal(res.temperatureC, 28);
    },
  );

  // 2. Nobreak Genérico RFC 1628 UPS-MIB (1.3.6.1.2.1.33)
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('NetAgent SNMP Card', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.99999.1') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(320000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('NOBREAK-TI', 'utf8') },
      { oid: '1.3.6.1.2.1.33.1.2.4.0', tag: 0x02, rawValue: encodeRawIntValue(96) }, // Bateria 96%
      { oid: '1.3.6.1.2.1.33.1.2.7.0', tag: 0x02, rawValue: encodeRawIntValue(31) }, // Temp 31°C
      { oid: '1.3.6.1.2.1.33.1.4.4.1.5.1', tag: 0x02, rawValue: encodeRawIntValue(52) }, // Carga 52%
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.vendor, 'ups');
      assert.equal(res.cpuUsage, 52);
      assert.equal(res.memoryUsage, 96);
      assert.equal(res.temperatureC, 31);
    },
  );
});

test('collectSnmpTelemetry collects IP Camera (embedded Linux) via HOST-RESOURCES-MIB hrStorageTable RAM', async () => {
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Linux Hikvision-DS-2CD2143G2 4.19.90 armv7l', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.8072.3.2.10') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(720000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('CAM-PORTARIA-01', 'utf8') },
      { oid: '1.3.6.1.2.1.25.2.3.1.2.1', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.2.1.25.2.1.2') }, // RAM
      { oid: '1.3.6.1.2.1.25.2.3.1.5.1', tag: 0x02, rawValue: encodeRawIntValue(512_000) }, // Total
      { oid: '1.3.6.1.2.1.25.2.3.1.6.1', tag: 0x02, rawValue: encodeRawIntValue(256_000) }, // Used -> 50%
      { oid: '1.3.6.1.2.1.25.3.3.1.2.1', tag: 0x02, rawValue: encodeRawIntValue(22) }, // CPU 22%
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.sysName, 'CAM-PORTARIA-01');
      assert.equal(res.cpuUsage, 22);
      assert.equal(res.memoryUsage, 50);
      assert.equal(res.diskPercent, null);
      assert.equal(res.diskPartitions.length, 0);
    },
  );
});

test('collectSnmpTelemetry collects fixed disks exclusively from hrStorageTable (hrStorageFixedDisk) ignoring RAM', async () => {
  // Allocation unit = 4096 bytes
  // Partition 1 (C:): Size = 100_000_000 units (~381.5 GB), Used = 75_000_000 units (75.0%)
  // Partition 2 (D:): Size = 300_000_000 units (~1.12 TB), Used = 150_000_000 units (50.0%)
  // Partition 3 (RAM): hrStorageRam (.2) — MUST BE IGNORED in disk calculation
  await withMockSnmpServer(
    [
      { oid: '1.3.6.1.2.1.1.1.0', tag: 0x04, rawValue: Buffer.from('Windows Server 2022', 'utf8') },
      { oid: '1.3.6.1.2.1.1.2.0', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.4.1.311.1.1.3.1.2') },
      { oid: '1.3.6.1.2.1.1.3.0', tag: 0x43, rawValue: encodeRawIntValue(500000) },
      { oid: '1.3.6.1.2.1.1.5.0', tag: 0x04, rawValue: Buffer.from('SRV-WIN-01', 'utf8') },
      // Index 1: C: (FixedDisk .4)
      { oid: '1.3.6.1.2.1.25.2.3.1.2.1', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.2.1.25.2.1.4') },
      { oid: '1.3.6.1.2.1.25.2.3.1.3.1', tag: 0x04, rawValue: Buffer.from('C:\\ Label:OS  Serial Number abcd1234', 'utf8') },
      { oid: '1.3.6.1.2.1.25.2.3.1.4.1', tag: 0x02, rawValue: encodeRawIntValue(4096) },
      { oid: '1.3.6.1.2.1.25.2.3.1.5.1', tag: 0x02, rawValue: encodeRawIntValue(100_000_000) },
      { oid: '1.3.6.1.2.1.25.2.3.1.6.1', tag: 0x02, rawValue: encodeRawIntValue(75_000_000) },
      // Index 2: D: (FixedDisk .4)
      { oid: '1.3.6.1.2.1.25.2.3.1.2.2', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.2.1.25.2.1.4') },
      { oid: '1.3.6.1.2.1.25.2.3.1.3.2', tag: 0x04, rawValue: Buffer.from('D:\\ Label:Dados', 'utf8') },
      { oid: '1.3.6.1.2.1.25.2.3.1.4.2', tag: 0x02, rawValue: encodeRawIntValue(4096) },
      { oid: '1.3.6.1.2.1.25.2.3.1.5.2', tag: 0x02, rawValue: encodeRawIntValue(300_000_000) },
      { oid: '1.3.6.1.2.1.25.2.3.1.6.2', tag: 0x02, rawValue: encodeRawIntValue(150_000_000) },
      // Index 3: Physical RAM (.2)
      { oid: '1.3.6.1.2.1.25.2.3.1.2.3', tag: 0x06, rawValue: encodeRawOidValue('1.3.6.1.2.1.25.2.1.2') },
      { oid: '1.3.6.1.2.1.25.2.3.1.3.3', tag: 0x04, rawValue: Buffer.from('Physical Memory', 'utf8') },
      { oid: '1.3.6.1.2.1.25.2.3.1.4.3', tag: 0x02, rawValue: encodeRawIntValue(65536) },
      { oid: '1.3.6.1.2.1.25.2.3.1.5.3', tag: 0x02, rawValue: encodeRawIntValue(500_000) },
      { oid: '1.3.6.1.2.1.25.2.3.1.6.3', tag: 0x02, rawValue: encodeRawIntValue(200_000) }, // 40% RAM
    ],
    async (port) => {
      const target = { host: '127.0.0.1', port, community: 'public', version: '2c' as const };
      const res = await collectSnmpTelemetry(null, target);
      assert.equal(res.ok, true);
      assert.equal(res.memoryUsage, 40);
      assert.equal(res.diskPartitions.length, 2);
      assert.equal(res.diskPartitions[0].mount, 'C:');
      assert.equal(res.diskPartitions[0].percent, 75);
      assert.equal(res.diskPartitions[1].mount, 'D:');
      assert.equal(res.diskPartitions[1].percent, 50);
      // Total = 400_000_000 * 4096, Used = 225_000_000 * 4096 -> 56.3%
      assert.equal(res.diskTotalBytes, 400_000_000 * 4096);
      assert.equal(res.diskUsedBytes, 225_000_000 * 4096);
      assert.equal(res.diskFreeBytes, 175_000_000 * 4096);
      assert.equal(res.diskPercent, 56.3);
    },
  );
});
