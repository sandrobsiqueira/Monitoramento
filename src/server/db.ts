import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  AlertMode,
  AssetFailureLog,
  AssetFailureLogListResponse,
  AssetGroup,
  AssetStatus,
  AssetType,
  DiskPartitionMetric,
  EmailOutboxItem,
  FailureEventType,
  IncidentLog,
  InventoryAsset,
  MonitoringMode,
  NetworkAsset,
  ScanFavoriteRange,
  ScanFavoriteType,
  UserRecord,
  UserRole,
} from '../types/models';
import { resolveMonitoringMode } from '../utils/validation';

export const DATA_DIR = process.env.NETPULSE_DATA_DIR?.trim()
  ? path.resolve(process.env.NETPULSE_DATA_DIR.trim())
  : path.resolve(process.cwd(), '.data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'netpulse.db');

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      login_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      department TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'operador', 'monitoramento')),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      code_salt TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS network_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      asset_type TEXT NOT NULL CHECK(asset_type IN ('servidor', 'switch', 'periferico')),
      ip_address TEXT NOT NULL,
      location TEXT NOT NULL,
      alert_mode TEXT NOT NULL CHECK(alert_mode IN ('tela', 'email', 'ambos')),
      alert_email TEXT NOT NULL DEFAULT '',
      check_interval_sec INTEGER NOT NULL DEFAULT 5,
      cpu_threshold INTEGER NOT NULL DEFAULT 85,
      temp_threshold INTEGER NOT NULL DEFAULT 75,
      ping_threshold_ms INTEGER NOT NULL DEFAULT 120,
      monitoring_enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'online' CHECK(status IN ('online', 'alerta', 'offline')),
      last_ping_ms REAL,
      cpu_usage REAL,
      memory_usage REAL,
      temperature_c REAL,
      network_rx_mbps REAL,
      network_tx_mbps REAL,
      packet_loss_pct REAL NOT NULL DEFAULT 0,
      downtime_started_at TEXT,
      last_checked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS incident_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      asset_name TEXT NOT NULL,
      asset_type TEXT NOT NULL CHECK(asset_type IN ('servidor', 'switch', 'periferico')),
      ip_address TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('ping_loss', 'recovery', 'threshold_alert', 'manual_test')),
      severity TEXT NOT NULL CHECK(severity IN ('critico', 'alerta', 'info')),
      lost_at TEXT NOT NULL,
      recovered_at TEXT,
      duration_sec INTEGER,
      alert_channel TEXT NOT NULL CHECK(alert_channel IN ('tela', 'email', 'ambos')),
      email_sent INTEGER NOT NULL DEFAULT 0,
      details TEXT NOT NULL,
      FOREIGN KEY (asset_id) REFERENCES network_assets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS email_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('alerta_ativo', 'recuperacao_senha')),
      delivery_status TEXT NOT NULL CHECK(delivery_status IN ('enviado_smtp', 'caixa_local')),
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS smtp_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      host TEXT NOT NULL DEFAULT '',
      port INTEGER NOT NULL DEFAULT 587,
      secure INTEGER NOT NULL DEFAULT 0,
      user TEXT NOT NULL DEFAULT '',
      pass TEXT NOT NULL DEFAULT '',
      from_email TEXT NOT NULL DEFAULT 'netpulse@local.lan',
      reject_unauthorized INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      mac_address TEXT NOT NULL UNIQUE COLLATE NOCASE,
      fabricante TEXT NOT NULL DEFAULT 'Desconhecido',
      modelo TEXT NOT NULL DEFAULT '',
      localizacao TEXT NOT NULL DEFAULT '',
      firmware TEXT,
      asset_type TEXT NOT NULL DEFAULT 'servidor' CHECK(asset_type IN ('servidor', 'switch', 'periferico')),
      status_monitoramento INTEGER NOT NULL DEFAULT 1,
      ultima_verificacao TEXT NOT NULL,
      network_asset_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (network_asset_id) REFERENCES network_assets(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS grupos_ativos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
      descricao TEXT NOT NULL DEFAULT '',
      cor TEXT NOT NULL DEFAULT '#0284c7',
      icone TEXT NOT NULL DEFAULT 'layers',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS auditoria_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario_id INTEGER,
      usuario_nome TEXT NOT NULL DEFAULT 'sistema',
      entidade TEXT NOT NULL,
      entidade_id INTEGER NOT NULL,
      acao TEXT NOT NULL CHECK(acao IN ('CREATE', 'UPDATE', 'DELETE')),
      dados_anteriores TEXT,
      dados_novos TEXT,
      ip_origem TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS logs_falhas_ativos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ativo_id INTEGER NOT NULL,
      ativo_nome TEXT NOT NULL DEFAULT '',
      ativo_ip TEXT NOT NULL DEFAULT '',
      tipo_monitoramento TEXT NOT NULL CHECK(tipo_monitoramento IN ('CLIENTE_PING', 'SNMP_PING', 'SOMENTE_PING')),
      tipo_evento TEXT NOT NULL CHECK(tipo_evento IN ('QUEDA', 'FALHA_SNMP', 'FALHA_CLIENTE', 'TIMEOUT', 'RECUPERACAO')),
      mensagem_erro TEXT NOT NULL DEFAULT '',
      inicio_falha TEXT NOT NULL,
      fim_falha TEXT,
      duracao_segundos INTEGER,
      FOREIGN KEY (ativo_id) REFERENCES network_assets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS faixas_varredura_favoritas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
      tipo TEXT NOT NULL CHECK(tipo IN ('CIDR', 'FAIXA')),
      cidr TEXT,
      ip_inicial TEXT,
      ip_final TEXT,
      descricao TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_inventory_assets_mac ON inventory_assets(mac_address);
    CREATE INDEX IF NOT EXISTS idx_inventory_assets_ip ON inventory_assets(ip_address);
    CREATE INDEX IF NOT EXISTS idx_auditoria_entidade ON auditoria_logs(entidade);
    CREATE INDEX IF NOT EXISTS idx_auditoria_acao ON auditoria_logs(acao);
    CREATE INDEX IF NOT EXISTS idx_auditoria_created ON auditoria_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_logs_falhas_ativo ON logs_falhas_ativos(ativo_id);
    CREATE INDEX IF NOT EXISTS idx_logs_falhas_inicio ON logs_falhas_ativos(inicio_falha);
    CREATE INDEX IF NOT EXISTS idx_logs_falhas_tipo ON logs_falhas_ativos(tipo_evento);
  `);

  // Migrações não-destrutivas para bancos já existentes
  const outboxCols = db.prepare('PRAGMA table_info(email_outbox)').all() as Array<{ name: string }>;
  if (!outboxCols.some((c) => c.name === 'error_message')) {
    db.exec("ALTER TABLE email_outbox ADD COLUMN error_message TEXT NOT NULL DEFAULT ''");
  }

  const invCols = db.prepare('PRAGMA table_info(inventory_assets)').all() as Array<{ name: string }>;
  if (!invCols.some((c) => c.name === 'grupo_id')) {
    db.exec('ALTER TABLE inventory_assets ADD COLUMN grupo_id INTEGER REFERENCES grupos_ativos(id) ON DELETE SET NULL');
  }
  if (!invCols.some((c) => c.name === 'monitoring_mode')) {
    db.exec("ALTER TABLE inventory_assets ADD COLUMN monitoring_mode TEXT");
    db.exec(`
      UPDATE inventory_assets
      SET monitoring_mode = CASE
        WHEN asset_type = 'periferico' THEN 'SOMENTE_PING'
        ELSE 'CLIENTE_PING'
      END
      WHERE monitoring_mode IS NULL
    `);
  }
  if (!invCols.some((c) => c.name === 'snmp_enabled')) {
    db.exec('ALTER TABLE inventory_assets ADD COLUMN snmp_enabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!invCols.some((c) => c.name === 'snmp_version')) {
    db.exec("ALTER TABLE inventory_assets ADD COLUMN snmp_version TEXT NOT NULL DEFAULT '2c'");
  }
  if (!invCols.some((c) => c.name === 'snmp_community')) {
    db.exec("ALTER TABLE inventory_assets ADD COLUMN snmp_community TEXT NOT NULL DEFAULT 'public'");
  }
  if (!invCols.some((c) => c.name === 'snmp_port')) {
    db.exec('ALTER TABLE inventory_assets ADD COLUMN snmp_port INTEGER NOT NULL DEFAULT 161');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_assets_grupo ON inventory_assets(grupo_id)');

  const netCols = db.prepare('PRAGMA table_info(network_assets)').all() as Array<{ name: string }>;
  if (!netCols.some((c) => c.name === 'grupo_id')) {
    db.exec('ALTER TABLE network_assets ADD COLUMN grupo_id INTEGER REFERENCES grupos_ativos(id) ON DELETE SET NULL');
  }
  if (!netCols.some((c) => c.name === 'mac_address')) {
    db.exec('ALTER TABLE network_assets ADD COLUMN mac_address TEXT');
  }
  if (!netCols.some((c) => c.name === 'snmp_enabled')) {
    db.exec('ALTER TABLE network_assets ADD COLUMN snmp_enabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!netCols.some((c) => c.name === 'snmp_version')) {
    db.exec("ALTER TABLE network_assets ADD COLUMN snmp_version TEXT NOT NULL DEFAULT '2c'");
  }
  if (!netCols.some((c) => c.name === 'snmp_community')) {
    db.exec("ALTER TABLE network_assets ADD COLUMN snmp_community TEXT NOT NULL DEFAULT 'public'");
  }
  if (!netCols.some((c) => c.name === 'snmp_port')) {
    db.exec('ALTER TABLE network_assets ADD COLUMN snmp_port INTEGER NOT NULL DEFAULT 161');
  }
  if (!netCols.some((c) => c.name === 'monitoring_mode')) {
    db.exec("ALTER TABLE network_assets ADD COLUMN monitoring_mode TEXT");
  }
  db.exec(`
    UPDATE network_assets
    SET monitoring_mode = CASE
      WHEN snmp_enabled = 1 THEN 'SNMP_PING'
      WHEN asset_type = 'periferico' THEN 'SOMENTE_PING'
      ELSE 'CLIENTE_PING'
    END
    WHERE monitoring_mode IS NULL OR monitoring_mode NOT IN ('CLIENTE_PING', 'SNMP_PING', 'SOMENTE_PING')
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_network_assets_grupo ON network_assets(grupo_id)');

  const failCols = db.prepare('PRAGMA table_info(logs_falhas_ativos)').all() as Array<{ name: string }>;
  if (!failCols.some((c) => c.name === 'ativo_nome')) {
    db.exec("ALTER TABLE logs_falhas_ativos ADD COLUMN ativo_nome TEXT NOT NULL DEFAULT ''");
  }
  if (!failCols.some((c) => c.name === 'ativo_ip')) {
    db.exec("ALTER TABLE logs_falhas_ativos ADD COLUMN ativo_ip TEXT NOT NULL DEFAULT ''");
  }

  const groupCols = db.prepare('PRAGMA table_info(grupos_ativos)').all() as Array<{ name: string }>;
  if (!groupCols.some((c) => c.name === 'icone')) {
    db.exec("ALTER TABLE grupos_ativos ADD COLUMN icone TEXT NOT NULL DEFAULT 'network'");
  }

  const smtpCols = db.prepare('PRAGMA table_info(smtp_settings)').all() as Array<{ name: string }>;
  if (!smtpCols.some((c) => c.name === 'seguranca')) {
    db.exec("ALTER TABLE smtp_settings ADD COLUMN seguranca TEXT NOT NULL DEFAULT 'TLS'");
    db.exec("UPDATE smtp_settings SET seguranca = CASE WHEN secure = 1 THEN 'SSL' ELSE 'TLS' END");
  }
  if (!smtpCols.some((c) => c.name === 'remetente_nome')) {
    db.exec("ALTER TABLE smtp_settings ADD COLUMN remetente_nome TEXT NOT NULL DEFAULT 'Monitoramento de Rede'");
  }
  if (!smtpCols.some((c) => c.name === 'senha_criptografada')) {
    db.exec("ALTER TABLE smtp_settings ADD COLUMN senha_criptografada TEXT NOT NULL DEFAULT ''");
  }

  applyMigration2005();
  applyMigration2006();

  seedDefaultGroupsIfEmpty();
  seedInitialAssetsIfEmpty();
}

