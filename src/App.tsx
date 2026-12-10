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
import { SystemMonitorShell } from './components/SystemMonitorShell';
import { MonitoringView } from './components/MonitoringView';
import { MachineHardwareView } from './components/MachineHardwareView';
import { DiscoveryInventoryView } from './components/DiscoveryInventoryView';
import { AssetGroupsView } from './components/AssetGroupsView';
import { AssetDetailDrawer } from './components/AssetDetailDrawer';
import { AssetsView } from './components/AssetsView';
import { UsersView } from './components/UsersView';
import { LogsView } from './components/LogsView';
import { SystemSettingsView } from './components/SystemSettingsView';
import { useTheme } from './hooks/useTheme';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [booting, setBooting] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [isAgentShellMode, setIsAgentShellMode] = useState(false);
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

  const loadAuthStatus = useCallback(async () => {
    try {
      const status = await api.getAuthStatus();
      setNeedsAdminSetup(status.needsAdminSetup);
      setSmtpConfigured(status.smtpConfigured);

      // Modo Cliente (NETPULSE_MODE=agent): elimina login automaticamente em loopback/LAN privada (RFC 1918)
      if (status.appMode === 'agent' && status.autoAuthEligible) {
        try {
          const agentSession = await api.getAgentSession();
          setApiToken(agentSession.token);
          setUser(agentSession.user);
        } catch {
          // Mesmo se o token falhar, requireAuth no backend libera loopback/RFC 1918 no modo agent
        }
        setIsAgentShellMode(true);
      } else {
        setIsAgentShellMode(false);
      }
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  const fetchSnapshot = useCallback(async () => {
    try {
      const data = await api.getMonitoringSnapshot();
      setSnapshot(data);
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('Sessão')) {
        setApiToken(null);
        setUser(null);
      }
    } finally {
      setSnapshotLoading(false);
    }
  }, []);

  const fetchGroups = useCallback(async () => {
    try {
      const res = await api.listGroups();
      setGroups(res.groups);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    if (!user || isAgentShellMode) return;
    setSnapshotLoading(true);
    void fetchSnapshot();
    void fetchGroups();
    const timer = setInterval(() => {
      void fetchSnapshot();
    }, 3000);
    return () => clearInterval(timer);
  }, [user, isAgentShellMode, fetchSnapshot, fetchGroups]);

  function handleAuthenticated(session: AuthSessionResponse) {
    setApiToken(session.token);
    setUser(session.user);
    setNeedsAdminSetup(false);
    setSection('monitoring');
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
    if ((next === 'users' || next === 'settings') && !canManageUsers(user.role)) return;
    if (next === 'assets' && !canManageAssets(user.role)) return;
    setSection(next);
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm text-slate-600">Inicializando NetPulse Local...</p>
      </div>
    );
  }

  if (isAgentShellMode) {
    return <SystemMonitorShell theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (!user) {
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

  const selectedAsset: NetworkAsset | null =
    selectedAssetId !== null
      ? snapshot?.assets.find((a) => a.id === selectedAssetId) ?? null
      : null;

  let primaryAction: React.ReactNode = null;
  if (section === 'monitoring' && canManageAssets(user.role)) {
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
  } else if (section === 'inventory' && canManageAssets(user.role)) {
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
  } else if (section === 'groups' && canManageAssets(user.role)) {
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
  } else if (section === 'assets' && canManageAssets(user.role)) {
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
  } else if (section === 'users' && canManageUsers(user.role)) {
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
      user={user}
      activeSection={section}
      activeAlertCount={snapshot?.activeAlerts.length ?? 0}
      theme={theme}
      onToggleTheme={toggleTheme}
      onSelectSection={handleSelectSection}
      onLogout={handleLogout}
      primaryAction={primaryAction}
    >
      {section === 'monitoring' && (
        <MonitoringView
          snapshot={snapshot}
          groups={groups}
          loading={snapshotLoading}
          userRole={user.role}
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

      {section === 'hardware' && (
        <MachineHardwareView theme={theme} assets={snapshot?.assets ?? []} />
      )}

      {section === 'inventory' && (
        <DiscoveryInventoryView
          userRole={user.role}
          onMonitoringRefresh={async () => {
            await fetchSnapshot();
            await fetchGroups();
          }}
          createSignal={inventoryCreateSignal}
        />
      )}

      {section === 'groups' && (
        <AssetGroupsView
          userRole={user.role}
          createSignal={groupCreateSignal}
          onGroupsChanged={async () => {
            await fetchGroups();
            await fetchSnapshot();
          }}
        />
      )}

      {section === 'assets' && canManageAssets(user.role) && (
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

      {section === 'users' && canManageUsers(user.role) && (
        <UsersView currentUserId={user.id} createSignal={userCreateSignal} />
      )}

      {section === 'logs' && <LogsView userRole={user.role} />}

      {section === 'settings' && canManageUsers(user.role) && (
        <SystemSettingsView user={user} onSmtpUpdated={loadAuthStatus} />
      )}

      <AssetDetailDrawer
        asset={selectedAsset}
        theme={theme}
        onClose={() => setSelectedAssetId(null)}
      />
    </AppShell>
  );
}
