import type {
  AgentConfigResponse,
  AgentServerConfigUpdatePayload,
  AgentTestConnectionResponse,
  ArpScanProgressEvent,
  ArpScanRequest,
  ArpScanResult,
  AssetFailureLogListResponse,
  AssetGroup,
  AssetGroupPayload,
  AuditLogListResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  BackupRestoreMode,
  BackupRestoreResponse,
  BackupSectionsSelection,
  BackupValidationResponse,
  BatchRegisterAssetsPayload,
  BatchRegisterAssetsResponse,
  DiscoveredDevice,
  NetPulseBackupFile,
  EmailOutboxItem,
  IncidentLog,
  InventoryAsset,
  InventoryAssetPayload,
  LocalSubnetOption,
  MachineHardwareSnapshot,
  MonitoringMode,
  MonitoringSnapshotResponse,
  NetworkAsset,
  ScanFavoriteRange,
  ScanFavoriteRangePayload,
  SmtpSettingsPublic,
  SmtpSettingsUpdatePayload,
  SnmpTestPayload,
  SnmpTestResponse,
  SnmpVersion,
  SystemSmtpConfigResponse,
  SystemSmtpTestPayload,
  SystemSmtpTestResponse,
  SystemSmtpUpdatePayload,
  TelemetryPoint,
  UserRecord,
} from '../types/models';
import { appendCacheBuster } from '../utils/painelNoc';

// In-memory session token (never persisted in localStorage/sessionStorage)
let authToken: string | null = null;

export function setApiToken(token: string | null): void {
  authToken = token;
}