/**
 * Migração 2005 (100% não-destrutiva e idempotente):
 * Adiciona colunas de monitoramento de Disco (Disk U/T), partições e fonte de telemetria de hardware
 * em network_assets sem alterar ou remover dados existentes.
 */
export function applyMigration2005(): void {
  const netCols = db.prepare('PRAGMA table_info(network_assets)').all() as Array<{ name: string }>;
  const existing = new Set(netCols.map((c) => c.name));

  const additions: Array<[string, string]> = [
    ['disk_percent', 'REAL'],
    ['disk_used_bytes', 'INTEGER'],
    ['disk_free_bytes', 'INTEGER'],
    ['disk_total_bytes', 'INTEGER'],
    ['disk_partitions_json', 'TEXT'],
    ['telemetry_source_hw', 'TEXT'],
  ];

  for (const [colName, colType] of additions) {
    if (!existing.has(colName)) {
      db.exec(`ALTER TABLE network_assets ADD COLUMN ${colName} ${colType}`);
    }
  }

  db.prepare(
    `INSERT OR IGNORE INTO schema_migrations (version, description, applied_at)
     VALUES ('2005', 'Monitoramento de disco (Disk U/T), partições JSON e fonte de hardware (LibreHardwareMonitor/SNMP/psutil)', ?)`,
  ).run(new Date().toISOString());
}

