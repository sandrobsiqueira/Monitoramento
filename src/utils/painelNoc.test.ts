import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { NetworkAsset } from '../types/models';
import {
  appendCacheBuster,
  createChainedPollScheduler,
  getPainelGridClass,
  getVisiblePageNumbers,
  isPainelPathname,
  isRoleRestrictedToPainel,
  parsePainelColumns,
  parsePainelDockPosition,
  parsePainelPageSize,
  resolvePostLoginPathname,
  sortPainelAssets,
  summarizeAssetsByGroup,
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

  it('adiciona query string anti-cache ?_t= preservando parâmetros existentes', () => {
    assert.equal(
      appendCacheBuster('/api/monitoring/snapshot', 1700000000000),
      '/api/monitoring/snapshot?_t=1700000000000',
    );
    assert.equal(
      appendCacheBuster('/api/logs/falhas?page=2&pageSize=15', 1700000000001),
      '/api/logs/falhas?page=2&pageSize=15&_t=1700000000001',
    );
  });

  it('mantém ciclo resiliente com setTimeout encadeado sem duplicar timers após erro, pause/resume e triggerNow', async () => {
    let activeTimers = new Map<number, () => void>();
    let nextTimerId = 1;
    let runs = 0;
    let errors = 0;

    const scheduler = createChainedPollScheduler(
      async () => {
        runs += 1;
        if (runs === 1) {
          throw new Error('Falha transitória de rede');
        }
      },
      {
        intervalMs: 5000,
        onError: () => {
          errors += 1;
        },
        setTimer: (fn) => {
          const id = nextTimerId++;
          activeTimers.set(id, fn);
          return id as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: (id) => {
          activeTimers.delete(id as unknown as number);
        },
      },
    );

    scheduler.start();
    await new Promise((r) => setImmediate(r));
    assert.equal(runs, 1);
    assert.equal(errors, 1);
    // Mesmo após erro transitório, exatamente 1 próximo ciclo deve ficar agendado
    assert.equal(activeTimers.size, 1);

    // Disparar "Verificar Rede Agora" deve cancelar o timer anterior e agendar apenas 1 novo timer
    await scheduler.triggerNow();
    assert.equal(runs, 2);
    assert.equal(activeTimers.size, 1);

    // Pausar deve cancelar qualquer timer pendente
    scheduler.pause();
    assert.equal(scheduler.isPaused(), true);
    assert.equal(activeTimers.size, 0);

    // Retomar deve buscar imediatamente e agendar 1 próximo ciclo
    scheduler.resume();
    await new Promise((r) => setImmediate(r));
    assert.equal(scheduler.isPaused(), false);
    assert.equal(runs, 3);
    assert.equal(activeTimers.size, 1);

    scheduler.stop();
    assert.equal(activeTimers.size, 0);
  });

  it('contabiliza todos os ativos dinamicamente por Grupo de Ativos e posiciona Sem grupo ao final', () => {
    const assets: Array<Pick<NetworkAsset, 'grupo_id' | 'grupo'>> = [
      { grupo_id: 1, grupo: { id: 1, nome: 'Servidores', cor: '#0284c7', icone: 'server' } },
      { grupo_id: 1, grupo: { id: 1, nome: 'Servidores', cor: '#0284c7', icone: 'server' } },
      { grupo_id: 2, grupo: { id: 2, nome: 'Switches', cor: '#10b981', icone: 'switch' } },
      { grupo_id: 2, grupo: { id: 2, nome: 'Switches', cor: '#10b981', icone: 'switch' } },
      { grupo_id: 2, grupo: { id: 2, nome: 'Switches', cor: '#10b981', icone: 'switch' } },
      { grupo_id: 3, grupo: { id: 3, nome: 'Câmeras', cor: '#f59e0b', icone: 'camera-ip' } },
      { grupo_id: null, grupo: null },
    ];

    const result = summarizeAssetsByGroup(assets, [
      { id: 1, nome: 'Servidores', cor: '#0284c7', icone: 'server' },
      { id: 2, nome: 'Switches', cor: '#10b981', icone: 'switch' },
      { id: 3, nome: 'Câmeras', cor: '#f59e0b', icone: 'camera-ip' },
      { id: 4, nome: 'Grupo Vazio', cor: '#64748b', icone: 'network' },
    ]);

    assert.deepEqual(
      result.map((g) => `${g.count} ${g.nome}`),
      ['3 Switches', '2 Servidores', '1 Câmeras', '1 Sem grupo'],
    );
    assert.equal(result.reduce((acc, g) => acc + g.count, 0), assets.length);
  });
});
