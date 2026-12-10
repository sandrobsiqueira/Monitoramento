import type {
  AlertMode,
  AssetStatus,
  AssetType,
  MonitoringMode,
  ScanFavoriteRangePayload,
  UserRole,
} from '../types/models';

export const VALID_ROLES: readonly UserRole[] = ['admin', 'operador', 'monitoramento'];
export const VALID_ASSET_TYPES: readonly AssetType[] = ['servidor', 'switch', 'periferico'];
export const VALID_MONITORING_MODES: readonly MonitoringMode[] = [
  'CLIENTE_PING',
  'SNMP_PING',
  'SOMENTE_PING',
];
export const VALID_ALERT_MODES: readonly AlertMode[] = ['tela', 'email', 'ambos'];

export function roleLabel(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'Administração';
    case 'operador':
      return 'Operação';
    case 'monitoramento':
      return 'Monitoramento';
  }
}

export function assetTypeLabel(type: AssetType): string {
  switch (type) {
    case 'servidor':
      return 'Servidor';
    case 'switch':
      return 'Switch';
    case 'periferico':
      return 'Periférico (Somente Ping)';
  }
}

export function monitoringModeLabel(mode: MonitoringMode): string {
  switch (mode) {
    case 'CLIENTE_PING':
      return 'Telemetria Cliente + Ping';
    case 'SNMP_PING':
      return 'Telemetria SNMP + Ping';
    case 'SOMENTE_PING':
      return 'Somente Ping';
  }
}

export function resolveMonitoringMode(params: {
  monitoring_mode?: string | null;
  snmp_enabled?: boolean | number | null;
  asset_type?: AssetType | string | null;
}): MonitoringMode {
  if (
    params.monitoring_mode &&
    VALID_MONITORING_MODES.includes(params.monitoring_mode as MonitoringMode)
  ) {
    return params.monitoring_mode as MonitoringMode;
  }
  if (Boolean(params.snmp_enabled)) {
    return 'SNMP_PING';
  }
  if (params.asset_type === 'periferico') {
    return 'SOMENTE_PING';
  }
  return 'CLIENTE_PING';
}

export function monitoringModeToAssetType(
  mode: MonitoringMode,
  fallback?: AssetType | string | null,
): AssetType {
  if (mode === 'SOMENTE_PING') return 'periferico';
  if (fallback === 'servidor' || fallback === 'switch') return fallback;
  return mode === 'SNMP_PING' ? 'switch' : 'servidor';
}

export function alertModeLabel(mode: AlertMode): string {
  switch (mode) {
    case 'tela':
      return 'Somente na Tela';
    case 'email':
      return 'Envio de E-mail';
    case 'ambos':
      return 'Tela e E-mail';
  }
}

export interface AssetStatusDisplay {
  tone: 'green' | 'yellow' | 'red';
  label: string;
  description: string;
}

export function getAssetStatusDisplay(status: AssetStatus): AssetStatusDisplay {
  switch (status) {
    case 'online':
      return {
        tone: 'green',
        label: 'OK',
        description: 'OK — Ativo respondendo normalmente',
      };
    case 'alerta':
      return {
        tone: 'yellow',
        label: 'Latência alta',
        description: 'Latência alta ou alerta de telemetria',
      };
    case 'offline':
      return {
        tone: 'red',
        label: 'Sem ping e sem acesso',
        description: 'Sem ping e sem acesso',
      };
  }
}

export function statusLabel(status: AssetStatus): string {
  return getAssetStatusDisplay(status).label;
}

export function canManageUsers(role: UserRole): boolean {
  return role === 'admin';
}

export function canManageAssets(role: UserRole): boolean {
  return role === 'admin' || role === 'operador';
}

export function canViewEmailOutbox(role: UserRole): boolean {
  return role === 'admin' || role === 'operador';
}