/**
 * Migração 2006 (100% não-destrutiva e idempotente):
 * Adiciona data_retorno, duracao_segundos e status_incidente em logs_falhas_ativos
 * e a flag notificar_normalizacao (padrão 1) em smtp_settings sem alterar/apagar histórico.
 */
export function applyMigration2006(): void {
  const failCols = db.prepare('PRAGMA table_info(logs_falhas_ativos)').all() as Array<{ name: string }>;
  const failExisting = new Set(failCols.map((c) => c.name));

  if (!failExisting.has('data_retorno')) {
    db.exec('ALTER TABLE logs_falhas_ativos ADD COLUMN data_retorno TEXT');
  }
  if (!failExisting.has('duracao_segundos')) {
    db.exec('ALTER TABLE logs_falhas_ativos ADD COLUMN duracao_segundos INTEGER');
  }
  if (!failExisting.has('status_incidente')) {
    db.exec("ALTER TABLE logs_falhas_ativos ADD COLUMN status_incidente TEXT NOT NULL DEFAULT 'RESOLVIDO'");
  }

  // Sincroniza registros legados preservando todo o histórico existente
  db.exec(`
    UPDATE logs_falhas_ativos
    SET data_retorno = fim_falha
    WHERE data_retorno IS NULL AND fim_falha IS NOT NULL
  `);
  db.exec(`
    UPDATE logs_falhas_ativos
    SET fim_falha = data_retorno
    WHERE fim_falha IS NULL AND data_retorno IS NOT NULL
  `);
  db.exec(`
    UPDATE logs_falhas_ativos
    SET status_incidente = CASE
      WHEN COALESCE(data_retorno, fim_falha) IS NULL THEN 'EM_ANDAMENTO'
      ELSE 'RESOLVIDO'
    END
    WHERE status_incidente IS NULL
       OR status_incidente NOT IN ('EM_ANDAMENTO', 'RESOLVIDO')
       OR (COALESCE(data_retorno, fim_falha) IS NULL AND status_incidente != 'EM_ANDAMENTO')
       OR (COALESCE(data_retorno, fim_falha) IS NOT NULL AND status_incidente != 'RESOLVIDO')
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_logs_falhas_retorno ON logs_falhas_ativos(data_retorno)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_logs_falhas_status ON logs_falhas_ativos(status_incidente)');

  const smtpCols = db.prepare('PRAGMA table_info(smtp_settings)').all() as Array<{ name: string }>;
  if (!smtpCols.some((c) => c.name === 'notificar_normalizacao')) {
    db.exec('ALTER TABLE smtp_settings ADD COLUMN notificar_normalizacao INTEGER NOT NULL DEFAULT 1');
  }

  db.prepare(
    `INSERT OR IGNORE INTO schema_migrations (version, description, applied_at)
     VALUES ('2006', 'Retorno da atividade (data_retorno/status_incidente) em logs_falhas_ativos e notificação SMTP de normalização', ?)`,
  ).run(new Date().toISOString());
}

function seedDefaultGroupsIfEmpty(): void {
  const row = db.prepare('SELECT COUNT(*) as count FROM grupos_ativos').get() as { count: number };
  if (row.count > 0) return;

  const insertGroup = db.prepare(
    `INSERT INTO grupos_ativos (nome, descricao, cor, icone, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const nowIso = new Date().toISOString();
  const defaults: Array<[string, string, string, string]> = [
    ['Servidores', 'Servidores físicos, máquinas virtuais e hosts críticos', '#0284c7', 'server'],
    ['Switches', 'Switches de núcleo, distribuição e acesso de rede', '#7c3aed', 'switch'],
    ['Roteadores', 'Gateways, firewalls e roteadores de borda/WAN', '#0d9488', 'router'],
    ['Access Points', 'Pontos de acesso Wi-Fi corporativos', '#2563eb', 'access-point'],
    ['Impressoras', 'Impressoras multifuncionais e térmicas de rede', '#d97706', 'printer'],
    ['Câmeras', 'Câmeras IP, NVRs e dispositivos de segurança', '#dc2626', 'camera-ip'],
  ];
  for (const [nome, descricao, cor, icone] of defaults) {
    insertGroup.run(nome, descricao, cor, icone, nowIso, nowIso);
  }
}

function seedInitialAssetsIfEmpty(): void {
  // Evita recriar ativos fictícios caso o banco de rede tenha sido limpo intencionalmente
  const alreadySeeded = db
    .prepare("SELECT 1 FROM schema_migrations WHERE version = 'initial_assets_seeded'")
    .get();
  if (alreadySeeded) return;

  const row = db.prepare('SELECT COUNT(*) as count FROM network_assets').get() as { count: number };
  if (row.count > 0) {
    db.prepare(
      `INSERT OR IGNORE INTO schema_migrations (version, description, applied_at)
       VALUES ('initial_assets_seeded', 'Carga inicial de ativos já aplicada anteriormente', ?)`,
    ).run(new Date().toISOString());
    return;
  }

  db.prepare(
    `INSERT OR IGNORE INTO schema_migrations (version, description, applied_at)
     VALUES ('initial_assets_seeded', 'Carga inicial de ativos de demonstração aplicada', ?)`,
  ).run(new Date().toISOString());

  const nowIso = new Date().toISOString();
  const insertAsset = db.prepare(`
    INSERT INTO network_assets (
      name, asset_type, ip_address, location, alert_mode, alert_email,
      check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
      monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
      temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'online', ?, ?, ?, ?, ?, ?, 0, ?)
  `);

  const seededAssets: Array<
    [
      string,
      AssetType,
      string,
      string,
      AlertMode,
      string,
      number,
      number,
      number,
      number,
      number,
      number | null,
      number | null,
      number | null,
      number | null,
      number | null,
    ]
  > = [
    [
      'SRV-ERP-PROD-01',
      'servidor',
      '192.168.10.10',
      'Datacenter Rack A1',
      'ambos',
      'infra@empresa.local',
      5,
      85,
      74,
      80,
      4.2,
      41.5,
      62.8,
      48.4,
      312.4,
      198.2,
    ],
    [
      'SRV-DB-SQL-02',
      'servidor',
      '192.168.10.12',
      'Datacenter Rack A2',
      'email',
      'dba-noc@empresa.local',
      5,
      80,
      72,
      60,
      3.1,
      56.2,
      74.1,
      53.6,
      485.0,
      260.8,
    ],
    [
      'SW-CORE-L3-01',
      'switch',
      '10.0.0.1',
      'Sala de Telecom Principal',
      'ambos',
      'redes@empresa.local',
      5,
      80,
      68,
      50,
      1.8,
      24.0,
      38.5,
      42.1,
      842.6,
      790.4,
    ],
    [
      'SW-ACESSO-ANDAR2',
      'switch',
      '10.0.2.10',
      'Rack Setor Administrativo',
      'tela',
      '',
      10,
      85,
      70,
      80,
      2.6,
      19.4,
      31.2,
      39.8,
      214.1,
      180.5,
    ],
    [
      'IMP-FINANCEIRO-01',
      'periferico',
      '192.168.20.41',
      'Financeiro — 2º Andar',
      'tela',
      '',
      10,
      85,
      75,
      120,
      9.4,
      null,
      null,
      null,
      null,
      null,
    ],
    [
      'CAM-PORTARIA-04',
      'periferico',
      '192.168.30.104',
      'Portaria Principal',
      'ambos',
      'seguranca@empresa.local',
      10,
      85,
      75,
      120,
      11.7,
      null,
      null,
      null,
      null,
      null,
    ],
    [
      'REL-PONTO-RH-01',
      'periferico',
      '192.168.20.88',
      'Recepção / RH',
      'email',
      'suporte@empresa.local',
      15,
      85,
      75,
      150,
      14.2,
      null,
      null,
      null,
      null,
      null,
    ],
  ];

  const ids: number[] = [];
  for (const item of seededAssets) {
    const info = insertAsset.run(...item, nowIso);
    ids.push(Number(info.lastInsertRowid));
  }

  // Seed realistic historical incident & ping-loss logs in the DB
  const insertLog = db.prepare(`
    INSERT INTO incident_logs (
      asset_id, asset_name, asset_type, ip_address, event_type, severity,
      lost_at, recovered_at, duration_sec, alert_channel, email_sent, details
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const ago = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

  insertLog.run(
    ids[4],
    'IMP-FINANCEIRO-01',
    'periferico',
    '192.168.20.41',
    'ping_loss',
    'critico',
    ago(185),
    ago(179),
    360,
    'tela',
    0,
    'Periférico sem resposta ICMP (4 pacotes perdidos). Reinício da interface de rede restabeleceu o ping.',
  );

  insertLog.run(
    ids[5],
    'CAM-PORTARIA-04',
    'periferico',
    '192.168.30.104',
    'ping_loss',
    'critico',
    ago(95),
    ago(91),
    240,
    'ambos',
    1,
    'Perda de conectividade ICMP na portaria principal. Alerta exibido na tela e enviado para seguranca@empresa.local.',
  );

  insertLog.run(
    ids[0],
    'SRV-ERP-PROD-01',
    'servidor',
    '192.168.10.10',
    'threshold_alert',
    'alerta',
    ago(48),
    ago(44),
    240,
    'ambos',
    1,
    'Pico de CPU em 89% durante rotina de fechamento fiscal. Normalizado após 4m.',
  );

  const insertEmail = db.prepare(`
    INSERT INTO email_outbox (recipient, subject, body, category, delivery_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  insertEmail.run(
    'seguranca@empresa.local',
    '[NetPulse ALERTA] Perda de Ping — CAM-PORTARIA-04 (192.168.30.104)',
    'O periférico CAM-PORTARIA-04 (IP 192.168.30.104, Portaria Principal) parou de responder ao ping. Inatividade registrada automaticamente no banco de dados local.',
    'alerta_ativo',
    'caixa_local',
    ago(95),
  );
}

export interface RawUserRow {
  id: number;
  login_id: string;
  full_name: string;
  email: string;
  department: string;
  role: UserRole;
  password_hash: string;
  active: number;
  created_at: string;
  updated_at: string;
}

export function mapUserRow(row: RawUserRow): UserRecord {
  return {
    id: row.id,
    login_id: row.login_id,
    full_name: row.full_name,
    email: row.email,
    department: row.department,
    role: row.role,
    active: Boolean(row.active),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface RawAssetRow {
  id: number;
  name: string;
  asset_type: AssetType;
  monitoring_mode?: string | null;
  ip_address: string;
  location: string;
  alert_mode: AlertMode;
  alert_email: string;
  check_interval_sec: number;
  cpu_threshold: number;
  temp_threshold: number;
  ping_threshold_ms: number;
  monitoring_enabled: number;
  status: AssetStatus;
  last_ping_ms: number | null;
  cpu_usage: number | null;
  memory_usage: number | null;
  temperature_c: number | null;
  network_rx_mbps: number | null;
  network_tx_mbps: number | null;
  disk_percent?: number | null;
  disk_used_bytes?: number | null;
  disk_free_bytes?: number | null;
  disk_total_bytes?: number | null;
  disk_partitions_json?: string | null;
  telemetry_source_hw?: string | null;
  packet_loss_pct: number;
  downtime_started_at: string | null;
  last_checked_at: string | null;
  created_at: string;
  mac_address?: string | null;
  resolved_mac_address?: string | null;
  grupo_id?: number | null;
  grupo_nome?: string | null;
  grupo_cor?: string | null;
  grupo_icone?: string | null;
  snmp_enabled?: number;
  snmp_version?: string | null;
  snmp_community?: string | null;
  snmp_port?: number | null;
}

export function mapAssetRow(row: RawAssetRow): NetworkAsset {
  const grupo =
    row.grupo_id && row.grupo_nome
      ? {
          id: row.grupo_id,
          nome: row.grupo_nome,
          cor: row.grupo_cor || '#0284c7',
          icone: row.grupo_icone || 'layers',
        }
      : null;

  const rawMac = row.resolved_mac_address ?? row.mac_address ?? null;
  const normalizedMac = rawMac && rawMac.trim() ? rawMac.trim().toUpperCase() : null;
  const monitoringMode = resolveMonitoringMode({
    monitoring_mode: row.monitoring_mode,
    snmp_enabled: row.snmp_enabled,
    asset_type: row.asset_type,
  });

  let diskPartitions: DiskPartitionMetric[] = [];
  if (row.disk_partitions_json) {
    try {
      const parsed = JSON.parse(row.disk_partitions_json);
      if (Array.isArray(parsed)) {
        diskPartitions = parsed as DiskPartitionMetric[];
      }
    } catch {
      diskPartitions = [];
    }
  }

  return {
    id: row.id,
    name: row.name,
    asset_type: row.asset_type,
    monitoring_mode: monitoringMode,
    ip_address: row.ip_address,
    location: row.location,
    alert_mode: row.alert_mode,
    alert_email: row.alert_email,
    check_interval_sec: row.check_interval_sec,
    cpu_threshold: row.cpu_threshold,
    temp_threshold: row.temp_threshold,
    ping_threshold_ms: row.ping_threshold_ms,
    monitoring_enabled: Boolean(row.monitoring_enabled),
    status: row.status,
    last_ping_ms: row.last_ping_ms,
    cpu_usage: row.cpu_usage,
    memory_usage: row.memory_usage,
    temperature_c: row.temperature_c,
    network_rx_mbps: row.network_rx_mbps,
    network_tx_mbps: row.network_tx_mbps,
    disk_percent: row.disk_percent ?? null,
    disk_used_bytes: row.disk_used_bytes ?? null,
    disk_free_bytes: row.disk_free_bytes ?? null,
    disk_total_bytes: row.disk_total_bytes ?? null,
    disk_partitions: diskPartitions,
    telemetry_source_hw: row.telemetry_source_hw ?? null,
    packet_loss_pct: row.packet_loss_pct,
    downtime_started_at: row.downtime_started_at,
    last_checked_at: row.last_checked_at,
    created_at: row.created_at,
    mac_address: normalizedMac,
    grupo_id: row.grupo_id ?? null,
    grupo,
    snmp_enabled: monitoringMode === 'SNMP_PING' || Boolean(row.snmp_enabled),
    snmp_version: row.snmp_version === '1' ? '1' : '2c',
    snmp_community: (row.snmp_community ?? '').trim() || 'public',
    snmp_port:
      row.snmp_port && Number.isInteger(row.snmp_port) && row.snmp_port >= 1 && row.snmp_port <= 65535
        ? row.snmp_port
        : 161,
  };
}

export interface RawIncidentRow {
  id: number;
  asset_id: number;
  asset_name: string;
  asset_type: AssetType;
  ip_address: string;
  event_type: IncidentLog['event_type'];
  severity: IncidentLog['severity'];
  lost_at: string;
  recovered_at: string | null;
  duration_sec: number | null;
  alert_channel: AlertMode;
  email_sent: number;
  details: string;
}

export function mapIncidentRow(row: RawIncidentRow): IncidentLog {
  return {
    ...row,
    email_sent: Boolean(row.email_sent),
  };
}

export interface RawSmtpSettingsRow {
  id: number;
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
  notificar_normalizacao?: number;
  updated_at: string;
}

export function getStoredSmtpSettings(): RawSmtpSettingsRow | undefined {
  return db
    .prepare('SELECT * FROM smtp_settings WHERE id = 1')
    .get() as RawSmtpSettingsRow | undefined;
}

export function saveStoredSmtpSettings(params: {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  seguranca: 'TLS' | 'SSL' | 'NONE';
  user: string;
  senha_criptografada: string;
  remetente_nome: string;
  from_email: string;
  reject_unauthorized: boolean;
  notificar_normalizacao: boolean;
}): RawSmtpSettingsRow {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO smtp_settings (
       id, enabled, host, port, secure, seguranca, user, pass, senha_criptografada, remetente_nome, from_email, reject_unauthorized, notificar_normalizacao, updated_at
     ) VALUES (1, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled,
       host = excluded.host,
       port = excluded.port,
       secure = excluded.secure,
       seguranca = excluded.seguranca,
       user = excluded.user,
       pass = '',
       senha_criptografada = excluded.senha_criptografada,
       remetente_nome = excluded.remetente_nome,
       from_email = excluded.from_email,
       reject_unauthorized = excluded.reject_unauthorized,
       notificar_normalizacao = excluded.notificar_normalizacao,
       updated_at = excluded.updated_at`,
  ).run(
    params.enabled ? 1 : 0,
    params.host,
    params.port,
    params.secure ? 1 : 0,
    params.seguranca,
    params.user,
    params.senha_criptografada,
    params.remetente_nome,
    params.from_email,
    params.reject_unauthorized ? 1 : 0,
    params.notificar_normalizacao ? 1 : 0,
    nowIso,
  );
  return getStoredSmtpSettings()!;
}

export interface RawAssetGroupRow {
  id: number;
  nome: string;
  descricao: string;
  cor: string;
  icone: string;
  ativos_count?: number;
  created_at: string;
  updated_at: string;
}

export function mapAssetGroupRow(row: RawAssetGroupRow): AssetGroup {
  return {
    id: row.id,
    nome: row.nome,
    descricao: row.descricao,
    cor: row.cor || '#0284c7',
    icone: row.icone || 'layers',
    ativos_count: Number(row.ativos_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface RawInventoryRow {
  id: number;
  nome: string;
  ip_address: string;
  mac_address: string;
  fabricante: string;
  modelo: string;
  localizacao: string;
  firmware: string | null;
  asset_type: AssetType;
  monitoring_mode?: string | null;
  status_monitoramento: number;
  ultima_verificacao: string;
  network_asset_id: number | null;
  grupo_id?: number | null;
  grupo_nome?: string | null;
  grupo_cor?: string | null;
  grupo_icone?: string | null;
  snmp_enabled?: number;
  snmp_version?: string | null;
  snmp_community?: string | null;
  snmp_port?: number | null;
  created_at: string;
  updated_at: string;
  monitoring_status?: AssetStatus | null;
  last_ping_ms?: number | null;
}

export function mapInventoryRow(row: RawInventoryRow): InventoryAsset {
  const grupo =
    row.grupo_id && row.grupo_nome
      ? {
          id: row.grupo_id,
          nome: row.grupo_nome,
          cor: row.grupo_cor || '#0284c7',
          icone: row.grupo_icone || 'layers',
        }
      : null;

  const monitoringMode = resolveMonitoringMode({
    monitoring_mode: row.monitoring_mode,
    snmp_enabled: row.snmp_enabled,
    asset_type: row.asset_type,
  });

  return {
    id: row.id,
    nome: row.nome,
    ip_address: row.ip_address,
    mac_address: row.mac_address.toUpperCase(),
    fabricante: row.fabricante,
    modelo: row.modelo,
    localizacao: row.localizacao,
    firmware: row.firmware ?? null,
    asset_type: row.asset_type,
    monitoring_mode: monitoringMode,
    status_monitoramento: Boolean(row.status_monitoramento),
    ultima_verificacao: row.ultima_verificacao,
    network_asset_id: row.network_asset_id ?? null,
    grupo_id: row.grupo_id ?? null,
    grupo,
    snmp_enabled: monitoringMode === 'SNMP_PING' || Boolean(row.snmp_enabled),
    snmp_version: row.snmp_version === '1' ? '1' : '2c',
    snmp_community: (row.snmp_community ?? '').trim() || 'public',
    snmp_port:
      row.snmp_port && Number.isInteger(row.snmp_port) && row.snmp_port >= 1 && row.snmp_port <= 65535
        ? row.snmp_port
        : 161,
    monitoring_status: row.monitoring_status ?? null,
    last_ping_ms: row.last_ping_ms ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface RawAssetFailureLogRow {
  id: number;
  ativo_id: number;
  ativo_nome: string;
  ativo_ip: string;
  resolved_name?: string | null;
  resolved_ip?: string | null;
  grupo_id?: number | null;
  grupo_nome?: string | null;
  grupo_cor?: string | null;
  grupo_icone?: string | null;
  tipo_monitoramento: MonitoringMode;
  tipo_evento: FailureEventType;
  mensagem_erro: string;
  inicio_falha: string;
  fim_falha: string | null;
  data_retorno?: string | null;
  duracao_segundos: number | null;
  status_incidente?: string | null;
}

export function listAssetFailureLogs(params?: {
  ativoId?: number;
  grupoId?: string;
  tipoMonitoramento?: string;
  tipoEvento?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}): AssetFailureLogListResponse {
  const conditions: string[] = [];
  const values: Array<string | number> = [];

  if (params?.ativoId && Number.isInteger(params.ativoId) && params.ativoId > 0) {
    conditions.push('f.ativo_id = ?');
    values.push(params.ativoId);
  }

  if (params?.grupoId && params.grupoId !== 'todos') {
    if (params.grupoId === 'sem_grupo' || params.grupoId === 'none') {
      conditions.push('na.grupo_id IS NULL');
    } else {
      const gId = Number(params.grupoId);
      if (Number.isInteger(gId) && gId > 0) {
        conditions.push('na.grupo_id = ?');
        values.push(gId);
      }
    }
  }

  if (
    params?.tipoMonitoramento &&
    ['CLIENTE_PING', 'SNMP_PING', 'SOMENTE_PING'].includes(params.tipoMonitoramento)
  ) {
    conditions.push('f.tipo_monitoramento = ?');
    values.push(params.tipoMonitoramento);
  }

  if (
    params?.tipoEvento &&
    ['QUEDA', 'FALHA_SNMP', 'FALHA_CLIENTE', 'TIMEOUT', 'RECUPERACAO'].includes(params.tipoEvento)
  ) {
    conditions.push('f.tipo_evento = ?');
    values.push(params.tipoEvento);
  }

  if (params?.status === 'abertas') {
    conditions.push('COALESCE(f.data_retorno, f.fim_falha) IS NULL');
  } else if (params?.status === 'resolvidas') {
    conditions.push('COALESCE(f.data_retorno, f.fim_falha) IS NOT NULL');
  }

  if (params?.startDate && params.startDate.trim()) {
    const startVal = params.startDate.trim();
    conditions.push('f.inicio_falha >= ?');
    values.push(startVal.length === 10 ? `${startVal}T00:00:00.000Z` : startVal);
  }

  if (params?.endDate && params.endDate.trim()) {
    const endVal = params.endDate.trim();
    conditions.push('f.inicio_falha <= ?');
    values.push(endVal.length === 10 ? `${endVal}T23:59:59.999Z` : endVal);
  }

  if (params?.search && params.search.trim()) {
    const q = `%${params.search.trim().toLowerCase()}%`;
    conditions.push(
      '(lower(COALESCE(NULLIF(f.ativo_nome, \'\'), na.name, \'\')) LIKE ? OR lower(COALESCE(NULLIF(f.ativo_ip, \'\'), na.ip_address, \'\')) LIKE ? OR lower(f.mensagem_erro) LIKE ? OR lower(COALESCE(g.nome, \'\')) LIKE ?)',
    );
    values.push(q, q, q, q);
  }

  const joinClause = `
    FROM logs_falhas_ativos f
    LEFT JOIN network_assets na ON na.id = f.ativo_id
    LEFT JOIN grupos_ativos g ON g.id = na.grupo_id
  `;
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const pageSize = Math.min(100, Math.max(5, Number(params?.pageSize ?? 20) || 20));
  const requestedPage = Math.max(1, Number(params?.page ?? 1) || 1);

  const countRow = db
    .prepare(`SELECT COUNT(*) as total ${joinClause} ${whereClause}`)
    .get(...values) as { total: number };
  const total = Number(countRow?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const rows = db
    .prepare(
      `SELECT f.*,
              na.name AS resolved_name,
              na.ip_address AS resolved_ip,
              na.grupo_id AS grupo_id,
              g.nome AS grupo_nome,
              g.cor AS grupo_cor,
              g.icone AS grupo_icone
       ${joinClause}
       ${whereClause}
       ORDER BY f.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...values, pageSize, offset) as RawAssetFailureLogRow[];

  const logs: AssetFailureLog[] = rows.map((row) => {
    const resolvedReturn = row.data_retorno ?? row.fim_falha ?? null;
    const statusIncidente =
      row.status_incidente === 'EM_ANDAMENTO' || row.status_incidente === 'RESOLVIDO'
        ? row.status_incidente
        : resolvedReturn === null
          ? 'EM_ANDAMENTO'
          : 'RESOLVIDO';
    return {
      id: row.id,
      ativo_id: row.ativo_id,
      ativo_nome: row.ativo_nome || row.resolved_name || `Ativo #${row.ativo_id}`,
      ativo_ip: row.ativo_ip || row.resolved_ip || '—',
      grupo_id: row.grupo_id ?? null,
      grupo:
        row.grupo_id && row.grupo_nome
          ? {
              id: row.grupo_id,
              nome: row.grupo_nome,
              cor: row.grupo_cor || '#0284c7',
              icone: row.grupo_icone || 'layers',
            }
          : null,
      tipo_monitoramento: row.tipo_monitoramento,
      tipo_evento: row.tipo_evento,
      mensagem_erro: row.mensagem_erro,
      inicio_falha: row.inicio_falha,
      fim_falha: resolvedReturn,
      data_retorno: resolvedReturn,
      duracao_segundos: row.duracao_segundos ?? null,
      status_incidente: statusIncidente,
    };
  });

  return { logs, total, page, pageSize, totalPages };
}

export interface RawScanFavoriteRow {
  id: number;
  nome: string;
  tipo: ScanFavoriteType;
  cidr: string | null;
  ip_inicial: string | null;
  ip_final: string | null;
  descricao: string;
  created_at: string;
  updated_at: string;
}

export function mapScanFavoriteRow(row: RawScanFavoriteRow): ScanFavoriteRange {
  return {
    id: row.id,
    nome: row.nome,
    tipo: row.tipo,
    cidr: row.cidr ?? null,
    ip_inicial: row.ip_inicial ?? null,
    ip_final: row.ip_final ?? null,
    descricao: row.descricao ?? '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listAllEmailOutbox(includeRecovery: boolean): EmailOutboxItem[] {
  if (includeRecovery) {
    return db
      .prepare('SELECT * FROM email_outbox ORDER BY id DESC LIMIT 100')
      .all() as EmailOutboxItem[];
  }
  return db
    .prepare(
      "SELECT * FROM email_outbox WHERE category = 'alerta_ativo' ORDER BY id DESC LIMIT 100",
    )
    .all() as EmailOutboxItem[];
}
