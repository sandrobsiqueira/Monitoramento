import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTelemetryCardVisible,
  parseHiddenTelemetryIds,
  showAllTelemetryIds,
  toggleHiddenTelemetryId,
} from './telemetryVisibility';

describe('telemetryVisibility — seleção visual de cards em Ativos - Telemetria', () => {
  it('retorna lista vazia para armazenamento nulo, vazio ou corrompido', () => {
    assert.deepEqual(parseHiddenTelemetryIds(null), []);
    assert.deepEqual(parseHiddenTelemetryIds(''), []);
    assert.deepEqual(parseHiddenTelemetryIds('{invalido'), []);
    assert.deepEqual(parseHiddenTelemetryIds('{"a":1}'), []);
  });

  it('filtra apenas IDs inteiros positivos e remove duplicados', () => {
    assert.deepEqual(parseHiddenTelemetryIds('[1, 2, 2, -5, 0, "abc", 3.5, 10]'), [1, 2, 10]);
  });

  it('alterna visibilidade de um ativo sem alterar os demais', () => {
    const initial: number[] = [];
    const afterHide = toggleHiddenTelemetryId(initial, 7);
    assert.deepEqual(afterHide, [7]);
    assert.equal(isTelemetryCardVisible(new Set(afterHide), 7), false);
    assert.equal(isTelemetryCardVisible(new Set(afterHide), 8), true);

    const afterHideSecond = toggleHiddenTelemetryId(afterHide, 12);
    assert.deepEqual(afterHideSecond, [7, 12]);

    const afterRestoreFirst = toggleHiddenTelemetryId(afterHideSecond, 7);
    assert.deepEqual(afterRestoreFirst, [12]);
    assert.equal(isTelemetryCardVisible(new Set(afterRestoreFirst), 7), true);
    assert.equal(isTelemetryCardVisible(new Set(afterRestoreFirst), 12), false);
  });

  it('restaura todos os ativos ocultos (globalmente ou dentro do filtro atual)', () => {
    assert.deepEqual(showAllTelemetryIds([1, 2, 3]), []);
    assert.deepEqual(showAllTelemetryIds([1, 2, 3], [2, 3]), [1]);
  });
});
