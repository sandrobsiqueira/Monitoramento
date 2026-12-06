import test from 'node:test';
import assert from 'node:assert/strict';
import {
  expandCidrHosts,
  extractModelAndFirmware,
  isIpInCidr,
  parseArpTableOutput,
  parseSnmpSysDescrFromPacket,
} from './arpDiscovery';
import {
  isLocallyAdministeredMac,
  lookupLocalVendor,
  suggestAssetType,
} from './ouiLookup';
import {
  isValidCidrSubnet,
  normalizeMacAddress,
  validateInventoryInput,
} from '../utils/validation';

test('normalizeMacAddress normalizes hyphen, colon and lowercase MAC addresses', () => {
  assert.equal(normalizeMacAddress('c0-94-ad-5e-49-46'), 'C0:94:AD:5E:49:46');
  assert.equal(normalizeMacAddress('00:1a:3f:aa:bb:cc'), '00:1A:3F:AA:BB:CC');
  assert.equal(normalizeMacAddress('invalid-mac'), null);
});

test('isValidCidrSubnet and expandCidrHosts handle valid /24 to /30 subnets', () => {
  assert.equal(isValidCidrSubnet('192.168.1.0/24'), true);
  assert.equal(isValidCidrSubnet('192.168.1.0/30'), true);
  assert.equal(isValidCidrSubnet('10.0.0.0/16'), false);
  assert.equal(isValidCidrSubnet('999.1.1.0/24'), false);

  const hosts30 = expandCidrHosts('192.168.1.0/30');
  assert.deepEqual(hosts30, ['192.168.1.1', '192.168.1.2']);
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
