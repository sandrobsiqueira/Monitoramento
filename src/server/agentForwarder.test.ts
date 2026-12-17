import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type os from 'os';
import {
  listLocalNetworkInterfaces,
  resolveSelectedLanIdentity,
} from './agentForwarder';

function makeNic(
  address: string,
  mac: string,
  internal = false,
  netmask = '255.255.255.0',
): os.NetworkInterfaceInfo {
  return {
    address,
    netmask,
    family: 'IPv4',
    mac,
    internal,
    cidr: `${address}/24`,
  };
}

describe('agentForwarder — detecção e seleção de placas de rede locais', () => {
  const fakeNics: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
    Loopback: [makeNic('127.0.0.1', '00:00:00:00:00:00', true)],
    'vEthernet (WSL)': [makeNic('172.25.16.1', '00:15:5d:aa:bb:01')],
    'Wi-Fi': [makeNic('192.168.1.50', 'aa:bb:cc:11:22:33')],
    Ethernet: [makeNic('10.81.18.20', '11:22:33:44:55:66')],
    APIPA: [makeNic('169.254.10.5', 'aa:bb:cc:dd:ee:00')],
  };

  it('lista placas físicas primeiro, depois virtuais, ignorando loopback e APIPA', () => {
    const list = listLocalNetworkInterfaces(fakeNics);
    assert.equal(list.length, 3);
    assert.equal(list[0].name, 'Ethernet');
    assert.equal(list[0].is_virtual, false);
    assert.equal(list[1].name, 'Wi-Fi');
    assert.equal(list[1].is_virtual, false);
    assert.equal(list[2].name, 'vEthernet (WSL)');
    assert.equal(list[2].is_virtual, true);
  });

  it('respeita exatamente a placa e o IP selecionados pelo usuário', () => {
    const list = listLocalNetworkInterfaces(fakeNics);
    const chosen = resolveSelectedLanIdentity(
      { network_interface: 'Wi-Fi', source_ip: '192.168.1.50' },
      list,
    );
    assert.deepEqual(chosen, {
      interface_name: 'Wi-Fi',
      ip: '192.168.1.50',
      mac: 'AA:BB:CC:11:22:33',
    });
  });

  it('acompanha o novo IP via DHCP se a placa selecionada mudar de endereço', () => {
    const list = listLocalNetworkInterfaces(fakeNics);
    const chosen = resolveSelectedLanIdentity(
      { network_interface: 'Ethernet', source_ip: '10.81.18.99' },
      list,
    );
    assert.deepEqual(chosen, {
      interface_name: 'Ethernet',
      ip: '10.81.18.20',
      mac: '11:22:33:44:55:66',
    });
  });

  it('seleciona automaticamente a primeira placa física quando nenhuma for definida', () => {
    const list = listLocalNetworkInterfaces(fakeNics);
    const auto = resolveSelectedLanIdentity({ network_interface: null, source_ip: null }, list);
    assert.equal(auto.interface_name, 'Ethernet');
    assert.equal(auto.ip, '10.81.18.20');
  });
});
