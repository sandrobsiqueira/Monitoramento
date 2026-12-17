import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { NetPulseBackupFile } from '../types/models';
import {
  buildBackupFilename,
  canonicalJsonStringify,
  computeBackupChecksum,
  normalizeBackupSections,
  normalizeBackupUserRole,
  validateSystemBackup,
} from './backupService';

describe('backupService — integridade SHA-256, validação e segurança', () => {
  it('gera nome de arquivo portátil no formato netpulse_backup_YYYYMMDD_HHMMSS.json', () => {
    const dt = new Date(2026, 11, 16, 20, 35, 9);
    assert.equal(buildBackupFilename('netpulse_backup', dt), 'netpulse_backup_20261216_203509.json');
  });

  it('produz checksum SHA-256 determinístico independente da ordem das chaves', () => {
    const a = { grupos: [{ nome: 'Switches', cor: '#0284c7', icone: 'switch', descricao: '' }] };
    const b = { grupos: [{ descricao: '', icone: 'switch', cor: '#0284c7', nome: 'Switches' }] };
    assert.equal(canonicalJsonStringify(a), canonicalJsonStringify(b));
    assert.equal(computeBackupChecksum(a), computeBackupChecksum(b));
  });

  it('normaliza seções com todos marcados exceto logs_falhas por padrão', () => {
    const def = normalizeBackupSections();
    assert.deepEqual(def, {
      usuarios: true,
      grupos: true,
      ativos: true,
      favoritos: true,
      smtp: true,
      logs_falhas: false,
    });
  });

  it('normaliza perfis incluindo alias operacao -> operador', () => {
    assert.equal(normalizeBackupUserRole('admin'), 'admin');
    assert.equal(normalizeBackupUserRole('operacao'), 'operador');
    assert.equal(normalizeBackupUserRole('operador'), 'operador');
    assert.equal(normalizeBackupUserRole('monitoramento'), 'monitoramento');
  });

  it('valida arquivo de backup íntegro e rejeita arquivo adulterado (checksum divergente)', () => {
    const dados: NetPulseBackupFile['dados'] = {
      usuarios: [
        {
          username: 'admin',
          nome: 'Administrador',
          email: 'admin@empresa.local',
          departamento: 'TI',
          perfil: 'admin',
          ativo: true,
          password_hash: 'salt:hash',
        },
      ],
      grupos: [{ nome: 'Switches', descricao: 'Core', cor: '#0284c7', icone: 'switch' }],
      ativos: [],
      faixas_favoritas: [],
      configuracoes_smtp: null,
    };

    const validBackup: NetPulseBackupFile = {
      metadata: {
        app_name: 'NetPulse Local',
        app_version: '1.1.9.4',
        schema_version: '2005',
        format_version: 1,
        generated_at: '2026-12-16T23:00:00.000Z',
        generated_by: 'admin',
        checksum_sha256: computeBackupChecksum(dados),
        included_sections: normalizeBackupSections(),
      },
      dados,
    };

    const ok = validateSystemBackup(validBackup);
    assert.equal(ok.valido, true);
    assert.equal(ok.checksum_valido, true);
    assert.equal(ok.resumo?.usuarios, 1);
    assert.equal(ok.resumo?.grupos, 1);
    assert.equal(ok.resumo?.admins_ativos, 1);

    const tampered: NetPulseBackupFile = {
      ...validBackup,
      dados: {
        ...dados,
        grupos: [{ nome: 'Switches ADULTERADO', descricao: 'Core', cor: '#0284c7', icone: 'switch' }],
      },
    };
    const bad = validateSystemBackup(tampered);
    assert.equal(bad.valido, false);
    assert.equal(bad.checksum_valido, false);
    assert.match(bad.erro ?? '', /SHA-256/i);
  });
});