export function getApiToken(): string | null {
  return authToken;
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(url, { credentials: 'same-origin', ...options, headers });
  if (!res.ok) {
    let errorMessage = `Erro HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) errorMessage = data.error;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(errorMessage);
  }
  return (await res.json()) as T;
}

async function requestNoCache<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Cache-Control', 'no-cache');
  headers.set('Pragma', 'no-cache');
  return request<T>(appendCacheBuster(url), {
    ...options,
    cache: 'no-store',
    headers,
  });
}

export const api = {
  getAuthStatus(): Promise<AuthStatusResponse> {
    return request<AuthStatusResponse>('/api/auth/status');
  },

  getCurrentSession(): Promise<{ user: UserRecord }> {
    return request<{ user: UserRecord }>('/api/auth/me');
  },

  logout(): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  getAgentSession(): Promise<AuthSessionResponse> {
    return request<AuthSessionResponse>('/api/auth/agent-session');
  },

  getAgentConfig(): Promise<AgentConfigResponse> {
    return request<AgentConfigResponse>('/api/agent/config');
  },

  saveAgentConfig(payload: AgentServerConfigUpdatePayload): Promise<AgentConfigResponse> {
    return request<AgentConfigResponse>('/api/agent/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testAgentConnection(
    payload?: Partial<AgentServerConfigUpdatePayload>,
  ): Promise<AgentTestConnectionResponse> {
    return request<AgentTestConnectionResponse>('/api/agent/test-connection', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  bootstrapAdmin(payload: {
    full_name: string;
    email: string;
    department: string;
    password: string;
  }): Promise<AuthSessionResponse> {
    return request<AuthSessionResponse>('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(payload: { login_id: string; password: string }): Promise<AuthSessionResponse> {
    return request<AuthSessionResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  forgotPassword(identifier: string): Promise<{ message: string; smtpConfigured: boolean }> {
    return request<{ message: string; smtpConfigured: boolean }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    });
  },

  resetPassword(payload: {
    identifier: string;
    code: string;
    newPassword: string;
  }): Promise<{ message: string }> {
    return request<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Users
  listUsers(): Promise<{ users: UserRecord[] }> {
    return request<{ users: UserRecord[] }>('/api/users');
  },

  createUser(payload: {
    login_id: string;
    full_name: string;
    email: string;
    department: string;
    role: string;
    password: string;
  }): Promise<{ user: UserRecord }> {
    return request<{ user: UserRecord }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateUser(
    id: number,
    payload: Partial<{
      login_id: string;
      full_name: string;
      email: string;
      department: string;
      role: string;
      password: string;
      active: boolean;
    }>,
  ): Promise<{ user: UserRecord }> {
    return request<{ user: UserRecord }>(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteUser(id: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/users/${id}`, { method: 'DELETE' });
  },

  sendUserRecovery(id: number): Promise<{ message: string; delivery_status: string }> {
    return request<{ message: string; delivery_status: string }>(`/api/users/${id}/send-recovery`, {
      method: 'POST',
    });
  },

  // Assets
  listAssets(grupoId?: string): Promise<{ assets: NetworkAsset[] }> {
    const qs = grupoId && grupoId !== 'todos' ? `?grupo_id=${encodeURIComponent(grupoId)}` : '';
    return requestNoCache<{ assets: NetworkAsset[] }>(`/api/assets${qs}`);
  },

  createAsset(payload: {
    name: string;
    asset_type: string;
    monitoring_mode?: MonitoringMode;
    ip_address: string;
    mac_address?: string | null;
    location: string;
    alert_mode: string;
    alert_email: string;
    check_interval_sec: number;
    cpu_threshold: number;
    temp_threshold: number;
    ping_threshold_ms: number;
    grupo_id?: number | null;
    snmp_enabled?: boolean;
    snmp_version?: SnmpVersion;
    snmp_community?: string;
    snmp_port?: number;
  }): Promise<{ asset: NetworkAsset }> {
    return request<{ asset: NetworkAsset }>('/api/assets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAsset(
    id: number,
    payload: Partial<{
      name: string;
      asset_type: string;
      monitoring_mode: MonitoringMode;
      ip_address: string;
      mac_address: string | null;
      location: string;
      alert_mode: string;
      alert_email: string;
      check_interval_sec: number;
      cpu_threshold: number;
      temp_threshold: number;
      ping_threshold_ms: number;
      monitoring_enabled: boolean;
      grupo_id: number | null;
      snmp_enabled: boolean;
      snmp_version: SnmpVersion;
      snmp_community: string;
      snmp_port: number;
    }>,
  ): Promise<{ asset: NetworkAsset }> {
    return request<{ asset: NetworkAsset }>(`/api/assets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testSnmp(payload: SnmpTestPayload): Promise<SnmpTestResponse> {
    return request<SnmpTestResponse>('/api/snmp/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteAsset(id: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/assets/${id}`, { method: 'DELETE' });
  },

  // Monitoring
  getMonitoringSnapshot(): Promise<MonitoringSnapshotResponse> {
    return requestNoCache<MonitoringSnapshotResponse>('/api/monitoring/snapshot');
  },

  getMachineHardware(ativoId?: number | null): Promise<MachineHardwareSnapshot> {
    const qs = ativoId ? `?ativo_id=${encodeURIComponent(String(ativoId))}` : '';
    return requestNoCache<MachineHardwareSnapshot>(`/api/hardware/maquina${qs}`);
  },

  checkAllAssetsNow(): Promise<MonitoringSnapshotResponse> {
    return requestNoCache<MonitoringSnapshotResponse>('/api/monitoring/check-all', {
      method: 'POST',
    });
  },

  getAssetHistory(id: number): Promise<{
    asset: NetworkAsset;
    history: TelemetryPoint[];
    logs: IncidentLog[];
  }> {
    return requestNoCache(`/api/monitoring/assets/${id}/history`);
  },

  setEngineRunning(running: boolean): Promise<{ engineRunning: boolean }> {
    return request<{ engineRunning: boolean }>('/api/monitoring/engine', {
      method: 'POST',
      body: JSON.stringify({ running }),
    });
  },

  triggerManualPing(id: number): Promise<{ asset: NetworkAsset }> {
    return request<{ asset: NetworkAsset }>(`/api/assets/${id}/ping`, { method: 'POST' });
  },

  simulateAssetFault(id: number, offline: boolean): Promise<{ asset: NetworkAsset }> {
    return request<{ asset: NetworkAsset }>(`/api/assets/${id}/simulate-fault`, {
      method: 'POST',
      body: JSON.stringify({ offline }),
    });
  },

  dismissAlert(assetId: number): Promise<{ dismissed: boolean }> {
    return request<{ dismissed: boolean }>(`/api/monitoring/alerts/${assetId}`, {
      method: 'DELETE',
    });
  },

  // Logs & Emails
  listLogs(params?: { assetType?: string; eventType?: string }): Promise<{ logs: IncidentLog[] }> {
    const qs = new URLSearchParams();
    if (params?.assetType) qs.set('assetType', params.assetType);
    if (params?.eventType) qs.set('eventType', params.eventType);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ logs: IncidentLog[] }>(`/api/logs${suffix}`);
  },

  listFailureLogs(params?: {
    ativoId?: string;
    grupoId?: string;
    tipoMonitoramento?: string;
    tipoEvento?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }): Promise<AssetFailureLogListResponse> {
    const qs = new URLSearchParams();
    if (params?.ativoId && params.ativoId !== 'todos') qs.set('ativo_id', params.ativoId);
    if (params?.grupoId && params.grupoId !== 'todos') qs.set('grupo_id', params.grupoId);
    if (params?.tipoMonitoramento && params.tipoMonitoramento !== 'todos') {
      qs.set('tipo_monitoramento', params.tipoMonitoramento);
    }
    if (params?.tipoEvento && params.tipoEvento !== 'todos') {
      qs.set('tipo_evento', params.tipoEvento);
    }
    if (params?.status && params.status !== 'todos') qs.set('status', params.status);
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestNoCache<AssetFailureLogListResponse>(`/api/logs/falhas${suffix}`);
  },

  listEmails(): Promise<{
    emails: EmailOutboxItem[];
    smtpConfigured: boolean;
    smtpSettings?: SmtpSettingsPublic;
  }> {
    return request<{
      emails: EmailOutboxItem[];
      smtpConfigured: boolean;
      smtpSettings?: SmtpSettingsPublic;
    }>('/api/emails');
  },

  resendEmail(id: number): Promise<{ ok: boolean; item: EmailOutboxItem; message: string }> {
    return request<{ ok: boolean; item: EmailOutboxItem; message: string }>(
      `/api/emails/${id}/resend`,
      { method: 'POST' },
    );
  },

  getSmtpSettings(): Promise<{ settings: SmtpSettingsPublic }> {
    return request<{ settings: SmtpSettingsPublic }>('/api/settings/smtp');
  },

  updateSmtpSettings(
    payload: SmtpSettingsUpdatePayload,
  ): Promise<{ settings: SmtpSettingsPublic; message: string }> {
    return request<{ settings: SmtpSettingsPublic; message: string }>('/api/settings/smtp', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  verifySmtpSettings(
    payload?: Partial<SmtpSettingsUpdatePayload>,
  ): Promise<{ ok: boolean; message: string }> {
    return request<{ ok: boolean; message: string }>('/api/settings/smtp/verify', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  sendTestEmail(
    recipient: string,
    settings?: Partial<SmtpSettingsUpdatePayload>,
  ): Promise<{ ok: boolean; delivery_status: string; message: string }> {
    return request<{ ok: boolean; delivery_status: string; message: string }>(
      '/api/settings/smtp/test',
      {
        method: 'POST',
        body: JSON.stringify({ recipient, settings }),
      },
    );
  },

  // Configurações do Sistema — SMTP
  getSystemSmtpConfig(): Promise<SystemSmtpConfigResponse> {
    return request<SystemSmtpConfigResponse>('/api/configuracoes/smtp');
  },

  saveSystemSmtpConfig(
    payload: SystemSmtpUpdatePayload,
  ): Promise<SystemSmtpConfigResponse & { message: string }> {
    return request<SystemSmtpConfigResponse & { message: string }>('/api/configuracoes/smtp', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testSystemSmtpConfig(payload: SystemSmtpTestPayload): Promise<SystemSmtpTestResponse> {
    return request<SystemSmtpTestResponse>('/api/configuracoes/smtp/testar', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ARP Discovery & Inventory
  getDiscoverySubnets(): Promise<{
    subnets: LocalSubnetOption[];
    defaultSubnet: string;
  }> {
    return request<{ subnets: LocalSubnetOption[]; defaultSubnet: string }>(
      '/api/discovery/subnets',
    );
  },

  getLastDiscoveryScan(): Promise<{ result: ArpScanResult | null }> {
    return request<{ result: ArpScanResult | null }>('/api/discovery/last');
  },

  runArpScan(
    input?: string | ArpScanRequest,
    signal?: AbortSignal,
  ): Promise<ArpScanResult> {
    const payload = typeof input === 'string' ? { subnet: input } : (input ?? {});
    return request<ArpScanResult>('/api/discovery/scan', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  },

  async streamArpScan(
    input: ArpScanRequest,
    handlers: {
      onStart?: (info: {
        subnet: string;
        netmask: string | null;
        modo: 'cidr' | 'faixa';
        total_targets: number;
        velocidade: 'leve' | 'normal' | 'turbo';
        max_workers: number;
        started_at: string;
      }) => void;
      onDevice?: (device: DiscoveredDevice) => void;
      onProgress?: (progress: ArpScanProgressEvent) => void;
    },
    signal?: AbortSignal,
  ): Promise<ArpScanResult> {
    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    });
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }

    const res = await fetch('/api/discovery/scan/stream', {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
      signal,
    });

    if (!res.ok) {
      let msg = `Erro HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) msg = data.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }

    if (!res.body) {
      throw new Error('Streaming SSE indisponível no navegador.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalResult: ArpScanResult | null = null;
    let streamError: string | null = null;

    const dispatchBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return;
      }
      if (eventName === 'start') {
        handlers.onStart?.(parsed as Parameters<NonNullable<typeof handlers.onStart>>[0]);
      } else if (eventName === 'device') {
        handlers.onDevice?.(parsed as DiscoveredDevice);
      } else if (eventName === 'progress') {
        handlers.onProgress?.(parsed as ArpScanProgressEvent);
      } else if (eventName === 'done') {
        finalResult = parsed as ArpScanResult;
      } else if (eventName === 'error') {
        const errObj = parsed as { error?: string };
        streamError = errObj.error || 'Erro durante a varredura ARP.';
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          if (block.trim()) dispatchBlock(block);
          sepIdx = buffer.indexOf('\n\n');
        }
      }
      if (buffer.trim()) {
        dispatchBlock(buffer);
      }
    } finally {
      reader.releaseLock();
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (!finalResult) {
      throw new Error('Conexão de varredura encerrada antes do resultado final.');
    }
    return finalResult;
  },

  listScanFavorites(): Promise<{ favorites: ScanFavoriteRange[] }> {
    return request<{ favorites: ScanFavoriteRange[] }>('/api/arp-scan/favoritos');
  },

  createScanFavorite(
    payload: ScanFavoriteRangePayload,
  ): Promise<{ favorite: ScanFavoriteRange }> {
    return request<{ favorite: ScanFavoriteRange }>('/api/arp-scan/favoritos', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateScanFavorite(
    id: number,
    payload: Partial<ScanFavoriteRangePayload>,
  ): Promise<{ favorite: ScanFavoriteRange }> {
    return request<{ favorite: ScanFavoriteRange }>(`/api/arp-scan/favoritos/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteScanFavorite(id: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/arp-scan/favoritos/${id}`, {
      method: 'DELETE',
    });
  },

  stopArpScan(): Promise<{
    stopped: boolean;
    wasRunning: boolean;
    result: ArpScanResult | null;
  }> {
    return request<{
      stopped: boolean;
      wasRunning: boolean;
      result: ArpScanResult | null;
    }>('/api/discovery/stop', {
      method: 'POST',
    });
  },

  clearDiscoveryResults(): Promise<{ cleared: boolean }> {
    return request<{ cleared: boolean }>('/api/discovery/clear', {
      method: 'POST',
    });
  },

  listInventory(grupoId?: string): Promise<{ assets: InventoryAsset[] }> {
    const qs = grupoId && grupoId !== 'todos' ? `?grupo_id=${encodeURIComponent(grupoId)}` : '';
    return request<{ assets: InventoryAsset[] }>(`/api/inventory${qs}`);
  },

  registerAssetsBatch(payload: BatchRegisterAssetsPayload): Promise<BatchRegisterAssetsResponse> {
    return request<BatchRegisterAssetsResponse>('/api/ativos/cadastro-lote', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Asset Groups
  listGroups(): Promise<{ groups: AssetGroup[] }> {
    return requestNoCache<{ groups: AssetGroup[] }>('/api/groups');
  },

  createGroup(payload: AssetGroupPayload): Promise<{ group: AssetGroup }> {
    return request<{ group: AssetGroup }>('/api/groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateGroup(id: number, payload: Partial<AssetGroupPayload>): Promise<{ group: AssetGroup }> {
    return request<{ group: AssetGroup }>(`/api/groups/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteGroup(id: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/groups/${id}`, { method: 'DELETE' });
  },

  // Audit Logs (read-only)
  listAuditLogs(params?: {
    entidade?: string;
    acao?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }): Promise<AuditLogListResponse> {
    const qs = new URLSearchParams();
    if (params?.entidade && params.entidade !== 'todas') qs.set('entidade', params.entidade);
    if (params?.acao && params.acao !== 'todas') qs.set('acao', params.acao);
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<AuditLogListResponse>(`/api/audit${suffix}`);
  },

  createInventoryAsset(payload: InventoryAssetPayload): Promise<{ asset: InventoryAsset }> {
    return request<{ asset: InventoryAsset }>('/api/inventory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateInventoryAsset(
    id: number,
    payload: Partial<InventoryAssetPayload>,
  ): Promise<{ asset: InventoryAsset }> {
    return request<{ asset: InventoryAsset }>(`/api/inventory/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteInventoryAsset(
    id: number,
    removeMonitoring = false,
  ): Promise<{ deleted: boolean }> {
    const qs = removeMonitoring ? '?removeMonitoring=true' : '';
    return request<{ deleted: boolean }>(`/api/inventory/${id}${qs}`, {
      method: 'DELETE',
    });
  },

  async downloadPythonAgent(): Promise<string> {
    const headers = new Headers();
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    const res = await fetch('/api/export/python-agent', { credentials: 'same-origin', headers });
    if (!res.ok) {
      throw new Error('Não foi possível exportar o agente Python local.');
    }
    return res.text();
  },

  async exportSystemBackup(
    sections: BackupSectionsSelection,
  ): Promise<{ filename: string; content: string }> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    const res = await fetch('/api/sistema/backup/exportar', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(sections),
    });
    if (!res.ok) {
      let msg = `Erro HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) msg = data.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const contentDisposition = res.headers.get('Content-Disposition') ?? '';
    const match = contentDisposition.match(/filename="?([^"]+)"?/i);
    const filename =
      res.headers.get('X-Backup-Filename') ||
      (match ? match[1] : `netpulse_backup_${Date.now()}.json`);
    const content = await res.text();
    return { filename, content };
  },

  async validateSystemBackup(backup: unknown): Promise<BackupValidationResponse> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    const res = await fetch('/api/sistema/backup/validar', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ backup }),
    });
    const raw = (await res.json()) as Partial<BackupValidationResponse> & { error?: string };
    if (!res.ok && typeof raw.valido !== 'boolean') {
      throw new Error(raw.error || `Erro HTTP ${res.status}`);
    }
    return raw as BackupValidationResponse;
  },

  restoreSystemBackup(
    backup: NetPulseBackupFile,
    modo: BackupRestoreMode,
  ): Promise<BackupRestoreResponse> {
    return request<BackupRestoreResponse>('/api/sistema/backup/restaurar', {
      method: 'POST',
      body: JSON.stringify({ backup, modo }),
    });
  },
};
