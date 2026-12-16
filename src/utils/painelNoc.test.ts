import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { NetworkAsset } from '../types/models';
import {
  getPainelGridClass,
  getVisiblePageNumbers,
  isPainelPathname,
  isRoleRestrictedToPainel,
  parsePainelColumns,
  parsePainelDockPosition,
  parsePainelPageSize,
  resolvePostLoginPathname,
  sortPainelAssets,
} from './painelNoc';

function makeAsset(id: number, name: string, status: NetworkAsset['status']): NetworkAsset {
  return {
    id,
    name,
    asset_type: 'servidor',
    monitoring_mode: 'CLIENTE_PING',
    ip_address: `192.168.1.${id}`,
    location: 'Sala TI',
    alert_mode: 'tela',
    alert_email: '',
    check_interval_sec: 10,
    cpu_threshold: 85,
    temp_threshold: 75,
    ping_threshold_ms: 100,
    monitoring_enabled: true,
    status,
    last_ping_ms: status === 'offline' ? null : 2.5,
    cpu_usage: null,
    memory_usage: null,
    temperature_c: null,
    network_rx_mbps: null,
    network_tx_mbps: null,
    packet_loss_pct: status === 'offline' ? 100 : 0,
    downtime_started_at: null,
    simulated_fault: false,
    last_checked_at: null,
    created_at: '2026-01-01T00:00:00Z',
  };
}

describe('painelNoc — RBAC, roteamento, colunas e ordenação NOC', () => {
  it('identifica corretamente a rota /painel e restrições por perfil', () => {
    assert.equal(isPainelPathname('/painel'), true);
    assert.equal(isPainelPathname('/painel/'), true);
    assert.equal(isPainelPathname('/PAINEL'), true);
    assert.equal(isPainelPathname('/'), false);
    assert.equal(isPainelPathname('/ativos'), false);

    assert.equal(isRoleRestrictedToPainel('monitoramento'), true);
    assert.equal(isRoleRestrictedToPainel('admin'), false);
    assert.equal(isRoleRestrictedToPainel('operador'), false);

    assert.equal(resolvePostLoginPathname('monitoramento', '/'), '/painel');
    assert.equal(resolvePostLoginPathname('monitoramento', '/usuarios'), '/painel');
    assert.equal(resolvePostLoginPathname('admin', '/'), '/');
    assert.equal(resolvePostLoginPathname('admin', '/painel'), '/painel');
    assert.equal(resolvePostLoginPathname('operador', '/painel'), '/painel');
  });

  it('valida colunas (Auto, 1..6) e tamanho de página com fallback seguro', () => {
    assert.equal(parsePainelColumns(null), 3);
    assert.equal(parsePainelColumns('auto'), 'auto');
    assert.equal(parsePainelColumns('6'), 6);
    assert.equal(parsePainelColumns('99'), 3);
    assert.equal(parsePainelColumns('abc'), 3);

    assert.equal(parsePainelPageSize(null), 'all');
    assert.equal(parsePainelPageSize('all'), 'all');
    assert.equal(parsePainelPageSize('48'), 48);
    assert.equal(parsePainelPageSize('12'), 'all');

    assert.match(getPainelGridClass(3), /xl:grid-cols-3/);
    assert.match(getPainelGridClass(6), /xl:grid-cols-6/);
    assert.match(getPainelGridClass('auto'), /2xl:grid-cols-4/);
  });

  it('ordena ativos priorizando Offline > Em Atenção > Online quando ativado', () => {
    const list = [
      makeAsset(1, 'ZTE-Online', 'online'),
      makeAsset(2, 'Switch-Alerta', 'alerta'),
      makeAsset(3, 'Core-Offline', 'offline'),
      makeAsset(4, 'A-Online', 'online'),
    ];
    const sorted = sortPainelAssets(list, true);
    assert.deepEqual(
      sorted.map((a) => `${a.name}:${a.status}`),
      ['Core-Offline:offline', 'Switch-Alerta:alerta', 'A-Online:online', 'ZTE-Online:online'],
    );
    assert.deepEqual(
      sortPainelAssets(list, false).map((a) => a.id),
      [1, 2, 3, 4],
    );
  });

  it('gera paginação numerada com reticências para muitas páginas', () => {
    assert.deepEqual(getVisiblePageNumbers(1, 3), [1, 2, 3]);
    assert.deepEqual(getVisiblePageNumbers(5, 10), [1, 'ellipsis', 4, 5, 6, 'ellipsis', 10]);
  });

  it('valida posição de encaixe da barra de indicadores (left, top, right, bottom)', () => {
    assert.equal(parsePainelDockPosition(null), 'left');
    assert.equal(parsePainelDockPosition('left'), 'left');
    assert.equal(parsePainelDockPosition('top'), 'top');
    assert.equal(parsePainelDockPosition('right'), 'right');
    assert.equal(parsePainelDockPosition('bottom'), 'bottom');
    assert.equal(parsePainelDockPosition('center'), 'left');
  });
});
