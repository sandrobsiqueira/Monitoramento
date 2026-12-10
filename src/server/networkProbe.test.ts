import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalHostTarget, parsePingOutput, parseWindowsSensorJson } from './networkProbe';
import { consolidateDiskMetrics, parseLibreHardwareMonitorJson } from './hardwareMonitor';
import { formatStorageSize, normalizeDiskMountLabel } from '../utils/validation';

test('parsePingOutput parses Windows PT-BR reachable sub-millisecond reply', () => {
  const output = `
Disparando 127.0.0.1 com 32 bytes de dados:
Resposta de 127.0.0.1: bytes=32 tempo<1ms TTL=128

Estatisticas do Ping para 127.0.0.1:
    Pacotes: Enviados = 1, Recebidos = 1, Perdidos = 0 (0% de perda),
`;
  const res = parsePingOutput(output, 0, 'win32', 14.2);
  assert.equal(res.reachable, true);
  assert.equal(res.pingMs, 0.5);
  assert.equal(res.packetLossPct, 0);
});

test('parsePingOutput parses Windows PT-BR reachable reply with ms latency', () => {
  const output = `
Disparando 192.168.1.1 com 32 bytes de dados:
Resposta de 192.168.1.1: bytes=32 tempo=14ms TTL=64

Estatisticas do Ping para 192.168.1.1:
    Pacotes: Enviados = 1, Recebidos = 1, Perdidos = 0 (0% de perda),
`;
  const res = parsePingOutput(output, 0, 'win32', 20);
  assert.equal(res.reachable, true);
  assert.equal(res.pingMs, 14);
  assert.equal(res.packetLossPct, 0);
});

test('parsePingOutput detects Windows unreachable host even when exitCode is 0', () => {
  const output = `
Disparando 192.168.1.250 com 32 bytes de dados:
Resposta de 192.168.1.10: Host de destino inacessivel.

Estatisticas do Ping para 192.168.1.250:
    Pacotes: Enviados = 1, Recebidos = 1, Perdidos = 0 (0% de perda),
`;
  const res = parsePingOutput(output, 0, 'win32', 1200);
  assert.equal(res.reachable, false);
  assert.equal(res.pingMs, null);
  assert.equal(res.packetLossPct, 100);
});

test('parsePingOutput detects Windows request timed out', () => {
  const output = `
Disparando 192.0.2.1 com 32 bytes de dados:
Esgotado o tempo limite do pedido.

Estatisticas do Ping para 192.0.2.1:
    Pacotes: Enviados = 1, Recebidos = 0, Perdidos = 1 (100% de perda),
`;
  const res = parsePingOutput(output, 1, 'win32', 1500);
  assert.equal(res.reachable, false);
  assert.equal(res.pingMs, null);
  assert.equal(res.packetLossPct, 100);
});

test('parsePingOutput parses Linux reachable and unreachable outputs', () => {
  const okOutput = `
PING 8.8.8.8 (8.8.8.8) 56(84) bytes of data.
64 bytes from 8.8.8.8: icmp_seq=1 ttl=117 time=12.4 ms

--- 8.8.8.8 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
`;
  const ok = parsePingOutput(okOutput, 0, 'linux', 15);
  assert.equal(ok.reachable, true);
  assert.equal(ok.pingMs, 12.4);
  assert.equal(ok.packetLossPct, 0);

  const failOutput = `
PING 192.0.2.1 (192.0.2.1) 56(84) bytes of data.

--- 192.0.2.1 ping statistics ---
1 packets transmitted, 0 received, 100% packet loss, time 0ms
`;
  const fail = parsePingOutput(failOutput, 1, 'linux', 2000);
  assert.equal(fail.reachable, false);
  assert.equal(fail.pingMs, null);
  assert.equal(fail.packetLossPct, 100);
});

test('isLocalHostTarget identifies loopback addresses and rejects remote IPs', () => {
  assert.equal(isLocalHostTarget('127.0.0.1'), true);
  assert.equal(isLocalHostTarget('localhost'), true);
  assert.equal(isLocalHostTarget('8.8.8.8'), false);
});