export function isValidLoginId(loginId: string): boolean {
  return /^[a-zA-Z0-9._-]{3,32}$/.test(loginId.trim());
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

export function isValidIpOrHost(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) return false;
  // IPv4 strict check
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (ipv4Match) {
    return ipv4Match.slice(1).every((octet) => {
      const n = Number(octet);
      return Number.isInteger(n) && n >= 0 && n <= 255;
    });
  }
  // Hostname RFC-1123 check (no shell metacharacters, spaces, slashes)
  return /^(?=.{1,120}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
    trimmed,
  );
}

export interface UserFormPayload {
  login_id: string;
  full_name: string;
  email: string;
  department: string;
  role: string;
  password?: string;
}

export function validateUserInput(
  payload: UserFormPayload,
  requirePassword: boolean,
): string | null {
  if (!isValidLoginId(payload.login_id || '')) {
    return 'ID de login inválido. Use de 3 a 32 caracteres (letras, números, ponto, hífen ou underline).';
  }
  if (!payload.full_name || payload.full_name.trim().length < 3) {
    return 'Informe o nome completo (mínimo 3 caracteres).';
  }
  if (!isValidEmail(payload.email || '')) {
    return 'Informe um endereço de e-mail válido.';
  }
  if (!payload.department || payload.department.trim().length < 2) {
    return 'Informe o setor do usuário.';
  }
  if (!VALID_ROLES.includes(payload.role as UserRole)) {
    return 'Selecione um nível de acesso válido (Administração, Operação ou Monitoramento).';
  }
  if (requirePassword) {
    if (!payload.password || payload.password.length < 6) {
      return 'A senha inicial deve ter no mínimo 6 caracteres.';
    }
  } else if (payload.password && payload.password.length > 0 && payload.password.length < 6) {
    return 'A nova senha deve ter no mínimo 6 caracteres.';
  }
  return null;
}

export interface AssetFormPayload {
  name: string;
  asset_type: string;
  ip_address: string;
  location: string;
  alert_mode: string;
  alert_email?: string;
  check_interval_sec?: number;
  cpu_threshold?: number;
  temp_threshold?: number;
  ping_threshold_ms?: number;
}

export function validateAssetInput(payload: AssetFormPayload): string | null {
  if (!payload.name || payload.name.trim().length < 2) {
    return 'Informe o nome do ativo de rede (mínimo 2 caracteres).';
  }
  if (!VALID_ASSET_TYPES.includes(payload.asset_type as AssetType)) {
    return 'Tipo de ativo inválido. Escolha Servidor, Switch ou Periférico.';
  }
  if (!isValidIpOrHost(payload.ip_address || '')) {
    return 'Endereço IP ou hostname inválido (ex.: 192.168.1.10 ou srv-erp.local).';
  }
  if (!payload.location || payload.location.trim().length < 2) {
    return 'Informe a localização ou setor do equipamento.';
  }
  if (!VALID_ALERT_MODES.includes(payload.alert_mode as AlertMode)) {
    return 'Selecione um tipo de alerta válido (Somente na Tela, Envio de E-mail ou Tela e E-mail).';
  }
  if (
    (payload.alert_mode === 'email' || payload.alert_mode === 'ambos') &&
    !isValidEmail(payload.alert_email || '')
  ) {
    return 'Informe um e-mail de destino válido para alertas por e-mail.';
  }
  const interval = Number(payload.check_interval_sec ?? 5);
  if (!Number.isFinite(interval) || interval < 3 || interval > 300) {
    return 'Intervalo de verificação deve estar entre 3 e 300 segundos.';
  }
  return null;
}

