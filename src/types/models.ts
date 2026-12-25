export type UserRole = 'admin' | 'operador' | 'monitoramento';

export type AssetType = 'servidor' | 'switch' | 'periferico';

export type MonitoringMode = 'CLIENTE_PING' | 'SNMP_PING' | 'SOMENTE_PING';

export type FailureEventType =
  | 'QUEDA'
  | 'FALHA_SNMP'
  | 'FALHA_CLIENTE'
  | 'TIMEOUT'
  | 'RECUPERACAO';

export type AlertMode = 'tela' | 'email' | 'ambos';

export type AssetStatus = 'online' | 'alerta' | 'offline';

export type SnmpVersion = '1' | '2c';

export type SnmpRuntimeStatus = 'inativo' | 'ok' | 'erro';

export type TelemetrySource = 'snmp' | 'local' | 'agente' | 'ping';

export interface DiskPartitionMetric {
  mount: string;
  fstype: string;
  used_bytes: number;
  free_bytes: number;
  total_bytes: number;
  percent: number;
  temp_c?: number | null;
}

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
  monitoring_mode: MonitoringMode;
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
  disk_percent?: number | null;
  disk_used_bytes?: number | null;
  disk_free_bytes?: number | null;
  disk_total_bytes?: number | null;
  disk_partitions?: DiskPartitionMetric[];
  telemetry_source_hw?: string | null;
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
  snmp_port?: number;
  snmp_status?: SnmpRuntimeStatus;
  snmp_vendor?: string | null;
  snmp_sys_descr?: string | null;
  snmp_uptime_sec?: number | null;
  snmp_error?: string | null;
  telemetry_source?: TelemetrySource;
}

export interface SnmpTestPayload {
  ip_address: string;
  snmp_version: SnmpVersion;
  snmp_community: string;
  snmp_port: number;
}

export interface SnmpTestResponse {
  ok: boolean;
  vendor?: string;
  sys_name?: string | null;
  sys_descr?: string | null;
  sys_object_id?: string | null;
  sys_location?: string | null;
  firmware?: string | null;
  uptime_sec?: number | null;
  cpu_usage?: number | null;
  memory_usage?: number | null;
  temperature_c?: number | null;
  network_rx_mbps?: number | null;
  network_tx_mbps?: number | null;
  disk_percent?: number | null;
  disk_used_bytes?: number | null;
  disk_free_bytes?: number | null;
  disk_total_bytes?: number | null;
  disk_partitions?: DiskPartitionMetric[];
  active_interfaces?: number | null;
  error?: string;
}

export type IncidentLogStatus = 'EM_ANDAMENTO' | 'RESOLVIDO';

export interface AssetFailureLog {
  id: number;
  ativo_id: number;
  ativo_nome: string;
  ativo_ip: string;
  grupo_id: number | null;
  grupo: AssetGroupSummary | null;
  tipo_monitoramento: MonitoringMode;
  tipo_evento: FailureEventType;
  mensagem_erro: string;
  inicio_falha: string;
  fim_falha: string | null;
  data_retorno: string | null;
  duracao_segundos: number | null;
  status_incidente: IncidentLogStatus;
}

