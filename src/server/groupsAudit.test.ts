import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGroupColor,
  normalizeGroupIcon,
  VALID_GROUP_ICONS,
  validateAssetGroupInput,
} from './assetGroupService';

test('validateAssetGroupInput enforces valid group name, description length, hex color, and icon slug', () => {
  assert.equal(
    validateAssetGroupInput({
      nome: 'Access Points',
      descricao: 'Pontos de acesso Wi-Fi corporativos',
      cor: '#2563eb',
      icone: 'access-point',
    }),
    null,
  );

  const shortName = validateAssetGroupInput({ nome: 'A' });
  assert.ok(shortName && shortName.includes('nome'));

  const badColor = validateAssetGroupInput({ nome: 'Switches', cor: 'azul' });
  assert.ok(badColor && badColor.includes('Cor'));

  const badIcon = validateAssetGroupInput({ nome: 'Switches', icone: 'bad icon!' });
  assert.ok(badIcon && badIcon.includes('ícone'));
});

test('normalizeGroupColor accepts valid hex and falls back to default blue', () => {
  assert.equal(normalizeGroupColor('#0D9488'), '#0d9488');
  assert.equal(normalizeGroupColor('invalid'), '#0284c7');
  assert.equal(normalizeGroupColor(undefined), '#0284c7');
});

test('normalizeGroupIcon normalizes valid network icon IDs and falls back to network', () => {
  assert.equal(VALID_GROUP_ICONS.length, 12);
  assert.equal(normalizeGroupIcon('Camera-IP'), 'camera-ip');
  assert.equal(normalizeGroupIcon('sdwan'), 'sdwan');
  assert.equal(normalizeGroupIcon('telefone-ip'), 'telefone-ip');
  assert.equal(normalizeGroupIcon(''), 'network');
  assert.equal(normalizeGroupIcon(null), 'network');
  assert.equal(normalizeGroupIcon('bad icon!'), 'network');
});
