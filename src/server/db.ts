import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AlertMode,
  AssetGroup,
  AssetStatus,
  AssetType,
  EmailOutboxItem,
  IncidentLog,
  InventoryAsset,
  NetworkAsset,
  UserRecord,
  UserRole,
} from '../types/models';
import { decryptSecret, encryptSecret } from './cryptoSecrets';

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

    CREATE INDEX IF NOT EXISTS idx_inventory_assets_mac ON inventory_assets(mac_address);
    CREATE INDEX IF NOT EXISTS idx_inventory_assets_ip ON inventory_assets(ip_address);
    CREATE INDEX IF NOT EXISTS idx_auditoria_entidade ON auditoria_logs(entidade);
    CREATE INDEX IF NOT EXISTS idx_auditoria_acao ON auditoria_logs(acao);
    CREATE INDEX IF NOT EXISTS idx_auditoria_created ON auditoria_logs(created_at);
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
  db.exec('CREATE INDEX IF NOT EXISTS idx_network_assets_grupo ON network_assets(grupo_id)');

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

  // ============================================================
  // NETPULSE 2.0 — MIGRAÇÕES VERSIONADAS NÃO-DESTRUTIVAS
  // ============================================================
  applyNetPulse2Migrations();

  seedDefaultGroupsIfEmpty();
  if (process.env.NETPULSE_SKIP_SAMPLE_SEED !== 'true') {
    seedInitialAssetsIfEmpty();
  }
}

