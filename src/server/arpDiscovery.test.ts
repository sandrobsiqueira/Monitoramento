import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSweepTargetsForCidr,
  clearLastArpScanResult,
  expandCidrHosts,
  expandIpRangeHosts,
  extractModelAndFirmware,
  getLastArpScanResult,
  isIpInCidr,
  isIpInRange,
  parseArpTableOutput,
  parseSnmpSysDescrFromPacket,
  resolveScanSpeed,
  stopActiveArpScan,
} from './arpDiscovery';
import { buildPaginationRange } from '../utils/pagination';
import {
  isLocallyAdministeredMac,
  lookupLocalVendor,
  suggestAssetType,
} from './ouiLookup';
import {
  ipv4ToInt,
  isValidCidrSubnet,
  isValidIpv4,
  netmaskToPrefixStrict,
  normalizeMacAddress,
  parseIpRangeNotation,
  parseSubnetInput,
  prefixToNetmask,
  validateInventoryInput,
  validateIpRange,
  validateScanFavoriteInput,
} from '../utils/validation';

test('normalizeMacAddress normalizes hyphen, colon and lowercase MAC addresses', () => {
  assert.equal(normalizeMacAddress('c0-94-ad-5e-49-46'), 'C0:94:AD:5E:49:46');
  assert.equal(normalizeMacAddress('00:1a:3f:aa:bb:cc'), '00:1A:3F:AA:BB:CC');
  assert.equal(normalizeMacAddress('invalid-mac'), null);
});

test('isValidCidrSubnet, expandCidrHosts and buildSweepTargetsForCidr handle valid /8 to /30 subnets', () => {
  assert.equal(isValidCidrSubnet('10.0.0.0/8'), true);
  assert.equal(isValidCidrSubnet('172.16.0.0/12'), true);
  assert.equal(isValidCidrSubnet('10.0.0.0/16'), true);
  assert.equal(isValidCidrSubnet('192.168.0.0/22'), true);
  assert.equal(isValidCidrSubnet('192.168.1.0/24'), true);
  assert.equal(isValidCidrSubnet('192.168.1.0/30'), true);
  assert.equal(isValidCidrSubnet('10.0.0.0/7'), false);
  assert.equal(isValidCidrSubnet('192.168.1.0/31'), false);
  assert.equal(isValidCidrSubnet('192.168.1.0/32'), false);
  assert.equal(isValidCidrSubnet('999.1.1.0/24'), false);

  const hosts30 = expandCidrHosts('192.168.1.0/30');
  assert.deepEqual(hosts30, ['192.168.1.1', '192.168.1.2']);

  // Garante que expandCidrHosts respeita o limite seguro mesmo em /8
  const capped8 = expandCidrHosts('10.0.0.0/8', 50);
  assert.equal(capped8.length, 50);
  assert.equal(capped8[0], '10.0.0.1');

  // Garante varredura direcionada segura em /8 e /16 sem estourar memória
  const plan16 = buildSweepTargetsForCidr('10.20.0.0/16', ['10.20.5.10'], ['10.20.1.42'], 1024);
  assert.equal(plan16.isLargeSubnet, true);
  assert.ok(plan16.hosts.length <= 1024 && plan16.hosts.length > 0);
  assert.ok(plan16.hosts.includes('10.20.1.1'));
  assert.ok(plan16.hosts.includes('10.20.5.10'));
  assert.ok(plan16.targetedBlocks.includes('10.20.1.0/24'));

  assert.equal(isIpInCidr('10.255.12.5', '10.0.0.0/8'), true);
  assert.equal(isIpInCidr('11.0.0.1', '10.0.0.0/8'), false);
  assert.equal(isIpInCidr('172.16.45.10', '172.16.0.0/16'), true);
  assert.equal(isIpInCidr('192.168.1.42', '192.168.1.0/24'), true);
  assert.equal(isIpInCidr('192.168.2.42', '192.168.1.0/24'), false);
});

test('parseArpTableOutput parses Windows PT-BR arp -a and filters multicast/broadcast', () => {
  const sampleWin = `
Interface: 192.168.1.6 --- 0x14
  Endereço IP           Endereço físico       Tipo
  192.168.1.1           c0-94-ad-5e-49-46     dinâmico
  192.168.1.2           34-a6-ef-32-51-6f     dinâmico
  192.168.1.255         ff-ff-ff-ff-ff-ff     estático
  224.0.0.22            01-00-5e-00-00-16     estático
`;
  const entries = parseArpTableOutput(sampleWin, 'win32');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].ip_address, '192.168.1.1');
  assert.equal(entries[0].mac_address, 'C0:94:AD:5E:49:46');
  assert.equal(entries[1].ip_address, '192.168.1.2');
  assert.equal(entries[1].mac_address, '34:A6:EF:32:51:6F');
});

