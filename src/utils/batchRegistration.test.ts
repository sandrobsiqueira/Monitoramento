import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DiscoveredDevice } from '../types/models';
import {
  buildDefaultBatchAssetName,
  computePageSelectionState,
  getDiscoveryDeviceKey,
} from './batchRegistration';

function makeDevice(
  ip: string,
  mac: string,
  syncStatus: DiscoveredDevice['sync_status'] = 'pendente',
  fabricante = 'Aruba Networks',
): DiscoveredDevice {
  return {
    ip_address: ip,
    mac_address: mac,
    fabricante,
    modelo: null,
    firmware: null,
    hostname: null,
    suggested_name: 'Aruba-10',
    suggested_asset_type: 'switch',
    sync_status: syncStatus,
    previous_ip: null,
    inventory_asset_id: null,
    inventory_asset: null,
    is_local_host: false,
    discovered_at: '2026-12-16T09:00:00Z',
  };
}

describe('batchRegistration — seleção e nome automático em lote', () => {
  it('gera chave normalizada por MAC (maiúsculo) com fallback para IP', () => {
    assert.equal(
      getDiscoveryDeviceKey({ mac_address: 'aa:bb:cc:dd:ee:ff', ip_address: '192.168.1.10' }),
      'AA:BB:CC:DD:EE:FF',
    );
    assert.equal(
      getDiscoveryDeviceKey({ mac_address: '', ip_address: '192.168.1.50' }),
      'IP:192.168.1.50',
    );
  });

  it('aplica regra de nome automático priorizando hostname > Fabricante-UltimoOcteto > Ativo-IP', () => {
    assert.equal(
      buildDefaultBatchAssetName({
        hostname: 'SW-CORE-01',
        fabricante: 'Aruba Networks',
        ip_address: '10.0.0.124',
      }),
      'SW-CORE-01',
    );
    assert.equal(
      buildDefaultBatchAssetName({
        hostname: null,
        fabricante: 'Aruba Networks',
        ip_address: '10.0.0.124',
      }),
      'Aruba-124',
    );
    assert.equal(
      buildDefaultBatchAssetName({
        hostname: '',
        fabricante: 'Desconhecido (OUI não mapeado)',
        ip_address: '192.168.1.50',
      }),
      'Ativo-192.168.1.50',
    );
  });

  it('calcula estado de seleção apenas sobre dispositivos pendentes na página atual', () => {
    const d1 = makeDevice('192.168.1.10', 'AA:00:00:00:00:01', 'pendente');
    const d2 = makeDevice('192.168.1.11', 'AA:00:00:00:00:02', 'pendente');
    const d3 = makeDevice('192.168.1.12', 'AA:00:00:00:00:03', 'cadastrado');

    const none = computePageSelectionState([d1, d2, d3], new Set());
    assert.equal(none.pendingOnPage.length, 2);
    assert.equal(none.allPendingSelected, false);
    assert.equal(none.somePendingSelected, false);

    const partial = computePageSelectionState([d1, d2, d3], new Set(['AA:00:00:00:00:01']));
    assert.equal(partial.selectedPendingCount, 1);
    assert.equal(partial.allPendingSelected, false);
    assert.equal(partial.somePendingSelected, true);

    const all = computePageSelectionState(
      [d1, d2, d3],
      new Set(['AA:00:00:00:00:01', 'AA:00:00:00:00:02']),
    );
    assert.equal(all.selectedPendingCount, 2);
    assert.equal(all.allPendingSelected, true);
    assert.equal(all.somePendingSelected, true);
  });
});
