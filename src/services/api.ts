import type {
  ArpScanResult,
  AssetGroup,
  AssetGroupPayload,
  AuditLogListResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  CloudActivationCode,
  CloudActivationCodeCreatedResponse,
  CloudClient,
  CloudClientPayload,
  CloudInstallation,
  CloudOverviewResponse,
  CloudRemoteAsset,
  CloudRemoteIncident,
  CloudRemoteTelemetryPoint,
  EmailOutboxItem,
  HostHardwareResponse,
  HostHardwareSnapshot,
  IncidentLog,
  InventoryAsset,
  InventoryAssetPayload,
  LocalAgentStatusResponse,
  LocalSubnetOption,
  MonitoringSnapshotResponse,
  NetworkAsset,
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

  const res = await fetch(url, { ...options, headers });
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

export const api = {
  getAuthStatus(): Promise<AuthStatusResponse> {
    return request<AuthStatusResponse>('/api/auth/status');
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

  createClientSession(): Promise<AuthSessionResponse> {
    return request<AuthSessionResponse>('/api/auth/client-session', {
      method: 'POST',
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
    return request<{ assets: NetworkAsset[] }>(`/api/assets${qs}`);
  },

  createAsset(payload: {
    name: string;
    asset_type: string;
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
    return request<MonitoringSnapshotResponse>('/api/monitoring/snapshot');
  },

  checkAllAssetsNow(): Promise<MonitoringSnapshotResponse> {
    return request<MonitoringSnapshotResponse>('/api/monitoring/check-all', {
      method: 'POST',
    });
  },

  getAssetHistory(id: number): Promise<{
    asset: NetworkAsset;
    history: TelemetryPoint[];
    logs: IncidentLog[];
  }> {
    return request(`/api/monitoring/assets/${id}/history`);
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

  runArpScan(subnet?: string, signal?: AbortSignal): Promise<ArpScanResult> {
    return request<ArpScanResult>('/api/discovery/scan', {
      method: 'POST',
      body: JSON.stringify({ subnet }),
      signal,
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

  // Asset Groups
  listGroups(): Promise<{ groups: AssetGroup[] }> {
    return request<{ groups: AssetGroup[] }>('/api/groups');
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
    const res = await fetch('/api/export/python-agent', { headers });
    if (!res.ok) {
      throw new Error('Não foi possível exportar o agente Python local.');
    }
    return res.text();
  },

  // ============================================================
  // NETPULSE 2.0 — AGENTE LOCAL DE SINCRONIZAÇÃO CLOUD
  // ============================================================

  getLocalAgentStatus(): Promise<LocalAgentStatusResponse> {
    return request<LocalAgentStatusResponse>('/api/agent/status');
  },

  activateLocalAgent(payload: {
    cloud_url: string;
    activation_code: string;
    installation_name?: string;
    allow_lan_http?: boolean;
  }): Promise<{ status: LocalAgentStatusResponse; message: string }> {
    return request<{ status: LocalAgentStatusResponse; message: string }>('/api/agent/activate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  syncLocalAgentNow(): Promise<{ status: LocalAgentStatusResponse }> {
    return request<{ status: LocalAgentStatusResponse }>('/api/agent/sync-now', {
      method: 'POST',
    });
  },

  updateLocalAgentSettings(payload: {
    enabled?: boolean;
    sync_interval_sec?: number;
  }): Promise<{ status: LocalAgentStatusResponse }> {
    return request<{ status: LocalAgentStatusResponse }>('/api/agent/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  disconnectLocalAgent(): Promise<{ status: LocalAgentStatusResponse; message: string }> {
    return request<{ status: LocalAgentStatusResponse; message: string }>(
      '/api/agent/disconnect',
      { method: 'POST' },
    );
  },

  // ============================================================
  // NETPULSE 2.0 — NETPULSE CLOUD (MULTI-TENANT CENTRAL)
  // ============================================================

  getCloudOverview(): Promise<CloudOverviewResponse> {
    return request<CloudOverviewResponse>('/api/cloud/overview');
  },

  listCloudClients(): Promise<{ clients: CloudClient[] }> {
    return request<{ clients: CloudClient[] }>('/api/cloud/clients');
  },

  createCloudClient(payload: CloudClientPayload): Promise<{ client: CloudClient }> {
    return request<{ client: CloudClient }>('/api/cloud/clients', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateCloudClient(
    id: number,
    payload: Partial<CloudClientPayload>,
  ): Promise<{ client: CloudClient }> {
    return request<{ client: CloudClient }>(`/api/cloud/clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteCloudClientAssets(
    clientId: number,
  ): Promise<{ deleted_count: number; client: CloudClient }> {
    return request<{ deleted_count: number; client: CloudClient }>(
      `/api/cloud/clients/${clientId}/assets`,
      {
        method: 'DELETE',
      },
    );
  },

  deleteCloudClient(id: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/cloud/clients/${id}`, {
      method: 'DELETE',
    });
  },

  listCloudActivationCodes(clientId?: number): Promise<{ codes: CloudActivationCode[] }> {
    const qs = clientId ? `?client_id=${clientId}` : '';
    return request<{ codes: CloudActivationCode[] }>(`/api/cloud/activation-codes${qs}`);
  },

  createCloudActivationCode(
    clientId: number,
    payload: { installation_name?: string; expires_in_hours?: number },
  ): Promise<CloudActivationCodeCreatedResponse> {
    return request<CloudActivationCodeCreatedResponse>(
      `/api/cloud/clients/${clientId}/activation-codes`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  revokeCloudActivationCode(codeId: number): Promise<{ revoked: boolean }> {
    return request<{ revoked: boolean }>(`/api/cloud/activation-codes/${codeId}`, {
      method: 'DELETE',
    });
  },

  listCloudInstallations(clientId?: number): Promise<{ installations: CloudInstallation[] }> {
    const qs = clientId ? `?client_id=${clientId}` : '';
    return request<{ installations: CloudInstallation[] }>(`/api/cloud/installations${qs}`);
  },

  updateCloudInstallation(
    id: number,
    nome: string,
  ): Promise<{ installation: CloudInstallation }> {
    return request<{ installation: CloudInstallation }>(`/api/cloud/installations/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ nome }),
    });
  },

  revokeCloudInstallation(id: number): Promise<{ revoked: boolean }> {
    return request<{ revoked: boolean }>(`/api/cloud/installations/${id}/revoke`, {
      method: 'POST',
    });
  },

  deleteCloudInstallation(id: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/cloud/installations/${id}`, {
      method: 'DELETE',
    });
  },

  listCloudRemoteAssets(params?: {
    clientId?: number;
    installationId?: number;
    grupo?: string;
    assetType?: string;
    status?: string;
    search?: string;
  }): Promise<{ assets: CloudRemoteAsset[] }> {
    const qs = new URLSearchParams();
    if (params?.clientId) qs.set('client_id', String(params.clientId));
    if (params?.installationId) qs.set('installation_id', String(params.installationId));
    if (params?.grupo && params.grupo !== 'todos') qs.set('grupo', params.grupo);
    if (params?.assetType && params.assetType !== 'todos') qs.set('asset_type', params.assetType);
    if (params?.status && params.status !== 'todos') qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ assets: CloudRemoteAsset[] }>(`/api/cloud/assets${suffix}`);
  },

  getCloudRemoteAssetTelemetry(
    remoteAssetId: number,
    limit = 60,
  ): Promise<{ asset: CloudRemoteAsset; points: CloudRemoteTelemetryPoint[] }> {
    return request<{ asset: CloudRemoteAsset; points: CloudRemoteTelemetryPoint[] }>(
      `/api/cloud/assets/${remoteAssetId}/telemetry?limit=${limit}`,
    );
  },

  deleteCloudRemoteAsset(remoteAssetId: number): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(`/api/cloud/assets/${remoteAssetId}`, {
      method: 'DELETE',
    });
  },

  listCloudRemoteIncidents(params?: {
    clientId?: number;
    installationId?: number;
    severity?: string;
    eventType?: string;
    search?: string;
    limit?: number;
  }): Promise<{ incidents: CloudRemoteIncident[] }> {
    const qs = new URLSearchParams();
    if (params?.clientId) qs.set('client_id', String(params.clientId));
    if (params?.installationId) qs.set('installation_id', String(params.installationId));
    if (params?.severity && params.severity !== 'todas') qs.set('severity', params.severity);
    if (params?.eventType && params.eventType !== 'todos') qs.set('event_type', params.eventType);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ incidents: CloudRemoteIncident[] }>(`/api/cloud/incidents${suffix}`);
  },

  getUserCloudClients(userId: number): Promise<{ client_ids: number[] }> {
    return request<{ client_ids: number[] }>(`/api/cloud/users/${userId}/clients`);
  },

  getCloudInstallationHardware(installationId: number): Promise<{
    installation: {
      id: number;
      nome: string;
      client_id: number;
      client_name: string;
      agent_version: string;
    };
    hardware: HostHardwareSnapshot | null;
    updated_at: string | null;
  }> {
    return request(`/api/cloud/installations/${installationId}/hardware`);
  },

  getHostHardware(): Promise<HostHardwareResponse> {
    return request<HostHardwareResponse>('/api/host/hardware');
  },

  refreshHostHardware(): Promise<HostHardwareResponse> {
    return request<HostHardwareResponse>('/api/host/hardware/refresh', {
      method: 'POST',
    });
  },

  setUserCloudClients(userId: number, clientIds: number[]): Promise<{ client_ids: number[] }> {
    return request<{ client_ids: number[] }>(`/api/cloud/users/${userId}/clients`, {
      method: 'PUT',
      body: JSON.stringify({ client_ids: clientIds }),
    });
  },
};