export function evaluateAssetStatus(params: {
  assetType: AssetType;
  pingOk: boolean;
  pingMs: number | null;
  cpuUsage: number | null;
  tempC: number | null;
  cpuThreshold: number;
  tempThreshold: number;
  pingThresholdMs: number;
}): { status: AssetStatus; alertReason: string | null } {
  if (!params.pingOk || params.pingMs === null) {
    return {
      status: 'offline',
      alertReason: 'Perda total de resposta ICMP (ping sem retorno).',
    };
  }

  if (params.assetType === 'periferico') {
    if (params.pingMs > params.pingThresholdMs) {
      return {
        status: 'alerta',
        alertReason: `Latência de ping elevada (${params.pingMs.toFixed(1)} ms > ${params.pingThresholdMs} ms).`,
      };
    }
    return { status: 'online', alertReason: null };
  }

  const reasons: string[] = [];
  if (params.cpuUsage !== null && params.cpuUsage >= params.cpuThreshold) {
    reasons.push(`CPU em ${params.cpuUsage.toFixed(0)}% (limite ${params.cpuThreshold}%)`);
  }
  if (params.tempC !== null && params.tempC >= params.tempThreshold) {
    reasons.push(`Temperatura em ${params.tempC.toFixed(1)}°C (limite ${params.tempThreshold}°C)`);
  }
  if (params.pingMs > params.pingThresholdMs) {
    reasons.push(`Ping em ${params.pingMs.toFixed(1)} ms (limite ${params.pingThresholdMs} ms)`);
  }

  if (reasons.length > 0) {
    return {
      status: 'alerta',
      alertReason: reasons.join(' · '),
    };
  }

  return { status: 'online', alertReason: null };
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return 'Em andamento';
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) {
    return `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

export function isValidMacAddress(value: string): boolean {
  const cleaned = value.trim().replace(/[-.]/g, ':').toUpperCase();
  return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleaned);
}

export function normalizeMacAddress(value: string): string | null {
  const trimmed = value.trim();
  const hexOnly = trimmed.replace(/[:\-.\s]/g, '').toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(hexOnly)) return null;
  return hexOnly.match(/.{2}/g)!.join(':');
}

export const MAX_ARP_RANGE_HOSTS = 65536;

export function isValidIpv4(value: string): boolean {
  const trimmed = value.trim();
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (!match) return false;
  return match.slice(1).every((octet) => {
    const n = Number(octet);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

export function ipv4ToInt(ip: string): number {
  const parts = ip.trim().split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

export function intToIpv4(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join('.');
}

export function parseIpRangeNotation(
  input: string,
): { ip_inicial: string; ip_final: string } | null {
  const trimmed = input.trim();
  if (!trimmed || !trimmed.includes('-')) return null;

  // Formato completo: 192.168.1.10-192.168.1.50 ou 192.168.1.10 - 192.168.1.50
  const fullMatch = /^(\d{1,3}(?:\.\d{1,3}){3})\s*-\s*(\d{1,3}(?:\.\d{1,3}){3})$/.exec(trimmed);
  if (fullMatch) {
    if (!isValidIpv4(fullMatch[1]) || !isValidIpv4(fullMatch[2])) return null;
    return { ip_inicial: fullMatch[1], ip_final: fullMatch[2] };
  }

  // Formato abreviado: 192.168.1.10-50
  const shortMatch = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})\s*-\s*(\d{1,3})$/.exec(trimmed);
  if (shortMatch) {
    const startIp = `${shortMatch[1]}.${shortMatch[2]}`;
    const endIp = `${shortMatch[1]}.${shortMatch[3]}`;
    if (!isValidIpv4(startIp) || !isValidIpv4(endIp)) return null;
    return { ip_inicial: startIp, ip_final: endIp };
  }

  return null;
}

export interface IpRangeValidationResult {
  valid: boolean;
  count: number;
  startInt: number;
  endInt: number;
  error?: string;
}

export function validateIpRange(
  ipInicial: string,
  ipFinal: string,
  maxHosts = MAX_ARP_RANGE_HOSTS,
): IpRangeValidationResult {
  const startTrim = (ipInicial ?? '').trim();
  const endTrim = (ipFinal ?? '').trim();

  if (!startTrim || !isValidIpv4(startTrim)) {
    return {
      valid: false,
      count: 0,
      startInt: 0,
      endInt: 0,
      error: 'IP inicial inválido. Informe um endereço IPv4 válido (ex.: 192.168.1.10).',
    };
  }
  if (!endTrim || !isValidIpv4(endTrim)) {
    return {
      valid: false,
      count: 0,
      startInt: 0,
      endInt: 0,
      error: 'IP final inválido. Informe um endereço IPv4 válido (ex.: 192.168.1.50).',
    };
  }

  const startInt = ipv4ToInt(startTrim);
  const endInt = ipv4ToInt(endTrim);

  if (startInt > endInt) {
    return {
      valid: false,
      count: 0,
      startInt,
      endInt,
      error: 'O IP inicial deve ser menor ou igual ao IP final.',
    };
  }

  const count = endInt - startInt + 1;
  if (count > maxHosts) {
    return {
      valid: false,
      count,
      startInt,
      endInt,
      error: `A faixa informada contém ${count.toLocaleString('pt-BR')} endereços IP e excede o limite seguro de ${maxHosts.toLocaleString('pt-BR')} hosts por varredura.`,
    };
  }

  return { valid: true, count, startInt, endInt };
}

export function validateScanFavoriteInput(payload: ScanFavoriteRangePayload): string | null {
  const nome = (payload.nome ?? '').trim();
  if (nome.length < 2 || nome.length > 80) {
    return 'Informe um nome para a faixa favorita (entre 2 e 80 caracteres).';
  }
  if (payload.tipo !== 'CIDR' && payload.tipo !== 'FAIXA') {
    return 'Tipo de faixa inválido. Escolha CIDR ou FAIXA.';
  }
  if (payload.tipo === 'CIDR') {
    if (!payload.cidr || !isValidCidrSubnet(payload.cidr)) {
      return 'Sub-rede CIDR inválida. Use uma faixa entre /8 e /30 (ex.: 10.81.18.0/24).';
    }
  } else {
    const check = validateIpRange(payload.ip_inicial ?? '', payload.ip_final ?? '');
    if (!check.valid) {
      return check.error ?? 'Faixa de IPs inválida.';
    }
  }
  if (payload.descricao && payload.descricao.trim().length > 200) {
    return 'A descrição da faixa favorita deve ter no máximo 200 caracteres.';
  }
  return null;
}

export interface ParsedSubnetInfo {
  networkIp: string;
  prefix: number;
  netmask: string;
  cidr: string;
  networkInt: number;
  broadcastInt: number;
  totalHosts: number;
  inputIp: string;
}

export function prefixToNetmask(prefix: number): string {
  const safe = Math.max(0, Math.min(32, Math.floor(prefix)));
  const mask = safe === 0 ? 0 : (0xffffffff << (32 - safe)) >>> 0;
  return intToIpv4(mask);
}

/**
 * Converte uma máscara decimal IPv4 contígua (ex.: 255.255.240.0) em prefixo CIDR (ex.: 20).
 * Retorna null se a máscara não for contígua ou estiver fora do intervalo /8 a /30.
 */
export function netmaskToPrefixStrict(mask: string): number | null {
  const trimmed = (mask ?? '').trim();
  if (!isValidIpv4(trimmed)) return null;
  const num = ipv4ToInt(trimmed);
  let prefix = 0;
  let seenZero = false;
  for (let i = 31; i >= 0; i -= 1) {
    const bit = (num >>> i) & 1;
    if (bit === 1) {
      if (seenZero) return null; // máscara não contígua (ex.: 255.0.255.0)
      prefix += 1;
    } else {
      seenZero = true;
    }
  }
  if (prefix < 8 || prefix > 30) return null;
  return prefix;
}

/**
 * Parser inteligente de sub-rede que aceita:
 * - CIDR: "192.168.1.0/24", "10.81.0.0/20", "10.81.18.5/20" (normaliza para rede)
 * - IP + Máscara decimal com barra: "192.168.1.0/255.255.255.0", "10.81.0.0/255.255.240.0"
 * - IP e Máscara separados: ("10.81.0.0", "/20"), ("10.81.0.0", "20"), ("10.81.0.0", "255.255.240.0")
 */
export function parseSubnetInput(
  rawNetwork: string,
  rawMask?: string | null,
): ParsedSubnetInfo | null {
  const netInput = (rawNetwork ?? '').trim();
  const maskInput = (rawMask ?? '').trim();
  if (!netInput) return null;

  let ipPart = netInput;
  let maskPart = maskInput;

  if (netInput.includes('/')) {
    const parts = netInput.split('/');
    if (parts.length !== 2) return null;
    ipPart = parts[0].trim();
    maskPart = parts[1].trim();
  }

  if (!isValidIpv4(ipPart) || !maskPart) return null;

  let prefix: number | null = null;
  const cleanedMask = maskPart.startsWith('/') ? maskPart.slice(1).trim() : maskPart;

  if (/^\d{1,2}$/.test(cleanedMask)) {
    const n = Number(cleanedMask);
    if (Number.isInteger(n) && n >= 8 && n <= 30) {
      prefix = n;
    }
  } else {
    prefix = netmaskToPrefixStrict(cleanedMask);
  }

  if (prefix === null) return null;

  const maskInt = (0xffffffff << (32 - prefix)) >>> 0;
  const networkInt = (ipv4ToInt(ipPart) & maskInt) >>> 0;
  const broadcastInt = (networkInt | (~maskInt >>> 0)) >>> 0;
  const totalHosts = Math.max(0, broadcastInt - networkInt - 1);
  const networkIp = intToIpv4(networkInt);

  return {
    networkIp,
    prefix,
    netmask: intToIpv4(maskInt),
    cidr: `${networkIp}/${prefix}`,
    networkInt,
    broadcastInt,
    totalHosts,
    inputIp: ipPart,
  };
}

export function isValidCidrSubnet(value: string): boolean {
  return parseSubnetInput(value) !== null;
}

export function validateInventoryInput(payload: {
  nome: string;
  ip_address: string;
  mac_address: string;
  fabricante: string;
  localizacao: string;
  asset_type?: string;
}): string | null {
  if (!payload.nome || payload.nome.trim().length < 2) {
    return 'Informe o nome de identificação do ativo (mínimo 2 caracteres).';
  }
  if (!isValidIpOrHost(payload.ip_address || '')) {
    return 'Endereço IP inválido (ex.: 192.168.1.10).';
  }
  if (!normalizeMacAddress(payload.mac_address || '')) {
    return 'Endereço MAC inválido (formato esperado: AA:BB:CC:DD:EE:FF).';
  }
  if (!payload.fabricante || payload.fabricante.trim().length < 2) {
    return 'Informe o fabricante do equipamento (ou mantenha o valor detectado).';
  }
  if (!payload.localizacao || payload.localizacao.trim().length < 2) {
    return 'Informe a localização física ou setor onde o ativo está instalado.';
  }
  if (payload.asset_type && !VALID_ASSET_TYPES.includes(payload.asset_type as AssetType)) {
    return 'Tipo de ativo inválido (Servidor, Switch ou Periférico).';
  }
  return null;
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '""';
  const raw = String(value);
  // Mitigate spreadsheet formula injection when exporting CSV
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

const BYTES_PER_GB = 1024 ** 3;
const BYTES_PER_TB = 1024 ** 4;

/**
 * Formata tamanho de armazenamento automaticamente em GB ou TB:
 * - Abaixo de 1024 GB (1 TB): exibe em GB (ex.: "428.5 GB")
 * - Igual ou acima de 1024 GB: converte e exibe em TB (ex.: "1.82 TB")
 */
export function formatStorageSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes >= BYTES_PER_TB) {
    return `${(bytes / BYTES_PER_TB).toFixed(2)} TB`;
  }
  return `${(bytes / BYTES_PER_GB).toFixed(1)} GB`;
}

/**
 * Normaliza rótulos de ponto de montagem vindos de SNMP hrStorageDescr ou SO
 * (ex.: "C:\\ Label:Windows  Serial Number 1a2b3c" -> "C:").
 */
export function normalizeDiskMountLabel(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'Disco';
  const winDrive = /^([A-Za-z]:)[\\/]?/.exec(trimmed);
  if (winDrive) {
    return winDrive[1].toUpperCase();
  }
  // Remove sufixos extras em rótulos SNMP de alguns agentes
  const cleanPosix = trimmed.split(/\s+Label:/i)[0].trim();
  return cleanPosix.slice(0, 32) || trimmed.slice(0, 32);
}