export interface AssetFailureLogListResponse {
  logs: AssetFailureLog[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface TelemetryPoint {
  timestamp: string;
  label: string;
  ping_ms: number | null;
  cpu_usage: number | null;
  memory_usage: number | null;
  temperature_c: number | null;
  network_rx_mbps: number | null;
  network_tx_mbps: number | null;
  disk_percent?: number | null;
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
  notificar_normalizacao: boolean;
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
  notificar_normalizacao?: boolean;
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
  notificar_normalizacao: boolean;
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
  notificar_normalizacao?: boolean;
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
  appMode?: 'server' | 'agent';
  autoAuthEligible?: boolean;
  defaultPort?: number;
}

export interface AuthSessionResponse {
  token: string;
  user: UserRecord;
}

export interface MonitoringGroupCount {
  grupo_id: number | null;
  nome: string;
  cor: string | null;
  icone?: string | null;
  count: number;
}

export interface MonitoringSnapshotResponse {
  assets: NetworkAsset[];
  activeAlerts: ActiveScreenAlert[];
  engineRunning: boolean;
  serverTime: string;
  summary: {
    total: number;
    online: number;
    alerta: number;
    offline: number;
    servidores: number;
    switches: number;
    perifericos: number;
    byGroup?: MonitoringGroupCount[];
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
  monitoring_mode: MonitoringMode;
  status_monitoramento: boolean;
  ultima_verificacao: string;
  network_asset_id: number | null;
  grupo_id: number | null;
  grupo: AssetGroupSummary | null;
  snmp_enabled?: boolean;
  snmp_version?: SnmpVersion;
  snmp_community?: string;
  snmp_port?: number;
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
  monitoring_mode?: MonitoringMode;
  status_monitoramento: boolean;
  grupo_id?: number | null;
  snmp_enabled?: boolean;
  snmp_version?: SnmpVersion;
  snmp_community?: string;
  snmp_port?: number;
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

export type ArpScanMode = 'cidr' | 'faixa';

export type ArpScanSpeed = 'leve' | 'normal' | 'turbo';

export type ScanFavoriteType = 'CIDR' | 'FAIXA';

export interface ScanFavoriteRange {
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

export interface ScanFavoriteRangePayload {
  nome: string;
  tipo: ScanFavoriteType;
  cidr?: string | null;
  ip_inicial?: string | null;
  ip_final?: string | null;
  descricao?: string;
}

export interface ArpScanRequest {
  modo?: ArpScanMode;
  subnet?: string;
  cidr?: string;
  subrede?: string;
  mascara?: string;
  ip_inicial?: string;
  ip_final?: string;
  faixa?: string;
  velocidade?: ArpScanSpeed;
  max_workers?: number;
  coletar_banners?: boolean;
}

export interface ArpScanProgressEvent {
  verificados: number;
  total: number;
  encontrados: number;
  percentual: number;
  velocidade: ArpScanSpeed;
  max_workers: number;
  subnet?: string;
  netmask?: string | null;
}

export interface ArpScanResult {
  subnet: string;
  netmask?: string | null;
  modo?: ArpScanMode;
  velocidade?: ArpScanSpeed;
  max_workers?: number;
  ip_inicial?: string | null;
  ip_final?: string | null;
  total_targets?: number;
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

export interface BatchRegisterDeviceItem {
  ip: string;
  mac: string;
  fabricante?: string;
  nome?: string;
  modelo?: string | null;
  firmware?: string | null;
  hostname?: string | null;
}

export interface BatchRegisterAssetsPayload {
  dispositivos: BatchRegisterDeviceItem[];
  grupo_id?: number | null;
  localizacao?: string;
  tipo_monitoramento: MonitoringMode;
  snmp_config?: {
    version?: SnmpVersion;
    community?: string;
    port?: number;
  } | null;
  tipo_alerta?: AlertMode;
  alert_email?: string;
  monitoramento_ativo: boolean;
}

export interface BatchRegisterSkippedItem {
  ip: string;
  mac: string;
  nome: string;
  motivo: string;
}

export interface BatchRegisterErrorItem {
  ip: string;
  mac: string;
  nome: string;
  erro: string;
}

export interface BatchRegisterAssetsResponse {
  cadastrados: InventoryAsset[];
  ignorados: BatchRegisterSkippedItem[];
  erros: BatchRegisterErrorItem[];
  resumo: {
    total_enviados: number;
    total_cadastrados: number;
    total_ignorados: number;
    total_erros: number;
  };
}

// ---------- BACKUP E RESTAURAÇÃO DO SISTEMA ----------

export interface BackupSectionsSelection {
  usuarios: boolean;
  grupos: boolean;
  ativos: boolean;
  favoritos: boolean;
  smtp: boolean;
  logs_falhas: boolean;
}

export type BackupRestoreMode = 'mesclar' | 'substituir';

export interface BackupUserEntry {
  username: string;
  nome: string;
  email: string;
  departamento: string;
  perfil: UserRole;
  ativo: boolean;
  password_hash: string;
  created_at?: string;
}

export interface BackupGroupEntry {
  nome: string;
  descricao: string;
  cor: string;
  icone: string;
}

export interface BackupAssetEntry {
  nome: string;
  ip_address: string;
  mac_address: string | null;
  fabricante: string;
  modelo: string;
  localizacao: string;
  firmware: string | null;
  grupo_nome: string | null;
  asset_type: AssetType;
  tipo_monitoramento: MonitoringMode;
  snmp_config: {
    enabled: boolean;
    version: SnmpVersion;
    port: number;
    community: string;
  };
  alert_mode: AlertMode;
  alert_email: string;
  check_interval_sec: number;
  cpu_threshold: number;
  temp_threshold: number;
  ping_threshold_ms: number;
  monitoramento_ativo: boolean;
  em_inventario: boolean;
}

export interface BackupFavoriteEntry {
  nome: string;
  tipo: ScanFavoriteType;
  cidr: string | null;
  ip_inicial: string | null;
  ip_final: string | null;
  descricao: string;
}

export interface BackupSmtpEntry {
  ativo: boolean;
  host: string;
  porta: number;
  seguranca: SmtpSecurityMode;
  usuario: string;
  senha_criptografada: string;
  remetente_nome: string;
  remetente_email: string;
  reject_unauthorized: boolean;
}

export interface BackupFailureLogEntry {
  ativo_nome: string;
  ativo_ip: string;
  tipo_monitoramento: MonitoringMode;
  tipo_evento: FailureEventType;
  mensagem_erro: string;
  inicio_falha: string;
  fim_falha: string | null;
  duracao_segundos: number | null;
}

export interface BackupDataPayload {
  usuarios?: BackupUserEntry[];
  grupos?: BackupGroupEntry[];
  ativos?: BackupAssetEntry[];
  faixas_favoritas?: BackupFavoriteEntry[];
  configuracoes_smtp?: BackupSmtpEntry | null;
  logs_falhas?: BackupFailureLogEntry[];
}

export interface BackupFileMetadata {
  app_name: string;
  app_version: string;
  schema_version: string;
  format_version: number;
  generated_at: string;
  generated_by: string;
  checksum_sha256: string;
  included_sections: BackupSectionsSelection;
}

export interface NetPulseBackupFile {
  metadata: BackupFileMetadata;
  dados: BackupDataPayload;
}

export interface BackupValidationResponse {
  valido: boolean;
  erro?: string;
  metadata?: BackupFileMetadata;
  checksum_valido: boolean;
  compativel: boolean;
  resumo?: {
    usuarios: number;
    grupos: number;
    ativos: number;
    faixas_favoritas: number;
    possui_smtp: boolean;
    logs_falhas: number;
    admins_ativos: number;
  };
}

export interface BackupRestoreSectionStats {
  inseridos: number;
  atualizados: number;
  ignorados: number;
}

export interface BackupRestoreResponse {
  ok: boolean;
  modo: BackupRestoreMode;
  pre_restore_backup: string;
  totais: {
    inseridos: number;
    atualizados: number;
    ignorados: number;
  };
  detalhes: {
    usuarios: BackupRestoreSectionStats;
    grupos: BackupRestoreSectionStats;
    ativos: BackupRestoreSectionStats;
    faixas_favoritas: BackupRestoreSectionStats;
    smtp: BackupRestoreSectionStats;
    logs_falhas: BackupRestoreSectionStats;
  };
  mensagem: string;
}

// ---------- HARDWARE DA MÁQUINA (TELEMETRIA PROFUNDA) ----------

export type HardwareSensorCategory =
  | 'CPU'
  | 'GPU'
  | 'RAM'
  | 'Placa-mãe'
  | 'Disco'
  | 'Rede'
  | 'Bateria';

export type HardwareSensorType =
  | 'Temperature'
  | 'Load'
  | 'Clock'
  | 'Voltage'
  | 'Fan'
  | 'Power'
  | 'Data'
  | 'Throughput'
  | 'Level'
  | 'Control';

export interface HardwareSensorItem {
  id: string;
  hardware: string;
  categoria: HardwareSensorCategory;
  tipo: HardwareSensorType;
  nome: string;
  valor_atual: number | null;
  valor_min: number | null;
  valor_max: number | null;
  unidade: string;
}

export interface CpuCoreMetric {
  index: number;
  name: string;
  load_pct: number | null;
  temp_c: number | null;
  clock_mhz: number | null;
}

export interface MachineCpuInfo {
  model: string;
  cores_logical: number;
  cores_physical: number | null;
  total_load_pct: number | null;
  temp_c: number | null;
  clock_mhz: number | null;
  max_clock_mhz: number | null;
  power_w: number | null;
  cores: CpuCoreMetric[];
}

export interface MachineMemoryInfo {
  ram_used_bytes: number;
  ram_free_bytes: number;
  ram_total_bytes: number;
  ram_percent: number;
  virtual_used_bytes: number | null;
  virtual_free_bytes: number | null;
  virtual_total_bytes: number | null;
  virtual_percent: number | null;
  speed_mhz: number | null;
  modules_count: number | null;
  modules_summary: string | null;
}

export interface MachineGpuInfo {
  name: string;
  load_pct: number | null;
  temp_c: number | null;
  vram_used_bytes: number | null;
  vram_total_bytes: number | null;
  vram_percent: number | null;
  core_clock_mhz: number | null;
  memory_clock_mhz: number | null;
  fan_rpm: number | null;
  fan_pct: number | null;
  power_w: number | null;
}

export interface MachinePhysicalDiskInfo {
  name: string;
  model: string;
  temp_c: number | null;
  health_pct: number | null;
  read_mbps: number | null;
  write_mbps: number | null;
  activity_pct: number | null;
  used_percent: number | null;
  size_bytes: number | null;
}

export interface MachineDisksInfo {
  used_bytes: number | null;
  free_bytes: number | null;
  total_bytes: number | null;
  percent: number | null;
  read_mbps: number | null;
  write_mbps: number | null;
  partitions: DiskPartitionMetric[];
  physical: MachinePhysicalDiskInfo[];
}

export interface MotherboardTempReading {
  name: string;
  value_c: number;
  min_c: number | null;
  max_c: number | null;
}

export interface MotherboardFanReading {
  name: string;
  rpm: number | null;
  pwm_pct: number | null;
}

export interface MotherboardVoltageReading {
  name: string;
  value_v: number;
  min_v: number | null;
  max_v: number | null;
}

export interface MachineMotherboardInfo {
  model: string | null;
  manufacturer: string | null;
  chipset: string | null;
  temperatures: MotherboardTempReading[];
  fans: MotherboardFanReading[];
  voltages: MotherboardVoltageReading[];
}

export interface MachineNetworkInterfaceInfo {
  name: string;
  ip: string | null;
  mac: string | null;
  link_speed_mbps: number | null;
  rx_mbps: number;
  tx_mbps: number;
  total_rx_bytes: number | null;
  total_tx_bytes: number | null;
  status: 'up' | 'down';
}

export interface MachineBatteryInfo {
  present: boolean;
  status: string;
  percent: number | null;
  estimated_minutes: number | null;
  voltage_v: number | null;
  charge_rate_w: number | null;
  wear_level_pct: number | null;
}

export interface MachineHardwareHistoryPoint {
  timestamp: string;
  label: string;
  cpu_pct: number | null;
  ram_pct: number | null;
  cpu_temp_c: number | null;
  gpu_temp_c: number | null;
  disk_temp_c: number | null;
  net_rx_mbps: number | null;
  net_tx_mbps: number | null;
  disk_read_mbps: number | null;
  disk_write_mbps: number | null;
}

export interface MachineHardwareSnapshot {
  host: {
    hostname: string;
    os: string;
    platform: string;
    arch: string;
    uptime_sec: number;
    collected_at: string;
    ativo_id: number | null;
    ativo_nome: string | null;
    is_remote: boolean;
  };
  sensor_source: 'LibreHardwareMonitor' | 'psutil' | 'remote';
  sensor_source_detail: string;
  lhm_active: boolean;
  lhm_port: number;
  cpu: MachineCpuInfo;
  memory: MachineMemoryInfo;
  gpus: MachineGpuInfo[];
  disks: MachineDisksInfo;
  motherboard: MachineMotherboardInfo;
  network: {
    total_rx_mbps: number;
    total_tx_mbps: number;
    interfaces: MachineNetworkInterfaceInfo[];
  };
  battery: MachineBatteryInfo;
  all_sensors: HardwareSensorItem[];
  history: MachineHardwareHistoryPoint[];
}

// ---------- SYSTEM MONITOR (MODO AGENTE CLIENTE) ----------

export interface AgentNetworkInterfaceOption {
  id: string;
  name: string;
  ip: string;
  netmask: string;
  mac: string | null;
  is_virtual: boolean;
  label: string;
}

export interface AgentServerConfigPublic {
  enabled: boolean;
  protocol: 'http' | 'https';
  server_host: string;
  server_port: number;
  has_api_key: boolean;
  interval_sec: number;
  asset_id: number | null;
  network_interface: string | null;
  source_ip: string | null;
  updated_at: string | null;
}

export interface AgentServerConfigUpdatePayload {
  enabled: boolean;
  protocol: 'http' | 'https';
  server_host: string;
  server_port: number;
  api_key?: string;
  clear_api_key?: boolean;
  interval_sec: number;
  asset_id?: number | null;
  network_interface?: string | null;
  source_ip?: string | null;
}

export interface AgentConnectionStatus {
  connected: boolean;
  state: 'connected' | 'disconnected' | 'paused' | 'connecting';
  server_url: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
  total_sent: number;
  matched_asset_name: string | null;
  matched_asset_id: number | null;
  local_hostname: string;
  local_interface: string | null;
  local_ip: string | null;
  local_mac: string | null;
}

export interface AgentConfigResponse {
  config: AgentServerConfigPublic;
  status: AgentConnectionStatus;
  network_interfaces: AgentNetworkInterfaceOption[];
}

export interface AgentTestConnectionResponse {
  ok: boolean;
  server_reachable: boolean;
  telemetry_accepted: boolean;
  latency_ms: number;
  matched_asset_name: string | null;
  matched_asset_id: number | null;
  message: string;
  error?: string;
}