function applyNetPulse2Migrations(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => r.version));

  const recordMigration = (version: number, name: string) => {
    db.prepare(
      'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
    ).run(version, name, new Date().toISOString());
  };

  // Migração 2001: asset_uid estável + criptografia de comunidades SNMP em repouso
  if (!applied.has(2001)) {
    const netCols = db.prepare('PRAGMA table_info(network_assets)').all() as Array<{ name: string }>;
    if (!netCols.some((c) => c.name === 'asset_uid')) {
      db.exec('ALTER TABLE network_assets ADD COLUMN asset_uid TEXT');
    }
    if (!netCols.some((c) => c.name === 'snmp_community_enc')) {
      db.exec("ALTER TABLE network_assets ADD COLUMN snmp_community_enc TEXT NOT NULL DEFAULT ''");
    }

    const invCols = db.prepare('PRAGMA table_info(inventory_assets)').all() as Array<{ name: string }>;
    if (!invCols.some((c) => c.name === 'asset_uid')) {
      db.exec('ALTER TABLE inventory_assets ADD COLUMN asset_uid TEXT');
    }

    // Backfill de asset_uid e migração de snmp_community legado para AES-256-GCM
    const netRows = db
      .prepare('SELECT id, asset_uid, snmp_community, snmp_community_enc FROM network_assets')
      .all() as Array<{
      id: number;
      asset_uid: string | null;
      snmp_community: string | null;
      snmp_community_enc: string | null;
    }>;

    const updateNet = db.prepare(
      'UPDATE network_assets SET asset_uid = ?, snmp_community = ?, snmp_community_enc = ? WHERE id = ?',
    );
    for (const row of netRows) {
      const uid = row.asset_uid && row.asset_uid.trim() ? row.asset_uid.trim() : crypto.randomUUID();
      let enc = row.snmp_community_enc?.trim() || '';
      if (!enc && row.snmp_community && row.snmp_community.trim()) {
        enc = encryptSecret(row.snmp_community.trim());
      }
      updateNet.run(uid, '', enc, row.id);
    }

    const invRows = db
      .prepare('SELECT id, asset_uid, network_asset_id FROM inventory_assets')
      .all() as Array<{ id: number; asset_uid: string | null; network_asset_id: number | null }>;

    const findNetUid = db.prepare('SELECT asset_uid FROM network_assets WHERE id = ?');
    const updateInv = db.prepare('UPDATE inventory_assets SET asset_uid = ? WHERE id = ?');
    for (const row of invRows) {
      if (row.asset_uid && row.asset_uid.trim()) continue;
      let uid: string | null = null;
      if (row.network_asset_id) {
        const linked = findNetUid.get(row.network_asset_id) as { asset_uid?: string } | undefined;
        if (linked?.asset_uid) uid = linked.asset_uid;
      }
      updateInv.run(uid || crypto.randomUUID(), row.id);
    }

    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_network_assets_uid ON network_assets(asset_uid)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_assets_uid ON inventory_assets(asset_uid)');
    recordMigration(2001, 'asset_uid_and_encrypted_snmp_community');
  }

  // Migração 2002: Tabelas locais do NetPulse Agent e fila persistente de sincronização
  if (!applied.has(2002)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_cloud_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        cloud_url TEXT NOT NULL DEFAULT '',
        installation_uid TEXT,
        installation_name TEXT NOT NULL DEFAULT '',
        client_name TEXT NOT NULL DEFAULT '',
        agent_id TEXT,
        agent_token_enc TEXT NOT NULL DEFAULT '',
        sync_interval_sec INTEGER NOT NULL DEFAULT 20,
        heartbeat_interval_sec INTEGER NOT NULL DEFAULT 30,
        sync_status TEXT NOT NULL DEFAULT 'desativado' CHECK(sync_status IN (
          'sincronizado', 'sincronizando', 'sem_conexao', 'falha_autenticacao', 'dados_pendentes', 'desativado'
        )),
        last_sync_at TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        activated_at TEXT,
        tunnel_provider TEXT NOT NULL DEFAULT 'none' CHECK(tunnel_provider IN ('none', 'wireguard', 'tailscale', 'zerotier')),
        tunnel_config_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sync_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_uid TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL CHECK(event_type IN ('heartbeat', 'assets_snapshot', 'telemetry_batch', 'incident_event')),
        payload_json TEXT NOT NULL,
        occurred_at_utc TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'acked', 'dead_letter')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        acked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sync_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        events_sent INTEGER NOT NULL DEFAULT 0,
        events_acked INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        error_message TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_sync_outbox_status_retry ON sync_outbox(status, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_sync_outbox_created ON sync_outbox(created_at);
      CREATE INDEX IF NOT EXISTS idx_sync_outbox_type ON sync_outbox(event_type, status);
    `);
    recordMigration(2002, 'local_agent_config_and_sync_outbox');
  }

  // Migração 2003: Estrutura multi-tenant NetPulse Cloud
  if (!applied.has(2003)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_clients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_uid TEXT NOT NULL UNIQUE,
        nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
        documento_ref TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ativo' CHECK(status IN ('ativo', 'inativo', 'suspenso')),
        observacoes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS cloud_user_clients (
        user_id INTEGER NOT NULL,
        client_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, client_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (client_id) REFERENCES cloud_clients(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cloud_installations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL,
        installation_uid TEXT NOT NULL UNIQUE,
        nome TEXT NOT NULL,
        agent_id TEXT NOT NULL UNIQUE,
        agent_version TEXT NOT NULL DEFAULT '2.0.0',
        hostname TEXT NOT NULL DEFAULT '',
        os_info TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'online' CHECK(status IN ('pendente', 'online', 'offline', 'revogada')),
        activated_at TEXT NOT NULL,
        last_contact_at TEXT,
        last_source_ip TEXT,
        revoked_at TEXT,
        tunnel_provider TEXT NOT NULL DEFAULT 'none' CHECK(tunnel_provider IN ('none', 'wireguard', 'tailscale', 'zerotier')),
        tunnel_config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (client_id) REFERENCES cloud_clients(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cloud_activation_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL,
        installation_name TEXT NOT NULL DEFAULT '',
        code_prefix TEXT NOT NULL,
        code_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_by_installation_id INTEGER,
        revoked_at TEXT,
        created_by_user_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (client_id) REFERENCES cloud_clients(id) ON DELETE CASCADE,
        FOREIGN KEY (used_by_installation_id) REFERENCES cloud_installations(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS cloud_agent_credentials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        installation_id INTEGER NOT NULL,
        token_prefix TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'ativa' CHECK(status IN ('ativa', 'rotacionada', 'revogada')),
        last_used_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        revoked_at TEXT,
        FOREIGN KEY (installation_id) REFERENCES cloud_installations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cloud_remote_assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL,
        installation_id INTEGER NOT NULL,
        asset_uid TEXT NOT NULL,
        mac_address TEXT,
        name TEXT NOT NULL,
        asset_type TEXT NOT NULL DEFAULT 'servidor' CHECK(asset_type IN ('servidor', 'switch', 'periferico')),
        ip_address TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        fabricante TEXT NOT NULL DEFAULT '',
        modelo TEXT NOT NULL DEFAULT '',
        firmware TEXT,
        grupo_nome TEXT,
        grupo_cor TEXT,
        grupo_icone TEXT,
        status TEXT NOT NULL DEFAULT 'online' CHECK(status IN ('online', 'alerta', 'offline')),
        monitoring_enabled INTEGER NOT NULL DEFAULT 1,
        last_ping_ms REAL,
        packet_loss_pct REAL NOT NULL DEFAULT 0,
        cpu_usage REAL,
        memory_usage REAL,
        temperature_c REAL,
        network_rx_mbps REAL,
        network_tx_mbps REAL,
        uptime_sec INTEGER,
        snmp_status TEXT NOT NULL DEFAULT 'inativo' CHECK(snmp_status IN ('inativo', 'ok', 'erro')),
        snmp_sys_descr TEXT,
        telemetry_source TEXT NOT NULL DEFAULT 'ping' CHECK(telemetry_source IN ('snmp', 'local', 'agente', 'ping')),
        last_checked_at TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (installation_id, asset_uid),
        FOREIGN KEY (client_id) REFERENCES cloud_clients(id) ON DELETE CASCADE,
        FOREIGN KEY (installation_id) REFERENCES cloud_installations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cloud_remote_telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL,
        installation_id INTEGER NOT NULL,
        remote_asset_id INTEGER NOT NULL,
        collected_at_utc TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'online',
        ping_ms REAL,
        packet_loss_pct REAL NOT NULL DEFAULT 0,
        cpu_usage REAL,
        memory_usage REAL,
        temperature_c REAL,
        network_rx_mbps REAL,
        network_tx_mbps REAL,
        uptime_sec INTEGER,
        FOREIGN KEY (client_id) REFERENCES cloud_clients(id) ON DELETE CASCADE,
        FOREIGN KEY (installation_id) REFERENCES cloud_installations(id) ON DELETE CASCADE,
        FOREIGN KEY (remote_asset_id) REFERENCES cloud_remote_assets(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cloud_remote_incidents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER NOT NULL,
        installation_id INTEGER NOT NULL,
        remote_asset_id INTEGER,
        event_uid TEXT NOT NULL,
        asset_uid TEXT NOT NULL,
        asset_name TEXT NOT NULL,
        asset_type TEXT NOT NULL DEFAULT 'servidor',
        ip_address TEXT NOT NULL,
        mac_address TEXT,
        event_type TEXT NOT NULL CHECK(event_type IN ('ping_loss', 'recovery', 'threshold_alert', 'manual_test')),
        severity TEXT NOT NULL CHECK(severity IN ('critico', 'alerta', 'info')),
        lost_at_utc TEXT NOT NULL,
        recovered_at_utc TEXT,
        duration_sec INTEGER,
        details TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (installation_id, event_uid),
        FOREIGN KEY (client_id) REFERENCES cloud_clients(id) ON DELETE CASCADE,
        FOREIGN KEY (installation_id) REFERENCES cloud_installations(id) ON DELETE CASCADE,
        FOREIGN KEY (remote_asset_id) REFERENCES cloud_remote_assets(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS cloud_sync_receipts (
        installation_id INTEGER NOT NULL,
        event_uid TEXT NOT NULL,
        received_at_utc TEXT NOT NULL,
        PRIMARY KEY (installation_id, event_uid),
        FOREIGN KEY (installation_id) REFERENCES cloud_installations(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_cloud_installations_client ON cloud_installations(client_id);
      CREATE INDEX IF NOT EXISTS idx_cloud_codes_client ON cloud_activation_codes(client_id);
      CREATE INDEX IF NOT EXISTS idx_cloud_creds_inst ON cloud_agent_credentials(installation_id, status);
      CREATE INDEX IF NOT EXISTS idx_cloud_assets_client ON cloud_remote_assets(client_id);
      CREATE INDEX IF NOT EXISTS idx_cloud_assets_inst_mac ON cloud_remote_assets(installation_id, mac_address);
      CREATE INDEX IF NOT EXISTS idx_cloud_telem_asset_time ON cloud_remote_telemetry(remote_asset_id, collected_at_utc DESC);
      CREATE INDEX IF NOT EXISTS idx_cloud_incidents_client_time ON cloud_remote_incidents(client_id, lost_at_utc DESC);
    `);
    recordMigration(2003, 'cloud_multi_tenant_schema');
  }

  // Migração 2004: Armazenamento da telemetria completa de hardware (LibreHardwareMonitor) por instalação
  if (!applied.has(2004)) {
    const instCols = db
      .prepare('PRAGMA table_info(cloud_installations)')
      .all() as Array<{ name: string }>;
    if (!instCols.some((c) => c.name === 'hardware_json')) {
      db.exec('ALTER TABLE cloud_installations ADD COLUMN hardware_json TEXT');
    }
    if (!instCols.some((c) => c.name === 'hardware_updated_at')) {
      db.exec('ALTER TABLE cloud_installations ADD COLUMN hardware_updated_at TEXT');
    }
    recordMigration(2004, 'cloud_installation_hardware_telemetry');
  }

  // Migração 2005: Métricas persistidas de HD / Armazenamento em network_assets
  if (!applied.has(2005)) {
    const netCols = db.prepare('PRAGMA table_info(network_assets)').all() as Array<{ name: string }>;
    if (!netCols.some((c) => c.name === 'disk_usage_pct')) {
      db.exec('ALTER TABLE network_assets ADD COLUMN disk_usage_pct REAL');
    }
    if (!netCols.some((c) => c.name === 'disk_used_gb')) {
      db.exec('ALTER TABLE network_assets ADD COLUMN disk_used_gb REAL');
    }
    if (!netCols.some((c) => c.name === 'disk_total_gb')) {
      db.exec('ALTER TABLE network_assets ADD COLUMN disk_total_gb REAL');
    }
    recordMigration(2005, 'network_assets_disk_metrics');
  }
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
  const row = db.prepare('SELECT COUNT(*) as count FROM network_assets').get() as { count: number };
  if (row.count > 0) return;

  const nowIso = new Date().toISOString();
  const insertAsset = db.prepare(`
    INSERT INTO network_assets (
      asset_uid, name, asset_type, ip_address, location, alert_mode, alert_email,
      check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
      monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
      temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'online', ?, ?, ?, ?, ?, ?, 0, ?)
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
    const info = insertAsset.run(crypto.randomUUID(), ...item, nowIso);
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
  disk_usage_pct?: number | null;
  disk_used_gb?: number | null;
  disk_total_gb?: number | null;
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
  snmp_community_enc?: string | null;
  snmp_port?: number | null;
  asset_uid?: string | null;
}

/**
 * Descriptografa a community SNMP apenas para uso interno do coletor local.
 * Nunca deve ser chamada para compor respostas HTTP ou payloads de sincronização Cloud.
 */
export function resolveAssetSnmpCommunity(row: Pick<RawAssetRow, 'snmp_community' | 'snmp_community_enc'>): string {
  const encrypted = row.snmp_community_enc?.trim();
  if (encrypted) {
    const decrypted = decryptSecret(encrypted);
    if (decrypted) return decrypted;
  }
  const legacy = row.snmp_community?.trim();
  return legacy || 'public';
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
  const hasCommunity = Boolean(
    (row.snmp_community_enc && row.snmp_community_enc.trim()) ||
      (row.snmp_community && row.snmp_community.trim()),
  );

  return {
    id: row.id,
    asset_uid: row.asset_uid ?? undefined,
    name: row.name,
    asset_type: row.asset_type,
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
    disk_usage_pct: row.disk_usage_pct ?? null,
    disk_used_gb: row.disk_used_gb ?? null,
    disk_total_gb: row.disk_total_gb ?? null,
    disk_free_gb:
      row.disk_total_gb !== null &&
      row.disk_total_gb !== undefined &&
      row.disk_used_gb !== null &&
      row.disk_used_gb !== undefined
        ? Number(Math.max(0, row.disk_total_gb - row.disk_used_gb).toFixed(1))
        : null,
    disk_status:
      row.disk_usage_pct !== null && row.disk_usage_pct !== undefined
        ? row.disk_usage_pct >= 90
          ? 'critico'
          : row.disk_usage_pct >= 80
            ? 'alerta'
            : 'ok'
        : null,
    packet_loss_pct: row.packet_loss_pct,
    downtime_started_at: row.downtime_started_at,
    last_checked_at: row.last_checked_at,
    created_at: row.created_at,
    mac_address: normalizedMac,
    grupo_id: row.grupo_id ?? null,
    grupo,
    snmp_enabled: Boolean(row.snmp_enabled),
    snmp_version: row.snmp_version === '1' ? '1' : '2c',
    // Nunca expõe a community SNMP em texto puro na API pública
    snmp_community: '',
    snmp_community_configured: hasCommunity,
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
}): RawSmtpSettingsRow {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO smtp_settings (
       id, enabled, host, port, secure, seguranca, user, pass, senha_criptografada, remetente_nome, from_email, reject_unauthorized, updated_at
     ) VALUES (1, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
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
  status_monitoramento: number;
  ultima_verificacao: string;
  network_asset_id: number | null;
  grupo_id?: number | null;
  grupo_nome?: string | null;
  grupo_cor?: string | null;
  grupo_icone?: string | null;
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
    status_monitoramento: Boolean(row.status_monitoramento),
    ultima_verificacao: row.ultima_verificacao,
    network_asset_id: row.network_asset_id ?? null,
    grupo_id: row.grupo_id ?? null,
    grupo,
    monitoring_status: row.monitoring_status ?? null,
    last_ping_ms: row.last_ping_ms ?? null,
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
