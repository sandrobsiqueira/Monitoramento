import React, { useCallback, useEffect, useState } from 'react';
import { Plus, UserPlus } from 'lucide-react';
import type {
  AssetGroup,
  AuthSessionResponse,
  MonitoringSnapshotResponse,
  NetworkAsset,
  UserRecord,
} from './types/models';
import { api, setApiToken } from './services/api';
import { canManageAssets, canManageUsers } from './utils/validation';
import { AuthScreen } from './components/AuthScreen';
import { AppShell, type AppSection } from './components/AppShell';
import { MonitoringView } from './components/MonitoringView';
import { DiscoveryInventoryView } from './components/DiscoveryInventoryView';
import { AssetGroupsView } from './components/AssetGroupsView';
import { AssetDetailDrawer } from './components/AssetDetailDrawer';
import { AssetsView } from './components/AssetsView';
import { UsersView } from './components/UsersView';
import { LogsView } from './components/LogsView';
import { HostHardwareView } from './components/HostHardwareView';
import { NetPulseCloudView } from './components/NetPulseCloudView';
import { SystemSettingsView } from './components/SystemSettingsView';
import { useTheme } from './hooks/useTheme';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [booting, setBooting] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [cloudEnabled, setCloudEnabled] = useState(true);
  const [localMonitoringEnabled, setLocalMonitoringEnabled] = useState(true);
  const [clientAgentMode, setClientAgentMode] = useState(false);
  const [user, setUser] = useState<UserRecord | null>(null);

  const [section, setSection] = useState<AppSection>('monitoring');
  const [snapshot, setSnapshot] = useState<MonitoringSnapshotResponse | null>(null);
  const [groups, setGroups] = useState<AssetGroup[]>([]);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(null);

  // Trigger counters to open create modals from the contextual top bar button
  const [assetCreateSignal, setAssetCreateSignal] = useState(0);
  const [inventoryCreateSignal, setInventoryCreateSignal] = useState(0);
  const [groupCreateSignal, setGroupCreateSignal] = useState(0);
  const [userCreateSignal, setUserCreateSignal] = useState(0);
  const [cloudClientCreateSignal, setCloudClientCreateSignal] = useState(0);

  const loadAuthStatus = useCallback(async () => {
    try {
      const status = await api.getAuthStatus();
      setNeedsAdminSetup(status.needsAdminSetup);
      setSmtpConfigured(status.smtpConfigured);
      setCloudEnabled(status.cloudEnabled !== false);
      setLocalMonitoringEnabled(status.localMonitoringEnabled !== false);
      const isAgent = Boolean(status.clientAgentMode);
      setClientAgentMode(isAgent);

      // No aplicativo dedicado do Cliente (NETPULSE_MODE=agent), entra direto sem tela de login
      if (isAgent) {
        try {
          const session = await api.createClientSession();
          setApiToken(session.token);
          setUser(session.user);
        } catch {
          // Mesmo em erro transitório, o backend em modo agent autentica loopback/LAN automaticamente
          setUser({
            id: 0,
            login_id: 'client-agent',
            full_name: 'NetPulse Client Agent',
            email: 'agent@local.lan',
            department: 'Monitoramento Cliente',
            role: 'admin',
            active: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }
        setSection('hardware');
      }
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    if (clientAgentMode) {
      document.title = 'System Monitor';
    }
  }, [clientAgentMode]);

  const fetchSnapshot = useCallback(async () => {
    try {
      const data = await api.getMonitoringSnapshot();
      setSnapshot(data);
    } catch (err: unknown) {
      if (!clientAgentMode && err instanceof Error && err.message.includes('Sessão')) {
        setApiToken(null);
        setUser(null);
      }
    } finally {
      setSnapshotLoading(false);
    }
  }, [clientAgentMode]);

  const fetchGroups = useCallback(async () => {
    try {
      const res = await api.listGroups();
      setGroups(res.groups);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    if (!user || !localMonitoringEnabled || clientAgentMode) return;
    setSnapshotLoading(true);
    void fetchSnapshot();
    void fetchGroups();
    const timer = setInterval(() => {
      void fetchSnapshot();
    }, 3000);
    return () => clearInterval(timer);
  }, [user, localMonitoringEnabled, clientAgentMode, fetchSnapshot, fetchGroups]);

  function handleAuthenticated(session: AuthSessionResponse) {
    setApiToken(session.token);
    setUser(session.user);
    setNeedsAdminSetup(false);
    setSection(localMonitoringEnabled ? 'monitoring' : 'cloud');
  }

  function handleLogout() {
    setApiToken(null);
    setUser(null);
    setSnapshot(null);
    setSelectedAssetId(null);
    void loadAuthStatus();
  }

  function handleSelectSection(next: AppSection) {
    if (!user) return;
    if (clientAgentMode) {
      if (next === 'hardware' || next === 'settings') {
        setSection(next);
      }
      return;
    }
    if ((next === 'users' || next === 'settings') && !canManageUsers(user.role)) return;
    if (next === 'assets' && !canManageAssets(user.role)) return;
    setSection(next);
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm text-slate-600">Inicializando NetPulse...</p>
      </div>
    );
  }

  if (!user && !clientAgentMode) {
    return (
      <AuthScreen
        needsAdminSetup={needsAdminSetup}
        smtpConfigured={smtpConfigured}
        theme={theme}
        onToggleTheme={toggleTheme}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const effectiveUser: UserRecord = user ?? {
    id: 0,
    login_id: 'client-agent',
    full_name: 'NetPulse Client Agent',
    email: 'agent@local.lan',
    department: 'Monitoramento Cliente',
    role: 'admin',
    active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const selectedAsset: NetworkAsset | null =
    selectedAssetId !== null
      ? snapshot?.assets.find((a) => a.id === selectedAssetId) ?? null
      : null;

  let primaryAction: React.ReactNode = null;
  if (clientAgentMode) {
    primaryAction = null;
  } else if (section === 'monitoring' && canManageAssets(effectiveUser.role)) {
    primaryAction = (
      <button
        type="button"
        onClick={() => {
          setSection('assets');
          setAssetCreateSignal((n) => n + 1);
        }}
        className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
        <span>Novo Ativo</span>
      </button>
    );
  } else if (section === 'inventory' && canManageAssets(effectiveUser.role)) {
    primaryAction = (
      <button
        type="button"
        onClick={() => setInventoryCreateSignal((n) => n + 1)}
        className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
        <span>Novo no Inventário</span>
      </button>
    );
  } else if (section === 'groups' && canManageAssets(effectiveUser.role)) {
    primaryAction = (
      <button
        type="button"
        onClick={() => setGroupCreateSignal((n) => n + 1)}
        className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
        <span>Novo Grupo</span>
      </button>
    );
  } else if (section === 'assets' && canManageAssets(effectiveUser.role)) {
    primaryAction = (
      <button
        type="button"
        onClick={() => setAssetCreateSignal((n) => n + 1)}
        className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
        <span>Novo Ativo</span>
      </button>
    );
  } else if (section === 'cloud' && canManageUsers(effectiveUser.role)) {
    primaryAction = (
      <button
        type="button"
        onClick={() => setCloudClientCreateSignal((n) => n + 1)}
        className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
        <span>Novo Cliente</span>
      </button>
    );
  } else if (section === 'users' && canManageUsers(effectiveUser.role)) {
    primaryAction = (
      <button
        type="button"
        onClick={() => setUserCreateSignal((n) => n + 1)}
        className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
      >
        <UserPlus className="w-4 h-4" aria-hidden="true" />
        <span>Novo Usuário</span>
      </button>
    );
  }

  return (
    <AppShell
      user={effectiveUser}
      activeSection={section}
      activeAlertCount={snapshot?.activeAlerts.length ?? 0}
      cloudEnabled={cloudEnabled}
      localMonitoringEnabled={localMonitoringEnabled}
      clientAgentMode={clientAgentMode}
      theme={theme}
      onToggleTheme={toggleTheme}
      onSelectSection={handleSelectSection}
      onLogout={handleLogout}
      primaryAction={primaryAction}
    >
      {section === 'hardware' && localMonitoringEnabled && (
        <HostHardwareView
          theme={theme}
          clientAgentMode={clientAgentMode}
          onOpenServerConfig={() => handleSelectSection('settings')}
        />
      )}

      {section === 'cloud' && cloudEnabled && (
        <NetPulseCloudView
          user={effectiveUser}
          theme={theme}
          createClientSignal={cloudClientCreateSignal}
        />
      )}

      {section === 'monitoring' && localMonitoringEnabled && (
        <MonitoringView
          snapshot={snapshot}
          groups={groups}
          loading={snapshotLoading}
          userRole={effectiveUser.role}
          onRefresh={async () => {
            const fresh = await api.checkAllAssetsNow();
            setSnapshot(fresh);
          }}
          onToggleEngine={async (running) => {
            await api.setEngineRunning(running);
            await fetchSnapshot();
          }}
          onManualPing={async (assetId) => {
            await api.triggerManualPing(assetId);
            await fetchSnapshot();
          }}
          onSimulateFault={async (assetId, offline) => {
            await api.simulateAssetFault(assetId, offline);
            await fetchSnapshot();
          }}
          onDismissAlert={async (assetId) => {
            await api.dismissAlert(assetId);
            await fetchSnapshot();
          }}
          onSelectAsset={(asset) => setSelectedAssetId(asset.id)}
          onGoToAssets={() => handleSelectSection('assets')}
        />
      )}

      {section === 'inventory' && (
        <DiscoveryInventoryView
          userRole={effectiveUser.role}
          onMonitoringRefresh={async () => {
            await fetchSnapshot();
            await fetchGroups();
          }}
          createSignal={inventoryCreateSignal}
        />
      )}

      {section === 'groups' && (
        <AssetGroupsView
          userRole={effectiveUser.role}
          createSignal={groupCreateSignal}
          onGroupsChanged={async () => {
            await fetchGroups();
            await fetchSnapshot();
          }}
        />
      )}

      {section === 'assets' && canManageAssets(effectiveUser.role) && (
        <AssetsView
          assets={snapshot?.assets ?? []}
          groups={groups}
          onRefresh={async () => {
            await fetchSnapshot();
            await fetchGroups();
          }}
          onNavigateSection={handleSelectSection}
          createSignal={assetCreateSignal}
        />
      )}

      {section === 'users' && canManageUsers(effectiveUser.role) && (
        <UsersView currentUserId={effectiveUser.id} createSignal={userCreateSignal} />
      )}

      {section === 'logs' && <LogsView userRole={effectiveUser.role} />}

      {section === 'settings' && (clientAgentMode || canManageUsers(effectiveUser.role)) && (
        <SystemSettingsView
          user={effectiveUser}
          localMonitoringEnabled={localMonitoringEnabled}
          clientAgentMode={clientAgentMode}
          onSmtpUpdated={loadAuthStatus}
        />
      )}

      <AssetDetailDrawer
        asset={selectedAsset}
        theme={theme}
        onClose={() => setSelectedAssetId(null)}
      />
    </AppShell>
  );
}
