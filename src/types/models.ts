export type UserRole = 'admin' | 'operador' | 'monitoramento';

export type AssetType = 'servidor' | 'switch' | 'periferico';

export type AlertMode = 'tela' | 'email' | 'ambos';

export type AssetStatus = 'online' | 'alerta' | 'offline';

export type SnmpVersion = '1' | '2c';

export type SnmpRuntimeStatus = 'inativo' | 'ok' | 'erro';

export type TelemetrySource = 'snmp' | 'local' | 'agente' | 'ping';

export interface UserRecord {
  id: number;
  login_id: string;
  full_name: string;
  email: string;
  department: string;
  role: UserRole;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface AssetGroupSummary {
  id: number;
  nome: string;
  cor: string;
  icone: string;
}

export interface AssetGroup {
  id: number;
  nome: string;
  descricao: string;
  cor: string;
  icone: string;
  ativos_count: number;
  created_at: string;
  updated_at: string;
}

export interface AssetGroupPayload {
  nome: string;
  descricao?: string;
  cor?: string;
  icone?: string;
}

export type AuditAction = 'CREATE' | 'UPDATE' | 'DELETE';

export interface AuditLogRecord {
  id: number;
  usuario_id: number | null;
  usuario_nome: string;
  entidade: string;
  entidade_id: number;
  acao: AuditAction;
  dados_anteriores: Record<string, unknown> | null;
  dados_novos: Record<string, unknown> | null;
  ip_origem: string | null;
  created_at: string;
}

export interface AuditLogListResponse {
  logs: AuditLogRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface NetworkAsset {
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
  monitoring_enabled: boolean;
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
  disk_free_gb?: number | null;
  disk_temperature_c?: number | null;
  disk_status?: 'ok' | 'alerta' | 'critico' | null;
  disk_volumes?: AssetDiskVolume[];
  packet_loss_pct: number;
  downtime_started_at: string | null;
  last_checked_at: string | null;
  created_at: string;
  simulated_fault?: boolean;
  mac_address?: string | null;
  grupo_id?: number | null;
  grupo?: AssetGroupSummary | null;
  snmp_enabled?: boolean;
  snmp_version?: SnmpVersion;
  snmp_community?: string;
  snmp_community_configured?: boolean;
  snmp_port?: number;
  snmp_status?: SnmpRuntimeStatus;
  snmp_sys_descr?: string | null;
  snmp_uptime_sec?: number | null;
  snmp_error?: string | null;
  telemetry_source?: TelemetrySource;
  asset_uid?: string;
}

export interface SnmpTestPayload {
  asset_id?: number;
  ip_address: string;
  snmp_version: SnmpVersion;
  snmp_community?: string;
  snmp_port: number;
}

export interface SnmpTestResponse {
  ok: boolean;
  sys_name?: string | null;
  sys_descr?: string | null;
  uptime_sec?: number | null;
  cpu_usage?: number | null;
  memory_usage?: number | null;
  temperature_c?: number | null;
  network_rx_mbps?: number | null;
  network_tx_mbps?: number | null;
  error?: string;
}

export interface AssetDiskVolume {
  name: string;
  used_pct: number | null;
  used_gb: number | null;
  total_gb: number | null;
  free_gb: number | null;
  temperature_c: number | null;
  health_pct?: number | null;
}

export interface TelemetryPoint {
  timestamp: string;
  label: string;
  ping_ms: number | null;
  cpu_usage: number | null;
  memory_usage: number | null;
  disk_usage_pct?: number | null;
  temperature_c: number | null;
  network_rx_mbps: number | null;
  network_tx_mbps: number | null;
  status: AssetStatus;
}

export interface IncidentLog {
  id: number;
  asset_id: number;
  asset_name: string;
  asset_type: AssetType;
  ip_address: string;
  event_type: 'ping_loss' | 'recovery' | 'threshold_alert' | 'manual_test';
  severity: 'critico' | 'alerta' | 'info';
  lost_at: string;
  recovered_at: string | null;
  duration_sec: number | null;
  alert_channel: AlertMode;
  email_sent: boolean;
  details: string;
}

export interface EmailOutboxItem {
  id: number;
  recipient: string;
  subject: string;
  body: string;
  category: 'alerta_ativo' | 'recuperacao_senha';
  delivery_status: 'enviado_smtp' | 'caixa_local';
  error_message?: string;
  created_at: string;
}

export type SmtpSecurityMode = 'TLS' | 'SSL' | 'NONE';

export interface SmtpSettingsPublic {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  seguranca: SmtpSecurityMode;
  user: string;
  has_pass: boolean;
  remetente_nome: string;
  from_email: string;
  reject_unauthorized: boolean;
  source: 'database' | 'env' | 'none';
  configured: boolean;
  updated_at: string | null;
}

export interface SmtpSettingsUpdatePayload {
  enabled: boolean;
  host: string;
  port: number;
  secure?: boolean;
  seguranca?: SmtpSecurityMode;
  user: string;
  pass?: string;
  clear_pass?: boolean;
  remetente_nome?: string;
  from_email: string;
  reject_unauthorized: boolean;
}

export interface SystemSmtpConfigResponse {
  ativo: boolean;
  host: string;
  porta: number;
  seguranca: SmtpSecurityMode;
  usuario: string;
  senha_configurada: boolean;
  remetente_nome: string;
  remetente_email: string;
  reject_unauthorized: boolean;
  configured: boolean;
  source: 'database' | 'env' | 'none';
  updated_at: string | null;
}

export interface SystemSmtpUpdatePayload {
  ativo: boolean;
  host: string;
  porta: number;
  seguranca: SmtpSecurityMode;
  usuario: string;
  senha?: string;
  limpar_senha?: boolean;
  remetente_nome: string;
  remetente_email: string;
  reject_unauthorized?: boolean;
}

export interface SystemSmtpTestPayload extends Partial<SystemSmtpUpdatePayload> {
  email_destino: string;
}

export interface SystemSmtpTestResponse {
  ok: boolean;
  message?: string;
  error?: string;
  delivery_status: 'enviado_smtp' | 'caixa_local';
  outbox_id: number;
  host?: string;
  porta?: number;
  sent_at?: string;
}

export interface ActiveScreenAlert {
  id: string;
  asset_id: number;
  asset_name: string;
  asset_type: AssetType;
  ip_address: string;
  severity: 'critico' | 'alerta';
  alert_mode: AlertMode;
  message: string;
  started_at: string;
}

export interface AuthStatusResponse {
  needsAdminSetup: boolean;
  smtpConfigured: boolean;
  runtimeMode?: NetPulseRuntimeMode;
  cloudEnabled?: boolean;
  localMonitoringEnabled?: boolean;
  clientAgentMode?: boolean;
}

export interface AuthSessionResponse {
  token: string;
  user: UserRecord;
}

export interface MonitoringSnapshotResponse {
  assets: NetworkAsset[];
  activeAlerts: ActiveScreenAlert[];
  engineRunning: boolean;
  serverTime: string;
  hostStorage?: HostStorageSummary[];
  hostStorageHostname?: string;
  summary: {
    total: number;
    online: number;
    alerta: number;
    offline: number;
    servidores: number;
    switches: number;
    perifericos: number;
  };
}

export interface InventoryAsset {
  id: number;
  nome: string;
  ip_address: string;
  mac_address: string;
  fabricante: string;
  modelo: string;
  localizacao: string;
  firmware: string | null;
  asset_type: AssetType;
  status_monitoramento: boolean;
  ultima_verificacao: string;
  network_asset_id: number | null;
  grupo_id: number | null;
  grupo: AssetGroupSummary | null;
  monitoring_status?: AssetStatus | null;
  last_ping_ms?: number | null;
  created_at: string;
  updated_at: string;
}

export interface InventoryAssetPayload {
  nome: string;
  ip_address: string;
  mac_address: string;
  fabricante: string;
  modelo?: string;
  localizacao: string;
  firmware?: string | null;
  asset_type?: AssetType;
  status_monitoramento: boolean;
  grupo_id?: number | null;
}

export type DiscoverySyncStatus = 'pendente' | 'cadastrado' | 'ip_atualizado';

export interface DiscoveredDevice {
  ip_address: string;
  mac_address: string;
  fabricante: string;
  hostname: string | null;
  modelo: string | null;
  firmware: string | null;
  suggested_name: string;
  suggested_asset_type: AssetType;
  sync_status: DiscoverySyncStatus;
  previous_ip: string | null;
  inventory_asset_id: number | null;
  inventory_asset?: InventoryAsset | null;
  is_local_host: boolean;
  discovered_at: string;
}

export interface LocalSubnetOption {
  interface_name: string;
  ip_address: string;
  netmask: string;
  cidr: string;
}

export interface ArpScanResult {
  subnet: string;
  scanned_at: string;
  duration_ms: number;
  interrupted?: boolean;
  scan_note?: string;
  summary: {
    total_found: number;
    pendentes: number;
    cadastrados: number;
    ips_atualizados: number;
  };
  devices: DiscoveredDevice[];
}

// ============================================================
// NETPULSE 2.0 — CLOUD MULTI-TENANT & AGENTE DE SINCRONIZAÇÃO
// ============================================================

export type NetPulseRuntimeMode = 'local' | 'cloud' | 'hybrid' | 'agent';

export type AgentSyncStatus =
  | 'sincronizado'
  | 'sincronizando'
  | 'sem_conexao'
  | 'falha_autenticacao'
  | 'dados_pendentes'
  | 'desativado';

export type CloudClientStatus = 'ativo' | 'inativo' | 'suspenso';

export type CloudInstallationStatus = 'pendente' | 'online' | 'offline' | 'revogada';

export type TunnelProvider = 'none' | 'wireguard' | 'tailscale' | 'zerotier';

export interface CloudClient {
  id: number;
  client_uid: string;
  nome: string;
  documento_ref: string;
  status: CloudClientStatus;
  observacoes: string;
  installations_count: number;
  online_installations_count: number;
  assets_count: number;
  offline_assets_count: number;
  created_at: string;
  updated_at: string;
}

export interface CloudClientPayload {
  nome: string;
  documento_ref?: string;
  status?: CloudClientStatus;
  observacoes?: string;
}

export interface CloudActivationCode {
  id: number;
  client_id: number;
  client_name?: string;
  installation_name: string;
  code_prefix: string;
  expires_at: string;
  used_at: string | null;
  used_by_installation_id: number | null;
  revoked_at: string | null;
  status: 'ativo' | 'usado' | 'expirado' | 'revogado';
  created_at: string;
}

export interface CloudActivationCodeCreatedResponse {
  activation_code: string; // Exibido apenas 1 vez na criação
  record: CloudActivationCode;
}

export interface CloudInstallation {
  id: number;
  client_id: number;
  client_name: string;
  installation_uid: string;
  nome: string;
  agent_id: string;
  agent_version: string;
  hostname: string;
  os_info: string;
  status: CloudInstallationStatus;
  activated_at: string;
  last_contact_at: string | null;
  last_source_ip: string | null;
  revoked_at: string | null;
  tunnel_provider: TunnelProvider;
  assets_count: number;
  online_assets_count: number;
  offline_assets_count: number;
  has_hardware_telemetry?: boolean;
  hardware_updated_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CloudRemoteAsset {
  id: number;
  client_id: number;
  client_name: string;
  installation_id: number;
  installation_name: string;
  installation_uid: string;
  asset_uid: string;
  mac_address: string | null;
  name: string;
  asset_type: AssetType;
  ip_address: string;
  location: string;
  fabricante: string;
  modelo: string;
  firmware: string | null;
  grupo_nome: string | null;
  grupo_cor: string | null;
  grupo_icone: string | null;
  status: AssetStatus;
  monitoring_enabled: boolean;
  last_ping_ms: number | null;
  packet_loss_pct: number;
  cpu_usage: number | null;
  memory_usage: number | null;
  temperature_c: number | null;
  network_rx_mbps: number | null;
  network_tx_mbps: number | null;
  uptime_sec: number | null;
  snmp_status: SnmpRuntimeStatus;
  snmp_sys_descr: string | null;
  telemetry_source: TelemetrySource;
  last_checked_at: string | null;
  updated_at: string;
}

export interface CloudRemoteTelemetryPoint {
  id: number;
  collected_at_utc: string;
  status: AssetStatus;
  ping_ms: number | null;
  packet_loss_pct: number;
  cpu_usage: number | null;
  memory_usage: number | null;
  temperature_c: number | null;
  network_rx_mbps: number | null;
  network_tx_mbps: number | null;
  uptime_sec: number | null;
}

export interface CloudRemoteIncident {
  id: number;
  client_id: number;
  client_name: string;
  installation_id: number;
  installation_name: string;
  remote_asset_id: number | null;
  event_uid: string;
  asset_uid: string;
  asset_name: string;
  asset_type: AssetType;
  ip_address: string;
  mac_address: string | null;
  event_type: 'ping_loss' | 'recovery' | 'threshold_alert' | 'manual_test';
  severity: 'critico' | 'alerta' | 'info';
  lost_at_utc: string;
  recovered_at_utc: string | null;
  duration_sec: number | null;
  details: string;
  created_at: string;
}

export interface CloudOverviewResponse {
  summary: {
    clients_total: number;
    clients_active: number;
    installations_total: number;
    installations_online: number;
    installations_offline: number;
    installations_revoked: number;
    remote_assets_total: number;
    remote_assets_online: number;
    remote_assets_alerta: number;
    remote_assets_offline: number;
    open_incidents_24h: number;
  };
  clients: CloudClient[];
  server_time_utc: string;
}

export interface LocalSyncHistoryItem {
  id: number;
  started_at: string;
  finished_at: string;
  events_sent: number;
  events_acked: number;
  status: string;
  error_message: string;
  duration_ms: number;
}

export interface LocalAgentStatusResponse {
  enabled: boolean;
  configured: boolean;
  sync_status: AgentSyncStatus;
  cloud_url: string;
  installation_uid: string | null;
  installation_name: string;
  client_name: string;
  agent_id: string | null;
  agent_version: string;
  sync_interval_sec: number;
  heartbeat_interval_sec: number;
  activated_at: string | null;
  last_sync_at: string | null;
  last_error: string;
  queue_pending_count: number;
  queue_dead_letter_count: number;
  tunnel_provider: TunnelProvider;
  recent_history: LocalSyncHistoryItem[];
}

// ============================================================
// TELEMETRIA COMPLETA DE HARDWARE DO HOST (LibreHardwareMonitor)
// ============================================================

export type HardwareTelemetrySource =
  | 'librehardwaremonitor_lib'
  | 'librehardwaremonitor_http'
  | 'windows_cim'
  | 'linux_native';

export interface HostHardwareSensor {
  hardware_name: string;
  hardware_type: string;
  name: string;
  sensor_type: string;
  identifier: string;
  value: number | null;
  min: number | null;
  max: number | null;
  unit: string;
}

export interface HostCpuSummary {
  name: string;
  cores: number;
  load_pct: number | null;
  temperature_c: number | null;
  clock_mhz: number | null;
  power_w: number | null;
  voltage_v: number | null;
  core_loads: Array<{ name: string; value: number }>;
}

export interface HostMemorySummary {
  total_gb: number;
  used_gb: number;
  available_gb: number;
  used_pct: number;
  virtual_used_gb: number | null;
  virtual_total_gb: number | null;
}

export interface HostGpuSummary {
  name: string;
  hardware_type: string;
  load_pct: number | null;
  temperature_c: number | null;
  memory_used_mb: number | null;
  memory_total_mb: number | null;
  core_clock_mhz: number | null;
  memory_clock_mhz: number | null;
  power_w: number | null;
  fan_rpm: number | null;
  fan_pct: number | null;
}

export interface HostStorageSummary {
  name: string;
  mount: string;
  total_gb: number | null;
  used_gb: number | null;
  free_gb: number | null;
  used_pct: number | null;
  temperature_c: number | null;
  health_pct: number | null;
  read_mb_s: number | null;
  write_mb_s: number | null;
}

export interface HostMotherboardSummary {
  name: string;
  manufacturer: string;
  temperatures: Array<{ name: string; value: number }>;
  fans: Array<{ name: string; value: number }>;
  voltages: Array<{ name: string; value: number }>;
}

export interface HostNetworkAdapterSummary {
  name: string;
  ip_address: string | null;
  mac_address: string | null;
  rx_mbps: number | null;
  tx_mbps: number | null;
  link_mbps: number | null;
}

export interface HostBatterySummary {
  present: boolean;
  charge_pct: number | null;
  status: string;
  voltage_v: number | null;
  power_w: number | null;
}

export interface HostHardwareSnapshot {
  source: HardwareTelemetrySource;
  lhm_version: string | null;
  is_admin: boolean;
  collected_at_utc: string;
  hostname: string;
  os_platform: string;
  os_release: string;
  arch: string;
  uptime_sec: number;
  cpu: HostCpuSummary;
  memory: HostMemorySummary;
  gpus: HostGpuSummary[];
  storage: HostStorageSummary[];
  motherboard: HostMotherboardSummary;
  networks: HostNetworkAdapterSummary[];
  battery: HostBatterySummary | null;
  sensor_count: number;
  sensors: HostHardwareSensor[];
}

export interface HostHardwareHistoryPoint {
  timestamp: string;
  label: string;
  cpu_load_pct: number | null;
  memory_used_pct: number | null;
  cpu_temp_c: number | null;
  gpu_load_pct: number | null;
  gpu_temp_c: number | null;
  net_rx_mbps: number | null;
  net_tx_mbps: number | null;
}

export interface HostHardwareResponse {
  snapshot: HostHardwareSnapshot;
  history: HostHardwareHistoryPoint[];
}