test('parseArpTableOutput parses Linux ip neigh output', () => {
  const sampleLinux = `
192.168.1.1 dev eth0 lladdr 14:cc:20:aa:bb:cc REACHABLE
192.168.1.20 dev eth0 FAILED
192.168.1.30 dev eth0 lladdr 00:1a:3f:11:22:33 STALE
`;
  const entries = parseArpTableOutput(sampleLinux, 'linux');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].mac_address, '14:CC:20:AA:BB:CC');
  assert.equal(entries[1].mac_address, '00:1A:3F:11:22:33');
});

test('OUI lookup identifies known vendors, randomized MACs, and suggests asset type', () => {
  assert.equal(lookupLocalVendor('14:CC:20:11:22:33'), 'TP-Link');
  assert.equal(lookupLocalVendor('00:1A:3F:44:55:66'), 'Intelbras');
  assert.equal(isLocallyAdministeredMac('0E:58:30:F5:84:4E'), true);
  assert.equal(isLocallyAdministeredMac('C0:94:AD:5E:49:46'), false);

  assert.equal(
    suggestAssetType({ ipAddress: '192.168.1.1', fabricante: 'TP-Link' }),
    'switch',
  );
  assert.equal(
    suggestAssetType({ ipAddress: '192.168.1.40', fabricante: 'Epson' }),
    'periferico',
  );
  assert.equal(
    suggestAssetType({ ipAddress: '192.168.1.10', fabricante: 'Dell' }),
    'servidor',
  );
});

test('parseSnmpSysDescrFromPacket and extractModelAndFirmware decode SNMP and banners', () => {
  const descr = Buffer.from('MikroTik RouterOS 7.14.2 RB750Gr3', 'utf8');
  const oid = Buffer.from([0x06, 0x08, 0x2b, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00]);
  const packet = Buffer.concat([oid, Buffer.from([0x04, descr.length]), descr]);

  const parsedDescr = parseSnmpSysDescrFromPacket(packet);
  assert.equal(parsedDescr, 'MikroTik RouterOS 7.14.2 RB750Gr3');

  const meta = extractModelAndFirmware({
    snmpDescr: parsedDescr,
    sshBanner: null,
    httpServer: null,
    httpTitle: null,
  });
  assert.equal(meta.modelo, 'MikroTik RouterOS 7.14.2 RB750Gr3');
  assert.equal(meta.firmware, '7.14.2');
});

test('validateInventoryInput validates required fields and MAC format', () => {
  assert.equal(
    validateInventoryInput({
      nome: 'Switch Core',
      ip_address: '192.168.1.1',
      mac_address: 'c0-94-ad-5e-49-46',
      fabricante: 'TP-Link',
      localizacao: 'Rack Principal',
      asset_type: 'switch',
    }),
    null,
  );
  const badMac = validateInventoryInput({
    nome: 'Switch Core',
    ip_address: '192.168.1.1',
    mac_address: 'ZZ:ZZ',
    fabricante: 'TP-Link',
    localizacao: 'Rack Principal',
  });
  assert.ok(badMac && badMac.includes('MAC'));
});

test('stopActiveArpScan and clearLastArpScanResult work safely when idle', () => {
  const stopRes = stopActiveArpScan();
  assert.equal(stopRes.stopped, true);
  assert.equal(stopRes.wasRunning, false);

  clearLastArpScanResult();
  assert.equal(getLastArpScanResult(), null);
});

