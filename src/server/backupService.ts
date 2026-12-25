import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AlertMode,
  AssetType,
  BackupAssetEntry,
  BackupDataPayload,
  BackupFailureLogEntry,
  BackupFavoriteEntry,
  BackupGroupEntry,
  BackupRestoreMode,
  BackupRestoreResponse,
  BackupRestoreSectionStats,
  BackupSectionsSelection,
  BackupSmtpEntry,
  BackupUserEntry,
  BackupValidationResponse,
  FailureEventType,
  MonitoringMode,
  NetPulseBackupFile,
  ScanFavoriteType,
  SmtpSecurityMode,
  SnmpVersion,
  UserRole,
} from '../types/models';
import {
  isValidIpv4,
  monitoringModeToAssetType,
  normalizeMacAddress,
  resolveMonitoringMode,
} from '../utils/validation';
import { recordAuditLog, type AuditContext } from './auditService';
import {
  DATA_DIR,
  db,
  type RawAssetRow,
  type RawInventoryRow,
  type RawUserRow,
} from './db';
import { normalizeSmtpSecurity } from './emailService';
import pkg from '../../package.json';

const BACKUP_FORMAT_VERSION = 1;

export const DEFAULT_BACKUP_SECTIONS: BackupSectionsSelection = {
  usuarios: true,
  grupos: true,
  ativos: true,
  favoritos: true,
  smtp: true,
  logs_falhas: false,
};

function formatBackupTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function buildBackupFilename(prefix = 'netpulse_backup', date = new Date()): string {
  return `${prefix}_${formatBackupTimestamp(date)}.json`;
}