test('parseWindowsSensorJson parses temperature and converts bytes/sec to Mbps', () => {
  const parsed = parseWindowsSensorJson('{"temp":48.6,"rxBps":1250000,"txBps":625000}');
  assert.equal(parsed.temperatureC, 48.6);
  assert.equal(parsed.networkRxMbps, 10);
  assert.equal(parsed.networkTxMbps, 5);

  const invalidTemp = parseWindowsSensorJson('{"temp":250,"rxBps":0,"txBps":0}');
  assert.equal(invalidTemp.temperatureC, null);
  assert.equal(invalidTemp.networkRxMbps, 0);
  assert.equal(invalidTemp.networkTxMbps, 0);
});

test('formatStorageSize switches automatically between GB and TB at 1024 GB', () => {
  const GiB = 1024 ** 3;
  assert.equal(formatStorageSize(null), '—');
  assert.equal(formatStorageSize(428.5 * GiB), '428.5 GB');
  assert.equal(formatStorageSize(1024 * GiB), '1.00 TB');
  assert.equal(formatStorageSize(1.82 * 1024 * GiB), '1.82 TB');
});

test('normalizeDiskMountLabel cleans Windows SNMP labels and preserves POSIX paths', () => {
  assert.equal(normalizeDiskMountLabel('C:\\ Label:Sistema  Serial Number 1a2b3c4d'), 'C:');
  assert.equal(normalizeDiskMountLabel('d:/'), 'D:');
  assert.equal(normalizeDiskMountLabel('/var/lib/docker'), '/var/lib/docker');
});

test('parseLibreHardwareMonitorJson extracts CPU Package/Tctl/Core and Storage SMART temperatures', () => {
  const sampleTree = {
    Text: 'Sensor',
    Children: [
      {
        Text: 'SRV-PROD-01',
        Children: [
          {
            Text: 'Intel Core i7-13700K',
            ImageURL: 'images_icon/cpu.png',
            Children: [
              {
                Text: 'Temperatures',
                Children: [
                  { Text: 'CPU Core #1', Value: '52,0 °C' },
                  { Text: 'CPU Core #2', Value: '56,0 °C' },
                  { Text: 'CPU Package', Value: '61,5 °C' },
                ],
              },
            ],
          },
          {
            Text: 'Samsung SSD 980 PRO 1TB',
            ImageURL: 'images_icon/hdd.png',
            Children: [
              {
                Text: 'Temperatures',
                Children: [{ Text: 'Temperature', Value: '39,0 °C' }],
              },
            ],
          },
        ],
      },
    ],
  };

  const parsed = parseLibreHardwareMonitorJson(sampleTree);
  assert.equal(parsed.source, 'LibreHardwareMonitor');
  assert.equal(parsed.cpuTempC, 61.5);
  assert.deepEqual(parsed.diskTempsC, [39]);

  // Fallback para média dos núcleos quando não houver Package nem Tctl
  const coresOnlyTree = {
    Text: 'AMD Ryzen 7',
    ImageURL: 'images_icon/cpu.png',
    Children: [
      {
        Text: 'Temperatures',
        Children: [
          { Text: 'CPU Core #1', Value: '50.0 °C' },
          { Text: 'CPU Core #2', Value: '60.0 °C' },
        ],
      },
    ],
  };
  const parsedCores = parseLibreHardwareMonitorJson(coresOnlyTree);
  assert.equal(parsedCores.cpuTempC, 55);
});

test('consolidateDiskMetrics aggregates partitions accurately', () => {
  const GiB = 1024 ** 3;
  const summary = consolidateDiskMetrics([
    {
      mount: 'C:',
      fstype: 'NTFS',
      used_bytes: 300 * GiB,
      free_bytes: 200 * GiB,
      total_bytes: 500 * GiB,
      percent: 60,
      temp_c: 38,
    },
    {
      mount: 'D:',
      fstype: 'NTFS',
      used_bytes: 500 * GiB,
      free_bytes: 500 * GiB,
      total_bytes: 1000 * GiB,
      percent: 50,
      temp_c: 35,
    },
  ]);
  assert.equal(summary.diskTotalBytes, 1500 * GiB);
  assert.equal(summary.diskUsedBytes, 800 * GiB);
  assert.equal(summary.diskFreeBytes, 700 * GiB);
  assert.equal(summary.diskPercent, 53.3);
  assert.equal(summary.diskPartitions.length, 2);
});
