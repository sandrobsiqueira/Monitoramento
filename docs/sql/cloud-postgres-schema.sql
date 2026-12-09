-- ============================================================================
-- NetPulse Cloud 2.0 — Schema de Referência para PostgreSQL (Produção em Escala)
-- Compatível 1:1 com a interface CloudRepository (src/server/cloud/cloudRepository.ts)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS cloud_clients (
  id BIGSERIAL PRIMARY KEY,
  client_uid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  nome TEXT NOT NULL,
  documento_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'inativo', 'suspenso')),
  observacoes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_clients_nome_ci ON cloud_clients (LOWER(nome));

CREATE TABLE IF NOT EXISTS cloud_user_clients (
  user_id BIGINT NOT NULL,
  client_id BIGINT NOT NULL REFERENCES cloud_clients(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, client_id)
);

CREATE TABLE IF NOT EXISTS cloud_installations (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES cloud_clients(id) ON DELETE CASCADE,
  installation_uid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  nome TEXT NOT NULL,
  agent_id TEXT NOT NULL UNIQUE,
  agent_version TEXT NOT NULL DEFAULT '2.0.0',
  hostname TEXT NOT NULL DEFAULT '',
  os_info TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('pendente', 'online', 'offline', 'revogada')),
  activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_contact_at TIMESTAMPTZ,
  last_source_ip INET,
  revoked_at TIMESTAMPTZ,
  tunnel_provider TEXT NOT NULL DEFAULT 'none' CHECK (tunnel_provider IN ('none', 'wireguard', 'tailscale', 'zerotier')),
  tunnel_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cloud_installations_client ON cloud_installations (client_id);

CREATE TABLE IF NOT EXISTS cloud_activation_codes (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES cloud_clients(id) ON DELETE CASCADE,
  installation_name TEXT NOT NULL DEFAULT '',
  code_prefix TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by_installation_id BIGINT REFERENCES cloud_installations(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  created_by_user_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cloud_codes_client ON cloud_activation_codes (client_id);

CREATE TABLE IF NOT EXISTS cloud_agent_credentials (
  id BIGSERIAL PRIMARY KEY,
  installation_id BIGINT NOT NULL REFERENCES cloud_installations(id) ON DELETE CASCADE,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'rotacionada', 'revogada')),
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_cloud_creds_inst_status ON cloud_agent_credentials (installation_id, status);

CREATE TABLE IF NOT EXISTS cloud_remote_assets (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES cloud_clients(id) ON DELETE CASCADE,
  installation_id BIGINT NOT NULL REFERENCES cloud_installations(id) ON DELETE CASCADE,
  asset_uid TEXT NOT NULL,
  mac_address TEXT,
  name TEXT NOT NULL,
  asset_type TEXT NOT NULL DEFAULT 'servidor' CHECK (asset_type IN ('servidor', 'switch', 'periferico')),
  ip_address TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  fabricante TEXT NOT NULL DEFAULT '',
  modelo TEXT NOT NULL DEFAULT '',
  firmware TEXT,
  grupo_nome TEXT,
  grupo_cor TEXT,
  grupo_icone TEXT,
  status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'alerta', 'offline')),
  monitoring_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_ping_ms DOUBLE PRECISION,
  packet_loss_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  cpu_usage DOUBLE PRECISION,
  memory_usage DOUBLE PRECISION,
  temperature_c DOUBLE PRECISION,
  network_rx_mbps DOUBLE PRECISION,
  network_tx_mbps DOUBLE PRECISION,
  uptime_sec BIGINT,
  snmp_status TEXT NOT NULL DEFAULT 'inativo' CHECK (snmp_status IN ('inativo', 'ok', 'erro')),
  snmp_sys_descr TEXT,
  telemetry_source TEXT NOT NULL DEFAULT 'ping' CHECK (telemetry_source IN ('snmp', 'local', 'agente', 'ping')),
  last_checked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (installation_id, asset_uid)
);
CREATE INDEX IF NOT EXISTS idx_cloud_assets_client ON cloud_remote_assets (client_id);
CREATE INDEX IF NOT EXISTS idx_cloud_assets_inst_mac ON cloud_remote_assets (installation_id, mac_address);

-- Em ambientes de alto volume, particionar por RANGE (collected_at_utc) mensalmente
CREATE TABLE IF NOT EXISTS cloud_remote_telemetry (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES cloud_clients(id) ON DELETE CASCADE,
  installation_id BIGINT NOT NULL REFERENCES cloud_installations(id) ON DELETE CASCADE,
  remote_asset_id BIGINT NOT NULL REFERENCES cloud_remote_assets(id) ON DELETE CASCADE,
  collected_at_utc TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'online',
  ping_ms DOUBLE PRECISION,
  packet_loss_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  cpu_usage DOUBLE PRECISION,
  memory_usage DOUBLE PRECISION,
  temperature_c DOUBLE PRECISION,
  network_rx_mbps DOUBLE PRECISION,
  network_tx_mbps DOUBLE PRECISION,
  uptime_sec BIGINT
);
CREATE INDEX IF NOT EXISTS idx_cloud_telem_asset_time ON cloud_remote_telemetry (remote_asset_id, collected_at_utc DESC);

CREATE TABLE IF NOT EXISTS cloud_remote_incidents (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES cloud_clients(id) ON DELETE CASCADE,
  installation_id BIGINT NOT NULL REFERENCES cloud_installations(id) ON DELETE CASCADE,
  remote_asset_id BIGINT REFERENCES cloud_remote_assets(id) ON DELETE SET NULL,
  event_uid TEXT NOT NULL,
  asset_uid TEXT NOT NULL,
  asset_name TEXT NOT NULL,
  asset_type TEXT NOT NULL DEFAULT 'servidor',
  ip_address TEXT NOT NULL,
  mac_address TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('ping_loss', 'recovery', 'threshold_alert', 'manual_test')),
  severity TEXT NOT NULL CHECK (severity IN ('critico', 'alerta', 'info')),
  lost_at_utc TIMESTAMPTZ NOT NULL,
  recovered_at_utc TIMESTAMPTZ,
  duration_sec INTEGER,
  details TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (installation_id, event_uid)
);
CREATE INDEX IF NOT EXISTS idx_cloud_incidents_client_time ON cloud_remote_incidents (client_id, lost_at_utc DESC);

CREATE TABLE IF NOT EXISTS cloud_sync_receipts (
  installation_id BIGINT NOT NULL REFERENCES cloud_installations(id) ON DELETE CASCADE,
  event_uid TEXT NOT NULL,
  received_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (installation_id, event_uid)
);