test('buildPaginationRange generates numbered pages with ellipsis for large datasets', () => {
  assert.deepEqual(buildPaginationRange(1, 1), [1]);
  assert.deepEqual(buildPaginationRange(2, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildPaginationRange(1, 12), [1, 2, 3, 4, 'ellipsis', 12]);
  assert.deepEqual(buildPaginationRange(6, 12), [1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
  assert.deepEqual(buildPaginationRange(12, 12), [1, 'ellipsis', 9, 10, 11, 12]);
});

test('validateIpRange, parseIpRangeNotation, expandIpRangeHosts and isIpInRange handle IP ranges safely', () => {
  assert.equal(isValidIpv4('192.168.1.10'), true);
  assert.equal(isValidIpv4('192.168.1.256'), false);
  assert.equal(isValidIpv4('not-an-ip'), false);

  assert.deepEqual(parseIpRangeNotation('192.168.1.10-192.168.1.50'), {
    ip_inicial: '192.168.1.10',
    ip_final: '192.168.1.50',
  });
  assert.deepEqual(parseIpRangeNotation('192.168.1.10 - 192.168.1.50'), {
    ip_inicial: '192.168.1.10',
    ip_final: '192.168.1.50',
  });
  assert.deepEqual(parseIpRangeNotation('192.168.1.10-50'), {
    ip_inicial: '192.168.1.10',
    ip_final: '192.168.1.50',
  });
  assert.equal(parseIpRangeNotation('192.168.1.0/24'), null);

  const okRange = validateIpRange('192.168.1.10', '192.168.1.50');
  assert.equal(okRange.valid, true);
  assert.equal(okRange.count, 41);

  const singleRange = validateIpRange('10.81.18.124', '10.81.18.124');
  assert.equal(singleRange.valid, true);
  assert.equal(singleRange.count, 1);

  const inverted = validateIpRange('192.168.1.50', '192.168.1.10');
  assert.equal(inverted.valid, false);
  assert.ok(inverted.error && inverted.error.includes('menor ou igual'));

  const tooBig = validateIpRange('10.0.0.0', '10.2.0.0'); // 131.073 > 65.536
  assert.equal(tooBig.valid, false);
  assert.ok(tooBig.error && tooBig.error.includes('65.536'));

  const expanded = expandIpRangeHosts('192.168.1.10', '192.168.1.12');
  assert.deepEqual(expanded, ['192.168.1.10', '192.168.1.11', '192.168.1.12']);

  assert.equal(
    isIpInRange('192.168.1.11', ipv4ToInt('192.168.1.10'), ipv4ToInt('192.168.1.12')),
    true,
  );
  assert.equal(
    isIpInRange('192.168.1.13', ipv4ToInt('192.168.1.10'), ipv4ToInt('192.168.1.12')),
    false,
  );
});

test('validateScanFavoriteInput validates CIDR and IP range favorites properly', () => {
  assert.equal(
    validateScanFavoriteInput({
      nome: 'VLAN Switches',
      tipo: 'CIDR',
      cidr: '10.81.18.0/24',
      descricao: 'Switches de acesso',
    }),
    null,
  );
  assert.equal(
    validateScanFavoriteInput({
      nome: 'VLAN Câmeras',
      tipo: 'FAIXA',
      ip_inicial: '192.168.1.10',
      ip_final: '192.168.1.50',
    }),
    null,
  );
  assert.ok(
    validateScanFavoriteInput({
      nome: 'A',
      tipo: 'CIDR',
      cidr: '10.81.18.0/24',
    }),
  );
  assert.ok(
    validateScanFavoriteInput({
      nome: 'Faixa Inválida',
      tipo: 'FAIXA',
      ip_inicial: '192.168.1.50',
      ip_final: '192.168.1.10',
    }),
  );
});

test('parseSubnetInput e netmaskToPrefixStrict aceitam CIDR /8-/30 e máscara decimal completa', () => {
  assert.equal(netmaskToPrefixStrict('255.255.255.0'), 24);
  assert.equal(netmaskToPrefixStrict('255.255.240.0'), 20);
  assert.equal(netmaskToPrefixStrict('255.0.0.0'), 8);
  assert.equal(netmaskToPrefixStrict('255.255.255.252'), 30);
  assert.equal(netmaskToPrefixStrict('255.0.255.0'), null);
  assert.equal(netmaskToPrefixStrict('255.255.255.255'), null);
  assert.equal(prefixToNetmask(20), '255.255.240.0');

  const p1 = parseSubnetInput('10.81.0.0/255.255.240.0');
  assert.ok(p1);
  assert.equal(p1.cidr, '10.81.0.0/20');
  assert.equal(p1.netmask, '255.255.240.0');
  assert.equal(p1.totalHosts, 4094);

  const p2 = parseSubnetInput('10.81.18.5', '255.255.240.0');
  assert.ok(p2);
  assert.equal(p2.cidr, '10.81.16.0/20');

  const p3 = parseSubnetInput('192.168.1.50', '/24');
  assert.ok(p3);
  assert.equal(p3.cidr, '192.168.1.0/24');
  assert.equal(p3.totalHosts, 254);

  assert.equal(isValidCidrSubnet('192.168.1.0/255.255.255.0'), true);
  assert.equal(parseSubnetInput('10.81.0.0/31'), null);
  assert.equal(parseSubnetInput('10.81.0.0/7'), null);
});

test('resolveScanSpeed mapeia leve(32), normal(64), turbo(128) e aplica clamp seguro', () => {
  assert.deepEqual(resolveScanSpeed('leve'), { velocidade: 'leve', maxWorkers: 32 });
  assert.deepEqual(resolveScanSpeed('normal'), { velocidade: 'normal', maxWorkers: 64 });
  assert.deepEqual(resolveScanSpeed('turbo'), { velocidade: 'turbo', maxWorkers: 128 });
  assert.deepEqual(resolveScanSpeed(undefined), { velocidade: 'normal', maxWorkers: 64 });
  assert.deepEqual(resolveScanSpeed(undefined, 999), { velocidade: 'turbo', maxWorkers: 128 });
  assert.deepEqual(resolveScanSpeed(undefined, 2), { velocidade: 'leve', maxWorkers: 8 });
});
