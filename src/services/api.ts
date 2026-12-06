import type {
  ArpScanResult,
  AuthSessionResponse,
  AuthStatusResponse,
  EmailOutboxItem,
  IncidentLog,
  InventoryAsset,
  InventoryAssetPayload,
  LocalSubnetOption,
  MonitoringSnapshotResponse,
  NetworkAsset,
  SmtpSettingsPublic,
  SmtpSettingsUpdatePayload,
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
  listAssets(): Promise<{ assets: NetworkAsset[] }> {
    return request<{ assets: NetworkAsset[] }>('/api/assets');
  },

  createAsset(payload: {
    name: string;
    asset_type: string;
    ip_address: string;
    location: string;
    alert_mode: string;
    alert_email: string;
    check_interval_sec: number;
    cpu_threshold: number;
    temp_threshold: number;
    ping_threshold_ms: number;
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
      location: string;
      alert_mode: string;
      alert_email: string;
      check_interval_sec: number;
      cpu_threshold: number;
      temp_threshold: number;
      ping_threshold_ms: number;
      monitoring_enabled: boolean;
    }>,
  ): Promise<{ asset: NetworkAsset }> {
    return request<{ asset: NetworkAsset }>(`/api/assets/${id}`, {
      method: 'PUT',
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

  runArpScan(subnet?: string): Promise<ArpScanResult> {
    return request<ArpScanResult>('/api/discovery/scan', {
      method: 'POST',
      body: JSON.stringify({ subnet }),
    });
  },

  listInventory(): Promise<{ assets: InventoryAsset[] }> {
    return request<{ assets: InventoryAsset[] }>('/api/inventory');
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
};
