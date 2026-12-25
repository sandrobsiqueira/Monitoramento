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
import { PainelNocView } from './components/PainelNocView';
import { useTheme } from './hooks/useTheme';
import {
  isPainelPathname,
  isRoleRestrictedToPainel,
  resolvePostLoginPathname,
} from './utils/painelNoc';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [booting, setBooting] = useState(true);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [isAgentShellMode, setIsAgentShellMode] = useState(false);
  const [user, setUser] = useState<UserRecord | null>(null);
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  );

  const [section, setSection] = useState<AppSection>('monitoring');
  const [snapshot, setSnapshot] = useState<MonitoringSnapshotResponse | null>(null);
  const [groups, setGroups] = useState<AssetGroup[]>([]);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(null);
  const [painelPaused, setPainelPaused] = useState(false);
  const [painelRefreshSignal, setPainelRefreshSignal] = useState(0);

  // Trigger counters to open create modals from the contextual top bar button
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
        // Restaura sessão ativa via cookie HttpOnly (suporta abrir /painel em nova aba e F5 no telão)
        try {
          const me = await api.getCurrentSession();
          setUser(me.user);
        } catch {
          // Sem sessão ativa — mantém tela de login
        }
      }
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    const handlePopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Perfil "monitoramento" tem acesso exclusivo à rota /painel
  useEffect(() => {
    if (!user || isAgentShellMode) return;
    if (isRoleRestrictedToPainel(user.role) && !isPainelPathname(pathname)) {
      window.history.replaceState(null, '', '/painel');
      setPathname('/painel');
    }
  }, [user, isAgentShellMode, pathname]);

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

  const isPainelRoute = Boolean(
    user && !isAgentShellMode && (isRoleRestrictedToPainel(user.role) || isPainelPathname(pathname)),
  );

  useEffect(() => {
    if (!user || isAgentShellMode) return;
    if (isPainelRoute) {
      // A rota /painel gerencia seu próprio loop resiliente de 5s (setTimeout encadeado)
      setSnapshotLoading((prev) => (snapshot === null ? true : prev));
      return;
    }
    setSnapshotLoading(true);
    void fetchSnapshot();
    void fetchGroups();
    const timer = setInterval(() => {
      void fetchSnapshot();
    }, 3000);
    return () => clearInterval(timer);
  }, [user, isAgentShellMode, isPainelRoute, fetchSnapshot, fetchGroups]);

  function handleAuthenticated(session: AuthSessionResponse) {
    setApiToken(session.token);
    setUser(session.user);
    setNeedsAdminSetup(false);
    const targetPath = resolvePostLoginPathname(session.user.role, window.location.pathname);
    if (window.location.pathname !== targetPath) {
      window.history.replaceState(null, '', targetPath);
    }
    setPathname(targetPath);
    setSection('monitoring');
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // ignore network error during logout
    }
    setApiToken(null);
    setUser(null);
    setSnapshot(null);
    setSelectedAssetId(null);
    try {
      const status = await api.getAuthStatus();
      setNeedsAdminSetup(status.needsAdminSetup);
      setSmtpConfigured(status.smtpConfigured);
    } catch {
      // ignore
    }
  }

  function handleSelectSection(next: AppSection) {
    if (!user) return;
    if (isRoleRestrictedToPainel(user.role)) return;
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

  // Rota /painel (Wallboard NOC sem sidebar padrão) — obrigatória para perfil "monitoramento"
  if (isRoleRestrictedToPainel(user.role) || isPainelPathname(pathname)) {
    return (
      <>
        <PainelNocView
          user={user}
          snapshot={snapshot}
          groups={groups}
          loading={snapshotLoading}
          theme={theme}
          onToggleTheme={toggleTheme}
          onLogout={handleLogout}
          onSnapshotUpdated={(fresh) => {
            setSnapshot(fresh);
            setSnapshotLoading(false);
          }}
          onGroupsUpdated={(freshGroups) => {
            setGroups(freshGroups);
          }}
          onSessionExpired={() => {
            setApiToken(null);
            setUser(null);
          }}
          onToggleEngine={async (running) => {
            await api.setEngineRunning(running);
          }}
          onSelectAsset={(asset) => setSelectedAssetId(asset.id)}
          onPausedChange={setPainelPaused}
          onRefreshTick={() => setPainelRefreshSignal((n) => n + 1)}
        />
        <AssetDetailDrawer
          asset={selectedAsset}
          theme={theme}
          onClose={() => setSelectedAssetId(null)}
          paused={painelPaused}
          refreshSignal={painelRefreshSignal}
          refreshIntervalMs={5000}
        />
      </>
    );
  }

  let primaryAction: React.ReactNode = null;
  if (section === 'inventory' && canManageAssets(user.role)) {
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
        />
      )}

      {section === 'users' && canManageUsers(user.role) && (
        <UsersView currentUserId={user.id} createSignal={userCreateSignal} />
      )}

      {section === 'logs' && <LogsView userRole={user.role} />}

      {section === 'settings' && canManageUsers(user.role) && (
        <SystemSettingsView
          user={user}
          onSmtpUpdated={loadAuthStatus}
          onSystemRestored={async () => {
            await Promise.all([fetchSnapshot(), fetchGroups(), loadAuthStatus()]);
          }}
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