/**
 * Serialização JSON canônica com chaves ordenadas recursivamente
 * para garantir validação SHA-256 estável mesmo após reserialização.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return `{${entries.join(',')}}`;
}

export function computeBackupChecksum(dados: BackupDataPayload): string {
  const canonical = canonicalJsonStringify(dados);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function normalizeBackupUserRole(raw: unknown): UserRole {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'admin' || val === 'administrador') return 'admin';
  if (val === 'operador' || val === 'operacao' || val === 'operação') return 'operador';
  return 'monitoramento';
}

function getLatestSchemaVersion(): string {
  try {
    const rows = db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: string }>;
    const numeric = rows
      .map((r) => r.version)
      .filter((v) => /^\d+$/.test(v))
      .sort((a, b) => Number(b) - Number(a));
    return numeric[0] ?? '2005';
  } catch {
    return '2005';
  }
}

export function normalizeBackupSections(
  input?: Partial<BackupSectionsSelection> | null,
): BackupSectionsSelection {
  return {
    usuarios: input?.usuarios !== undefined ? Boolean(input.usuarios) : true,
    grupos: input?.grupos !== undefined ? Boolean(input.grupos) : true,
    ativos: input?.ativos !== undefined ? Boolean(input.ativos) : true,
    favoritos: input?.favoritos !== undefined ? Boolean(input.favoritos) : true,
    smtp: input?.smtp !== undefined ? Boolean(input.smtp) : true,
    logs_falhas: input?.logs_falhas !== undefined ? Boolean(input.logs_falhas) : false,
  };
}

function buildBackupPayloadFromDb(
  sections: BackupSectionsSelection,
  generatedBy: string,
): NetPulseBackupFile {
  const dados: BackupDataPayload = {};

  // Mapeamento de grupos por ID para referência portátil por nome
  const groupRows = db
    .prepare('SELECT id, nome, descricao, cor, icone FROM grupos_ativos ORDER BY id ASC')
    .all() as Array<{
    id: number;
    nome: string;
    descricao: string;
    cor: string;
    icone: string;
  }>;
  const groupNameById = new Map<number, string>();
  for (const g of groupRows) {
    groupNameById.set(g.id, g.nome);
  }

  if (sections.usuarios) {
    const userRows = db
      .prepare('SELECT * FROM users ORDER BY id ASC')
      .all() as RawUserRow[];
    dados.usuarios = userRows.map((u) => ({
      username: u.login_id,
      nome: u.full_name,
      email: u.email,
      departamento: u.department,
      perfil: u.role,
      ativo: Boolean(u.active),
      password_hash: u.password_hash,
      created_at: u.created_at,
    }));
  }

  if (sections.grupos) {
    dados.grupos = groupRows.map((g) => ({
      nome: g.nome,
      descricao: g.descricao ?? '',
      cor: g.cor ?? '#0284c7',
      icone: g.icone ?? 'network',
    }));
  }

  if (sections.ativos) {
    const netRows = db
      .prepare('SELECT * FROM network_assets ORDER BY id ASC')
      .all() as RawAssetRow[];
    const invRows = db
      .prepare('SELECT * FROM inventory_assets ORDER BY id ASC')
      .all() as RawInventoryRow[];

    const invByNetworkId = new Map<number, RawInventoryRow>();
    const consumedInvIds = new Set<number>();
    for (const inv of invRows) {
      if (inv.network_asset_id) {
        invByNetworkId.set(inv.network_asset_id, inv);
      }
    }

    const exportedAssets: BackupAssetEntry[] = [];

    // 1. Todos os ativos presentes em network_assets (mesclados com inventário vinculado)
    for (const net of netRows) {
      const inv = invByNetworkId.get(net.id);
      if (inv) consumedInvIds.add(inv.id);
      const grupoId = net.grupo_id ?? inv?.grupo_id ?? null;
      const monitoringMode = resolveMonitoringMode({
        monitoring_mode: net.monitoring_mode ?? inv?.monitoring_mode,
        snmp_enabled: net.snmp_enabled ?? inv?.snmp_enabled,
        asset_type: net.asset_type ?? inv?.asset_type,
      });
      exportedAssets.push({
        nome: net.name || inv?.nome || `Ativo-${net.ip_address}`,
        ip_address: net.ip_address,
        mac_address: normalizeMacAddress(net.mac_address ?? inv?.mac_address ?? '') ?? null,
        fabricante: inv?.fabricante ?? 'Desconhecido',
        modelo: inv?.modelo ?? '',
        localizacao: net.location || inv?.localizacao || '',
        firmware: inv?.firmware ?? null,
        grupo_nome: grupoId ? (groupNameById.get(grupoId) ?? null) : null,
        asset_type: net.asset_type,
        tipo_monitoramento: monitoringMode,
        snmp_config: {
          enabled: Boolean(net.snmp_enabled) || monitoringMode === 'SNMP_PING',
          version: (net.snmp_version === '1' ? '1' : '2c') as SnmpVersion,
          port: Number(net.snmp_port ?? 161) || 161,
          community: String(net.snmp_community ?? 'public'),
        },
        alert_mode: net.alert_mode,
        alert_email: net.alert_email ?? '',
        check_interval_sec: Number(net.check_interval_sec ?? 5) || 5,
        cpu_threshold: Number(net.cpu_threshold ?? 85) || 85,
        temp_threshold: Number(net.temp_threshold ?? 75) || 75,
        ping_threshold_ms: Number(net.ping_threshold_ms ?? 120) || 120,
        monitoramento_ativo: Boolean(net.monitoring_enabled),
        em_inventario: Boolean(inv),
      });
    }

    // 2. Ativos presentes apenas no inventário (sem vínculo em network_assets)
    for (const inv of invRows) {
      if (consumedInvIds.has(inv.id)) continue;
      const monitoringMode = resolveMonitoringMode({
        monitoring_mode: inv.monitoring_mode,
        snmp_enabled: inv.snmp_enabled,
        asset_type: inv.asset_type,
      });
      exportedAssets.push({
        nome: inv.nome,
        ip_address: inv.ip_address,
        mac_address: normalizeMacAddress(inv.mac_address) ?? inv.mac_address,
        fabricante: inv.fabricante ?? 'Desconhecido',
        modelo: inv.modelo ?? '',
        localizacao: inv.localizacao ?? '',
        firmware: inv.firmware ?? null,
        grupo_nome: inv.grupo_id ? (groupNameById.get(inv.grupo_id) ?? null) : null,
        asset_type: inv.asset_type,
        tipo_monitoramento: monitoringMode,
        snmp_config: {
          enabled: Boolean(inv.snmp_enabled) || monitoringMode === 'SNMP_PING',
          version: (inv.snmp_version === '1' ? '1' : '2c') as SnmpVersion,
          port: Number(inv.snmp_port ?? 161) || 161,
          community: String(inv.snmp_community ?? 'public'),
        },
        alert_mode: 'tela',
        alert_email: '',
        check_interval_sec: 5,
        cpu_threshold: 85,
        temp_threshold: 75,
        ping_threshold_ms: 120,
        monitoramento_ativo: Boolean(inv.status_monitoramento),
        em_inventario: true,
      });
    }

    dados.ativos = exportedAssets;
  }

  if (sections.favoritos) {
    const favRows = db
      .prepare(
        'SELECT nome, tipo, cidr, ip_inicial, ip_final, descricao FROM faixas_varredura_favoritas ORDER BY id ASC',
      )
      .all() as Array<{
      nome: string;
      tipo: ScanFavoriteType;
      cidr: string | null;
      ip_inicial: string | null;
      ip_final: string | null;
      descricao: string;
    }>;
    dados.faixas_favoritas = favRows.map((f) => ({
      nome: f.nome,
      tipo: f.tipo,
      cidr: f.cidr,
      ip_inicial: f.ip_inicial,
      ip_final: f.ip_final,
      descricao: f.descricao ?? '',
    }));
  }

  if (sections.smtp) {
    const smtpRow = db
      .prepare('SELECT * FROM smtp_settings WHERE id = 1')
      .get() as
      | {
          enabled: number;
          host: string;
          port: number;
          secure: number;
          seguranca?: string;
          user: string;
          pass: string;
          senha_criptografada?: string;
          remetente_nome?: string;
          from_email: string;
          reject_unauthorized: number;
        }
      | undefined;

    if (smtpRow) {
      const seguranca: SmtpSecurityMode = normalizeSmtpSecurity(
        smtpRow.seguranca,
        Boolean(smtpRow.secure),
      );
      dados.configuracoes_smtp = {
        ativo: Boolean(smtpRow.enabled),
        host: smtpRow.host ?? '',
        porta: Number(smtpRow.port ?? 587) || 587,
        seguranca,
        usuario: smtpRow.user ?? '',
        senha_criptografada: smtpRow.senha_criptografada || '',
        remetente_nome: smtpRow.remetente_nome || 'Monitoramento de Rede',
        remetente_email: smtpRow.from_email ?? '',
        reject_unauthorized: smtpRow.reject_unauthorized !== 0,
      };
    } else {
      dados.configuracoes_smtp = null;
    }
  }

  if (sections.logs_falhas) {
    const logRows = db
      .prepare(
        `SELECT f.ativo_nome, f.ativo_ip, f.tipo_monitoramento, f.tipo_evento,
                f.mensagem_erro, f.inicio_falha, f.fim_falha, f.duracao_segundos,
                na.name AS net_nome, na.ip_address AS net_ip
         FROM logs_falhas_ativos f
         LEFT JOIN network_assets na ON na.id = f.ativo_id
         ORDER BY f.id ASC`,
      )
      .all() as Array<{
      ativo_nome: string;
      ativo_ip: string;
      net_nome: string | null;
      net_ip: string | null;
      tipo_monitoramento: MonitoringMode;
      tipo_evento: FailureEventType;
      mensagem_erro: string;
      inicio_falha: string;
      fim_falha: string | null;
      duracao_segundos: number | null;
    }>;

    dados.logs_falhas = logRows.map((l) => ({
      ativo_nome: l.ativo_nome || l.net_nome || '',
      ativo_ip: l.ativo_ip || l.net_ip || '',
      tipo_monitoramento: l.tipo_monitoramento,
      tipo_evento: l.tipo_evento,
      mensagem_erro: l.mensagem_erro ?? '',
      inicio_falha: l.inicio_falha,
      fim_falha: l.fim_falha,
      duracao_segundos: l.duracao_segundos,
    }));
  }

  const checksum = computeBackupChecksum(dados);
  return {
    metadata: {
      app_name: 'NetPulse Local',
      app_version: pkg.version || '1.1.9.7',
      schema_version: getLatestSchemaVersion(),
      format_version: BACKUP_FORMAT_VERSION,
      generated_at: new Date().toISOString(),
      generated_by: generatedBy,
      checksum_sha256: checksum,
      included_sections: sections,
    },
    dados,
  };
}

export function exportSystemBackup(
  sectionsInput?: Partial<BackupSectionsSelection> | null,
  auditContext?: AuditContext,
): { filename: string; backup: NetPulseBackupFile } {
  const sections = normalizeBackupSections(sectionsInput);
  const generatedBy = auditContext?.usuario_nome || 'admin';
  const backup = buildBackupPayloadFromDb(sections, generatedBy);
  const filename = buildBackupFilename('netpulse_backup');

  recordAuditLog({
    context: auditContext,
    entidade: 'BackupSistema',
    entidade_id: 1,
    acao: 'CREATE',
    dados_anteriores: null,
    dados_novos: {
      operacao: 'EXPORTAR_BACKUP',
      filename,
      checksum_sha256: backup.metadata.checksum_sha256,
      secoes: sections,
      totais: {
        usuarios: backup.dados.usuarios?.length ?? 0,
        grupos: backup.dados.grupos?.length ?? 0,
        ativos: backup.dados.ativos?.length ?? 0,
        faixas_favoritas: backup.dados.faixas_favoritas?.length ?? 0,
        possui_smtp: Boolean(backup.dados.configuracoes_smtp),
        logs_falhas: backup.dados.logs_falhas?.length ?? 0,
      },
    },
  });

  return { filename, backup };
}

export function validateSystemBackup(rawInput: unknown): BackupValidationResponse {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return {
      valido: false,
      checksum_valido: false,
      compativel: false,
      erro: 'Arquivo de backup inválido: esperado um objeto JSON estruturado.',
    };
  }

  const candidate = rawInput as Partial<NetPulseBackupFile>;
  if (!candidate.metadata || typeof candidate.metadata !== 'object') {
    return {
      valido: false,
      checksum_valido: false,
      compativel: false,
      erro: 'Arquivo de backup sem bloco "metadata".',
    };
  }
  if (!candidate.dados || typeof candidate.dados !== 'object' || Array.isArray(candidate.dados)) {
    return {
      valido: false,
      checksum_valido: false,
      compativel: false,
      erro: 'Arquivo de backup sem bloco "dados".',
    };
  }

  const meta = candidate.metadata;
  const formatVersion = Number(meta.format_version ?? 0);
  const compativel =
    meta.app_name === 'NetPulse Local' &&
    Number.isInteger(formatVersion) &&
    formatVersion >= 1 &&
    formatVersion <= BACKUP_FORMAT_VERSION;

  if (!compativel) {
    return {
      valido: false,
      checksum_valido: false,
      compativel: false,
      metadata: meta,
      erro: `Versão ou formato de backup incompatível (app: ${String(meta.app_name ?? 'desconhecido')}, formato: ${String(meta.format_version ?? '?')}).`,
    };
  }

  const expectedChecksum = String(meta.checksum_sha256 ?? '').trim().toLowerCase();
  const computedChecksum = computeBackupChecksum(candidate.dados);
  const checksumValido = Boolean(expectedChecksum) && expectedChecksum === computedChecksum;

  if (!checksumValido) {
    return {
      valido: false,
      checksum_valido: false,
      compativel: true,
      metadata: meta,
      erro: 'Falha na verificação de integridade (checksum SHA-256 divergente). O arquivo pode ter sido corrompido ou alterado manualmente.',
    };
  }

  const usuarios = Array.isArray(candidate.dados.usuarios) ? candidate.dados.usuarios : [];
  const grupos = Array.isArray(candidate.dados.grupos) ? candidate.dados.grupos : [];
  const ativos = Array.isArray(candidate.dados.ativos) ? candidate.dados.ativos : [];
  const favoritos = Array.isArray(candidate.dados.faixas_favoritas)
    ? candidate.dados.faixas_favoritas
    : [];
  const logsFalhas = Array.isArray(candidate.dados.logs_falhas)
    ? candidate.dados.logs_falhas
    : [];
  const adminsAtivos = usuarios.filter(
    (u) => normalizeBackupUserRole(u.perfil) === 'admin' && u.ativo !== false,
  ).length;

  return {
    valido: true,
    checksum_valido: true,
    compativel: true,
    metadata: meta,
    resumo: {
      usuarios: usuarios.length,
      grupos: grupos.length,
      ativos: ativos.length,
      faixas_favoritas: favoritos.length,
      possui_smtp: Boolean(candidate.dados.configuracoes_smtp),
      logs_falhas: logsFalhas.length,
      admins_ativos: adminsAtivos,
    },
  };
}

function savePreRestoreSnapshot(generatedBy: string): string {
  const backupsDir = path.join(DATA_DIR, 'backups');
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true });
  }
  const fullSections: BackupSectionsSelection = {
    usuarios: true,
    grupos: true,
    ativos: true,
    favoritos: true,
    smtp: true,
    logs_falhas: true,
  };
  const snapshot = buildBackupPayloadFromDb(fullSections, `${generatedBy} (pre_restore)`);
  const filename = buildBackupFilename('pre_restore');
  const fullPath = path.join(backupsDir, filename);
  fs.writeFileSync(fullPath, JSON.stringify(snapshot, null, 2), 'utf8');
  return path.join('backups', filename).replace(/\\/g, '/');
}

function emptyStats(): BackupRestoreSectionStats {
  return { inseridos: 0, atualizados: 0, ignorados: 0 };
}

export function restoreSystemBackup(
  rawBackup: unknown,
  mode: BackupRestoreMode,
  auditContext?: AuditContext,
): { result?: BackupRestoreResponse; error?: string; status?: number } {
  const validation = validateSystemBackup(rawBackup);
  if (!validation.valido || !validation.metadata) {
    return {
      error: validation.erro || 'Arquivo de backup inválido.',
      status: 400,
    };
  }

  const restoreMode: BackupRestoreMode = mode === 'substituir' ? 'substituir' : 'mesclar';
  const backup = rawBackup as NetPulseBackupFile;
  const dados = backup.dados;

  // Regra de segurança: no modo "substituir", garantir pelo menos 1 Administrador ativo
  if (
    restoreMode === 'substituir' &&
    Array.isArray(dados.usuarios) &&
    (validation.resumo?.admins_ativos ?? 0) === 0
  ) {
    return {
      error:
        'Restauração completa bloqueada por segurança: o arquivo de backup não contém nenhum usuário Administrador ativo, o que bloquearia o acesso ao sistema.',
      status: 400,
    };
  }

  // Backup automático pré-restauração antes de alterar qualquer registro
  const preRestoreRelPath = savePreRestoreSnapshot(auditContext?.usuario_nome || 'admin');

  const detalhes = {
    usuarios: emptyStats(),
    grupos: emptyStats(),
    ativos: emptyStats(),
    faixas_favoritas: emptyStats(),
    smtp: emptyStats(),
    logs_falhas: emptyStats(),
  };

  const nowIso = new Date().toISOString();

  const restoreTx = db.transaction(() => {
    // 1. Limpeza seletiva no modo "substituir" (respeitando ordem de chaves estrangeiras)
    if (restoreMode === 'substituir') {
      if (Array.isArray(dados.logs_falhas) || Array.isArray(dados.ativos)) {
        db.prepare('DELETE FROM logs_falhas_ativos').run();
      }
      if (Array.isArray(dados.ativos)) {
        db.prepare('DELETE FROM incident_logs').run();
        db.prepare('DELETE FROM inventory_assets').run();
        db.prepare('DELETE FROM network_assets').run();
      }
      if (Array.isArray(dados.grupos)) {
        db.prepare('UPDATE network_assets SET grupo_id = NULL').run();
        db.prepare('UPDATE inventory_assets SET grupo_id = NULL').run();
        db.prepare('DELETE FROM grupos_ativos').run();
      }
      if (Array.isArray(dados.faixas_favoritas)) {
        db.prepare('DELETE FROM faixas_varredura_favoritas').run();
      }
      if (dados.configuracoes_smtp !== undefined) {
        db.prepare('DELETE FROM smtp_settings').run();
      }
      if (Array.isArray(dados.usuarios)) {
        db.prepare('DELETE FROM password_resets').run();
        db.prepare('DELETE FROM users').run();
      }
    }

    // 2. Restaurar Grupos de Ativos (primeiro, para remapear grupo_id nos ativos)
    if (Array.isArray(dados.grupos)) {
      const findGroupStmt = db.prepare(
        'SELECT id FROM grupos_ativos WHERE lower(nome) = lower(?) LIMIT 1',
      );
      const updateGroupStmt = db.prepare(
        'UPDATE grupos_ativos SET descricao = ?, cor = ?, icone = ?, updated_at = ? WHERE id = ?',
      );
      const insertGroupStmt = db.prepare(
        `INSERT INTO grupos_ativos (nome, descricao, cor, icone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );

      for (const rawG of dados.grupos) {
        const nome = String(rawG?.nome ?? '').trim();
        if (!nome) {
          detalhes.grupos.ignorados += 1;
          continue;
        }
        const descricao = String(rawG?.descricao ?? '').trim();
        const cor = /^#[0-9a-fA-F]{6}$/.test(String(rawG?.cor ?? ''))
          ? String(rawG.cor).toLowerCase()
          : '#0284c7';
        const icone = String(rawG?.icone ?? 'network').trim() || 'network';

        const existing = findGroupStmt.get(nome) as { id: number } | undefined;
        if (existing) {
          updateGroupStmt.run(descricao, cor, icone, nowIso, existing.id);
          detalhes.grupos.atualizados += 1;
        } else {
          insertGroupStmt.run(nome, descricao, cor, icone, nowIso, nowIso);
          detalhes.grupos.inseridos += 1;
        }
      }
    }

    // Mapa atualizado de grupos (lower(nome) -> id)
    const groupMap = new Map<string, number>();
    const allGroups = db.prepare('SELECT id, nome FROM grupos_ativos').all() as Array<{
      id: number;
      nome: string;
    }>;
    for (const g of allGroups) {
      groupMap.set(g.nome.toLowerCase(), g.id);
    }

    // 3. Restaurar Usuários (preservando hash original da senha)
    if (Array.isArray(dados.usuarios)) {
      const findUserByLoginStmt = db.prepare(
        'SELECT id, login_id, role, active FROM users WHERE lower(login_id) = lower(?) LIMIT 1',
      );
      const findUserByEmailStmt = db.prepare(
        'SELECT id, login_id FROM users WHERE lower(email) = lower(?) LIMIT 1',
      );
      const updateUserStmt = db.prepare(
        `UPDATE users
         SET full_name = ?, email = ?, department = ?, role = ?, password_hash = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      );
      const insertUserStmt = db.prepare(
        `INSERT INTO users (login_id, full_name, email, department, role, password_hash, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const rawU of dados.usuarios) {
        const username = String(rawU?.username ?? '').trim();
        const nome = String(rawU?.nome ?? '').trim();
        const email = String(rawU?.email ?? '').trim().toLowerCase();
        const passwordHash = String(rawU?.password_hash ?? '').trim();
        if (!username || !nome || !email || !passwordHash) {
          detalhes.usuarios.ignorados += 1;
          continue;
        }
        const department = String(rawU?.departamento ?? 'Infraestrutura TI').trim() || 'Infraestrutura TI';
        const role = normalizeBackupUserRole(rawU?.perfil);
        const active = rawU?.ativo !== false ? 1 : 0;

        const existingByLogin = findUserByLoginStmt.get(username) as
          | { id: number; login_id: string; role: UserRole; active: number }
          | undefined;

        if (existingByLogin) {
          // Evita conflito de e-mail único com outro usuário existente
          const conflictEmail = findUserByEmailStmt.get(email) as { id: number } | undefined;
          if (conflictEmail && conflictEmail.id !== existingByLogin.id) {
            detalhes.usuarios.ignorados += 1;
            continue;
          }
          // Evita desativar ou rebaixar o próprio admin executando a restauração em modo mesclar
          const isCurrentAdmin =
            auditContext?.usuario_id !== null &&
            auditContext?.usuario_id !== undefined &&
            existingByLogin.id === auditContext.usuario_id;
          const safeRole: UserRole = isCurrentAdmin ? 'admin' : role;
          const safeActive = isCurrentAdmin ? 1 : active;

          updateUserStmt.run(
            nome,
            email,
            department,
            safeRole,
            passwordHash,
            safeActive,
            nowIso,
            existingByLogin.id,
          );
          detalhes.usuarios.atualizados += 1;
        } else {
          const conflictEmail = findUserByEmailStmt.get(email) as { id: number } | undefined;
          if (conflictEmail) {
            detalhes.usuarios.ignorados += 1;
            continue;
          }
          insertUserStmt.run(
            username,
            nome,
            email,
            department,
            role,
            passwordHash,
            active,
            rawU.created_at || nowIso,
            nowIso,
          );
          detalhes.usuarios.inseridos += 1;
        }
      }

      // Garantia final in-transaction de que há pelo menos 1 admin ativo
      const activeAdminsRow = db
        .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1")
        .get() as { count: number };
      if (activeAdminsRow.count === 0) {
        throw new Error(
          'Operação abortada: nenhum usuário Administrador ativo permaneceria após a restauração.',
        );
      }
    }

    // 4. Restaurar Ativos (network_assets + inventory_assets com remapeamento de grupo_id)
    if (Array.isArray(dados.ativos)) {
      const findNetByMacStmt = db.prepare(
        'SELECT id FROM network_assets WHERE upper(mac_address) = upper(?) LIMIT 1',
      );
      const findNetByIpStmt = db.prepare(
        'SELECT id FROM network_assets WHERE ip_address = ? LIMIT 1',
      );
      const updateNetStmt = db.prepare(
        `UPDATE network_assets
         SET name = ?, asset_type = ?, monitoring_mode = ?, ip_address = ?, mac_address = ?,
             location = ?, alert_mode = ?, alert_email = ?, check_interval_sec = ?,
             cpu_threshold = ?, temp_threshold = ?, ping_threshold_ms = ?,
             monitoring_enabled = ?, grupo_id = ?,
             snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?
         WHERE id = ?`,
      );
      const insertNetStmt = db.prepare(
        `INSERT INTO network_assets (
           name, asset_type, monitoring_mode, ip_address, mac_address, location,
           alert_mode, alert_email, check_interval_sec, cpu_threshold, temp_threshold,
           ping_threshold_ms, monitoring_enabled, status, packet_loss_pct, grupo_id,
           snmp_enabled, snmp_version, snmp_community, snmp_port
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'offline', 100, ?, ?, ?, ?, ?)`,
      );

      const findInvByMacStmt = db.prepare(
        'SELECT id FROM inventory_assets WHERE upper(mac_address) = upper(?) LIMIT 1',
      );
      const findInvByIpStmt = db.prepare(
        'SELECT id FROM inventory_assets WHERE ip_address = ? LIMIT 1',
      );
      const updateInvStmt = db.prepare(
        `UPDATE inventory_assets
         SET nome = ?, ip_address = ?, mac_address = ?, fabricante = ?, modelo = ?,
             localizacao = ?, firmware = ?, asset_type = ?, monitoring_mode = ?,
             status_monitoramento = ?, ultima_verificacao = ?, network_asset_id = ?,
             grupo_id = ?, snmp_enabled = ?, snmp_version = ?, snmp_community = ?,
             snmp_port = ?, updated_at = ?
         WHERE id = ?`,
      );
      const insertInvStmt = db.prepare(
        `INSERT INTO inventory_assets (
           nome, ip_address, mac_address, fabricante, modelo, localizacao, firmware,
           asset_type, monitoring_mode, status_monitoramento, ultima_verificacao,
           network_asset_id, grupo_id, snmp_enabled, snmp_version, snmp_community,
           snmp_port, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const rawA of dados.ativos) {
        const ip = String(rawA?.ip_address ?? '').trim();
        const nome = String(rawA?.nome ?? '').trim();
        if (!ip || !nome) {
          detalhes.ativos.ignorados += 1;
          continue;
        }
        const mac = rawA?.mac_address ? normalizeMacAddress(String(rawA.mac_address)) : null;
        const grupoNome = rawA?.grupo_nome ? String(rawA.grupo_nome).trim().toLowerCase() : '';
        const grupoId = grupoNome ? (groupMap.get(grupoNome) ?? null) : null;

        const monitoringMode = resolveMonitoringMode({
          monitoring_mode: rawA?.tipo_monitoramento,
          snmp_enabled: rawA?.snmp_config?.enabled,
          asset_type: rawA?.asset_type,
        });
        const assetType: AssetType = monitoringModeToAssetType(monitoringMode, rawA?.asset_type);
        const isSnmp = monitoringMode === 'SNMP_PING' || Boolean(rawA?.snmp_config?.enabled);
        const snmpVersion: SnmpVersion = rawA?.snmp_config?.version === '1' ? '1' : '2c';
        const snmpCommunity = String(rawA?.snmp_config?.community ?? 'public').trim() || 'public';
        const rawSnmpPort = Number(rawA?.snmp_config?.port ?? 161);
        const snmpPort =
          Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535
            ? rawSnmpPort
            : 161;
        const alertMode: AlertMode =
          rawA?.alert_mode === 'email' || rawA?.alert_mode === 'ambos' ? rawA.alert_mode : 'tela';
        const alertEmail = String(rawA?.alert_email ?? '').trim();
        const localizacao = String(rawA?.localizacao ?? '').trim() || 'Não informado';
        const fabricante = String(rawA?.fabricante ?? '').trim() || 'Desconhecido';
        const modelo = String(rawA?.modelo ?? '').trim();
        const firmware = rawA?.firmware ? String(rawA.firmware).trim() : null;
        const checkInterval = Math.max(2, Number(rawA?.check_interval_sec ?? 5) || 5);
        const cpuThreshold = Math.min(100, Math.max(10, Number(rawA?.cpu_threshold ?? 85) || 85));
        const tempThreshold = Math.min(120, Math.max(20, Number(rawA?.temp_threshold ?? 75) || 75));
        const pingThreshold = Math.max(5, Number(rawA?.ping_threshold_ms ?? 120) || 120);
        const monAtivo = rawA?.monitoramento_ativo !== false ? 1 : 0;

        let networkAssetId: number | null = null;
        let existed = false;

        // Sincroniza network_assets quando monitoramento ativo ou ativo não é exclusivo de inventário
        if (monAtivo === 1 || !rawA?.em_inventario) {
          const existingNet = (mac ? findNetByMacStmt.get(mac) : undefined) ?? findNetByIpStmt.get(ip);
          if (existingNet && typeof (existingNet as { id: number }).id === 'number') {
            networkAssetId = (existingNet as { id: number }).id;
            existed = true;
            updateNetStmt.run(
              nome,
              assetType,
              monitoringMode,
              ip,
              mac,
              localizacao,
              alertMode,
              alertEmail,
              checkInterval,
              cpuThreshold,
              tempThreshold,
              pingThreshold,
              monAtivo,
              grupoId,
              isSnmp ? 1 : 0,
              snmpVersion,
              snmpCommunity,
              snmpPort,
              networkAssetId,
            );
          } else {
            const info = insertNetStmt.run(
              nome,
              assetType,
              monitoringMode,
              ip,
              mac,
              localizacao,
              alertMode,
              alertEmail,
              checkInterval,
              cpuThreshold,
              tempThreshold,
              pingThreshold,
              monAtivo,
              grupoId,
              isSnmp ? 1 : 0,
              snmpVersion,
              snmpCommunity,
              snmpPort,
            );
            networkAssetId = Number(info.lastInsertRowid);
          }
        }

        // Sincroniza inventory_assets quando tiver MAC válido e estiver marcado em inventário
        if (mac && rawA?.em_inventario !== false) {
          const existingInv = (findInvByMacStmt.get(mac) ?? findInvByIpStmt.get(ip)) as
            | { id: number }
            | undefined;
          if (existingInv) {
            existed = true;
            updateInvStmt.run(
              nome,
              ip,
              mac,
              fabricante,
              modelo,
              localizacao,
              firmware,
              assetType,
              monitoringMode,
              monAtivo,
              nowIso,
              networkAssetId,
              grupoId,
              isSnmp ? 1 : 0,
              snmpVersion,
              snmpCommunity,
              snmpPort,
              nowIso,
              existingInv.id,
            );
          } else {
            insertInvStmt.run(
              nome,
              ip,
              mac,
              fabricante,
              modelo,
              localizacao,
              firmware,
              assetType,
              monitoringMode,
              monAtivo,
              nowIso,
              networkAssetId,
              grupoId,
              isSnmp ? 1 : 0,
              snmpVersion,
              snmpCommunity,
              snmpPort,
              nowIso,
              nowIso,
            );
          }
        }

        if (existed) {
          detalhes.ativos.atualizados += 1;
        } else {
          detalhes.ativos.inseridos += 1;
        }
      }
    }

    // 5. Restaurar Faixas Favoritas de Varredura
    if (Array.isArray(dados.faixas_favoritas)) {
      const findFavStmt = db.prepare(
        'SELECT id FROM faixas_varredura_favoritas WHERE lower(nome) = lower(?) LIMIT 1',
      );
      const updateFavStmt = db.prepare(
        `UPDATE faixas_varredura_favoritas
         SET tipo = ?, cidr = ?, ip_inicial = ?, ip_final = ?, descricao = ?, updated_at = ?
         WHERE id = ?`,
      );
      const insertFavStmt = db.prepare(
        `INSERT INTO faixas_varredura_favoritas (nome, tipo, cidr, ip_inicial, ip_final, descricao, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const rawF of dados.faixas_favoritas) {
        const nome = String(rawF?.nome ?? '').trim();
        const tipo: ScanFavoriteType = rawF?.tipo === 'FAIXA' ? 'FAIXA' : 'CIDR';
        if (!nome) {
          detalhes.faixas_favoritas.ignorados += 1;
          continue;
        }
        const cidr = tipo === 'CIDR' && rawF?.cidr ? String(rawF.cidr).trim() : null;
        const ipInicial = tipo === 'FAIXA' && rawF?.ip_inicial ? String(rawF.ip_inicial).trim() : null;
        const ipFinal = tipo === 'FAIXA' && rawF?.ip_final ? String(rawF.ip_final).trim() : null;
        const descricao = String(rawF?.descricao ?? '').trim();

        const existing = findFavStmt.get(nome) as { id: number } | undefined;
        if (existing) {
          updateFavStmt.run(tipo, cidr, ipInicial, ipFinal, descricao, nowIso, existing.id);
          detalhes.faixas_favoritas.atualizados += 1;
        } else {
          insertFavStmt.run(nome, tipo, cidr, ipInicial, ipFinal, descricao, nowIso, nowIso);
          detalhes.faixas_favoritas.inseridos += 1;
        }
      }
    }

    // 6. Restaurar Configurações SMTP
    if (dados.configuracoes_smtp && typeof dados.configuracoes_smtp === 'object') {
      const s = dados.configuracoes_smtp;
      const seguranca = normalizeSmtpSecurity(s.seguranca, false);
      const secureInt = seguranca === 'SSL' ? 1 : 0;
      const existingSmtp = db.prepare('SELECT id FROM smtp_settings WHERE id = 1').get() as
        | { id: number }
        | undefined;

      if (existingSmtp) {
        db.prepare(
          `UPDATE smtp_settings
           SET enabled = ?, host = ?, port = ?, secure = ?, seguranca = ?,
               user = ?, pass = '', senha_criptografada = ?, remetente_nome = ?,
               from_email = ?, reject_unauthorized = ?, updated_at = ?
           WHERE id = 1`,
        ).run(
          s.ativo ? 1 : 0,
          String(s.host ?? '').trim(),
          Number(s.porta ?? 587) || 587,
          secureInt,
          seguranca,
          String(s.usuario ?? '').trim(),
          String(s.senha_criptografada ?? ''),
          String(s.remetente_nome ?? 'Monitoramento de Rede').trim() || 'Monitoramento de Rede',
          String(s.remetente_email ?? '').trim(),
          s.reject_unauthorized !== false ? 1 : 0,
          nowIso,
        );
        detalhes.smtp.atualizados += 1;
      } else {
        db.prepare(
          `INSERT INTO smtp_settings (
             id, enabled, host, port, secure, seguranca, user, pass, senha_criptografada,
             remetente_nome, from_email, reject_unauthorized, updated_at
           ) VALUES (1, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`,
        ).run(
          s.ativo ? 1 : 0,
          String(s.host ?? '').trim(),
          Number(s.porta ?? 587) || 587,
          secureInt,
          seguranca,
          String(s.usuario ?? '').trim(),
          String(s.senha_criptografada ?? ''),
          String(s.remetente_nome ?? 'Monitoramento de Rede').trim() || 'Monitoramento de Rede',
          String(s.remetente_email ?? '').trim(),
          s.reject_unauthorized !== false ? 1 : 0,
          nowIso,
        );
        detalhes.smtp.inseridos += 1;
      }
    }

    // 7. Restaurar Histórico de Falhas (opcional)
    if (Array.isArray(dados.logs_falhas) && dados.logs_falhas.length > 0) {
      const findNetByIpOrNameStmt = db.prepare(
        'SELECT id FROM network_assets WHERE ip_address = ? OR lower(name) = lower(?) LIMIT 1',
      );
      const findDupLogStmt = db.prepare(
        'SELECT id FROM logs_falhas_ativos WHERE ativo_id = ? AND inicio_falha = ? AND tipo_evento = ? LIMIT 1',
      );
      const insertLogStmt = db.prepare(
        `INSERT INTO logs_falhas_ativos (
           ativo_id, ativo_nome, ativo_ip, tipo_monitoramento, tipo_evento,
           mensagem_erro, inicio_falha, fim_falha, data_retorno, duracao_segundos, status_incidente
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const rawL of dados.logs_falhas) {
        const ip = String(rawL?.ativo_ip ?? '').trim();
        const nome = String(rawL?.ativo_nome ?? '').trim();
        if ((!ip && !nome) || !rawL?.inicio_falha) {
          detalhes.logs_falhas.ignorados += 1;
          continue;
        }
        const net = findNetByIpOrNameStmt.get(ip, nome) as { id: number } | undefined;
        if (!net) {
          detalhes.logs_falhas.ignorados += 1;
          continue;
        }
        const dup = findDupLogStmt.get(net.id, rawL.inicio_falha, rawL.tipo_evento) as
          | { id: number }
          | undefined;
        if (dup) {
          detalhes.logs_falhas.ignorados += 1;
          continue;
        }
        const retornoIso =
          (rawL as { data_retorno?: string | null }).data_retorno ?? rawL.fim_falha ?? null;
        const statusIncidente = retornoIso ? 'RESOLVIDO' : 'EM_ANDAMENTO';
        insertLogStmt.run(
          net.id,
          nome,
          isValidIpv4(ip) ? ip : ip,
          rawL.tipo_monitoramento || 'SOMENTE_PING',
          rawL.tipo_evento || 'QUEDA',
          String(rawL.mensagem_erro ?? ''),
          rawL.inicio_falha,
          retornoIso,
          retornoIso,
          rawL.duracao_segundos ?? null,
          statusIncidente,
        );
        detalhes.logs_falhas.inseridos += 1;
      }
    }

    // Garante marcador para evitar re-seed de demonstração após restauração
    db.prepare(
      `INSERT OR IGNORE INTO schema_migrations (version, description, applied_at)
       VALUES ('initial_assets_seeded', 'Carga inicial marcada após restauração de backup', ?)`,
    ).run(nowIso);
  });

  try {
    restoreTx();
  } catch (err: unknown) {
    return {
      error:
        err instanceof Error
          ? `Falha na restauração (rollback executado): ${err.message}`
          : 'Erro inesperado durante a restauração (rollback executado).',
      status: 500,
    };
  }

  const allSections = Object.values(detalhes);
  const totais = {
    inseridos: allSections.reduce((acc, s) => acc + s.inseridos, 0),
    atualizados: allSections.reduce((acc, s) => acc + s.atualizados, 0),
    ignorados: allSections.reduce((acc, s) => acc + s.ignorados, 0),
  };

  recordAuditLog({
    context: auditContext,
    entidade: 'BackupSistema',
    entidade_id: 1,
    acao: 'UPDATE',
    dados_anteriores: {
      pre_restore_backup: preRestoreRelPath,
    },
    dados_novos: {
      operacao: 'RESTAURAR_BACKUP',
      modo: restoreMode,
      backup_generated_at: backup.metadata.generated_at,
      backup_checksum: backup.metadata.checksum_sha256,
      totais,
      detalhes,
    },
  });

  const mensagem = `Restauração (${restoreMode === 'substituir' ? 'Substituir tudo' : 'Mesclar'}) concluída: ${totais.inseridos} inserido(s), ${totais.atualizados} atualizado(s)${totais.ignorados > 0 ? `, ${totais.ignorados} ignorado(s)` : ''}.`;

  return {
    status: 200,
    result: {
      ok: true,
      modo: restoreMode,
      pre_restore_backup: preRestoreRelPath,
      totais,
      detalhes,
      mensagem,
    },
  };
}
