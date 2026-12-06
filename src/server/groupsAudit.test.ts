import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGroupColor,
  validateAssetGroupInput,
} from './assetGroupService';

test('validateAssetGroupInput enforces valid group name, description length, and hex color', () => {
  assert.equal(
    validateAssetGroupInput({
      nome: 'Access Points',
      descricao: 'Pontos de acesso Wi-Fi corporativos',
      cor: '#2563eb',
    }),
    null,
  );

  const shortName = validateAssetGroupInput({ nome: 'A' });
  assert.ok(shortName && shortName.includes('nome'));

  const badColor = validateAssetGroupInput({ nome: 'Switches', cor: 'azul' });
  assert.ok(badColor && badColor.includes('Cor'));
});

test('normalizeGroupColor accepts valid hex and falls back to default blue', () => {
  assert.equal(normalizeGroupColor('#0D9488'), '#0d9488');
  assert.equal(normalizeGroupColor('invalid'), '#0284c7');
  assert.equal(normalizeGroupColor(undefined), '#0284c7');
});
