import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  KeyRound,
  Layers,
  Loader2,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AssetType,
  CloudActivationCode,
  CloudClient,
  CloudClientStatus,
  CloudInstallation,
  CloudOverviewResponse,
  CloudRemoteAsset,
  CloudRemoteIncident,
  CloudRemoteTelemetryPoint,
  HostHardwareSnapshot,
  UserRecord,
} from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { api } from '../services/api';
import { assetTypeLabel, canManageUsers, formatDuration, getAssetStatusDisplay } from '../utils/validation';
import { HostHardwareDashboard } from './HostHardwareView';

type CloudTab = 'overview' | 'clients' | 'installations' | 'assets' | 'incidents';

interface NetPulseCloudViewProps {
  user: UserRecord;
  theme: ThemeMode;
  createClientSignal?: number;
}

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR');
}

function formatUptime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '—';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function NetPulseCloudView({
  user,
  theme,
  createClientSignal = 0,
}: NetPulseCloudViewProps) {
  const isAdmin = canManageUsers(user.role);
  const isDark = theme === 'dark';

  const [tab, setTab] = useState<CloudTab>('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [overview, setOverview] = useState<CloudOverviewResponse | null>(null);
  const [clients, setClients] = useState<CloudClient[]>([]);
  const [installations, setInstallations] = useState<CloudInstallation[]>([]);
  const [codes, setCodes] = useState<CloudActivationCode[]>([]);
  const [remoteAssets, setRemoteAssets] = useState<CloudRemoteAsset[]>([]);
  const [remoteIncidents, setRemoteIncidents] = useState<CloudRemoteIncident[]>([]);

  // Filtros combinados (nunca misturando ativos sem contexto de cliente/instalação)
  const [filterClientId, setFilterClientId] = useState<string>('todos');
  const [filterInstallationId, setFilterInstallationId] = useState<string>('todas');
  const [filterGroup, setFilterGroup] = useState<string>('todos');
  const [filterCategory, setFilterCategory] = useState<string>('todos');
  const [filterStatus, setFilterStatus] = useState<string>('todos');
  const [filterSeverity, setFilterSeverity] = useState<string>('todas');
  const [search, setSearch] = useState('');

  // Modal Cliente
  const [clientModalOpen, setClientModalOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<CloudClient | null>(null);
  const [clientNome, setClientNome] = useState('');
  const [clientDoc, setClientDoc] = useState('');
  const [clientStatus, setClientStatus] = useState<CloudClientStatus>('ativo');
  const [clientObs, setClientObs] = useState('');
  const [savingClient, setSavingClient] = useState(false);

  // Modal Código de Ativação
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [codeClientId, setCodeClientId] = useState<string>('');
  const [codeInstName, setCodeInstName] = useState('');
  const [codeHours, setCodeHours] = useState(24);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [generatedCodeOnce, setGeneratedCodeOnce] = useState<{
    code: string;
    clientName: string;
    expiresAt: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Modal Permissões Multi-Tenant (Admin)
  const [tenantModalOpen, setTenantModalOpen] = useState(false);
  const [allUsers, setAllUsers] = useState<UserRecord[]>([]);
  const [selectedTenantUserId, setSelectedTenantUserId] = useState<number | null>(null);
  const [selectedTenantClientIds, setSelectedTenantClientIds] = useState<number[]>([]);
  const [savingTenantAccess, setSavingTenantAccess] = useState(false);

  // Modal Telemetria Remota
  const [telemetryAsset, setTelemetryAsset] = useState<CloudRemoteAsset | null>(null);
  const [telemetryPoints, setTelemetryPoints] = useState<CloudRemoteTelemetryPoint[]>([]);
  const [loadingTelemetry, setLoadingTelemetry] = useState(false);

  // Modal Hardware Completo da Instalação Cliente (LibreHardwareMonitor)
  const [instHwModal, setInstHwModal] = useState<{
    installationName: string;
    clientName: string;
    hardware: HostHardwareSnapshot | null;
    loading: boolean;
  } | null>(null);

  const [revokingInstId, setRevokingInstId] = useState<number | null>(null);
  const [confirmDeleteInstId, setConfirmDeleteInstId] = useState<number | null>(null);
  const [deletingInstId, setDeletingInstId] = useState<number | null>(null);

  // Exclusão guiada de Cliente (exige apagar ativos primeiro) & Exclusão de Ativos Remotos
  const [deleteClientTarget, setDeleteClientTarget] = useState<CloudClient | null>(null);
  const [clearingClientAssets, setClearingClientAssets] = useState(false);
  const [deletingClient, setDeletingClient] = useState(false);
  const [confirmDeleteAssetId, setConfirmDeleteAssetId] = useState<number | null>(null);
  const [deletingAssetId, setDeletingAssetId] = useState<number | null>(null);
  const [confirmClearFilteredAssets, setConfirmClearFilteredAssets] = useState(false);

  const loadAllCloudData = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const numericClient = filterClientId !== 'todos' ? Number(filterClientId) : undefined;
        const numericInst =
          filterInstallationId !== 'todas' ? Number(filterInstallationId) : undefined;

        const [ovRes, instRes, assetsRes, incRes, codesRes] = await Promise.all([
          api.getCloudOverview(),
          api.listCloudInstallations(numericClient),
          api.listCloudRemoteAssets({
            clientId: numericClient,
            installationId: numericInst,
            grupo: filterGroup,
            assetType: filterCategory,
            status: filterStatus,
            search: search.trim() || undefined,
          }),
          api.listCloudRemoteIncidents({
            clientId: numericClient,
            installationId: numericInst,
            severity: filterSeverity,
            search: search.trim() || undefined,
          }),
          isAdmin ? api.listCloudActivationCodes(numericClient) : Promise.resolve({ codes: [] }),
        ]);

        setOverview(ovRes);
        setClients(ovRes.clients);
        setInstallations(instRes.installations);
        setRemoteAssets(assetsRes.assets);
        setRemoteIncidents(incRes.incidents);
        setCodes(codesRes.codes);
      } catch (err: unknown) {
        if (!silent) {
          setFeedback({
            type: 'error',
            text: err instanceof Error ? err.message : 'Erro ao carregar dados do NetPulse Cloud.',
          });
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [
      filterClientId,
      filterInstallationId,
      filterGroup,
      filterCategory,
      filterStatus,
      filterSeverity,
      search,
      isAdmin,
    ],
  );

  useEffect(() => {
    void loadAllCloudData(false);
    const timer = setInterval(() => {
      void loadAllCloudData(true);
    }, 8000);
    return () => clearInterval(timer);
  }, [loadAllCloudData]);

  useEffect(() => {
    if (createClientSignal > 0 && isAdmin) {
      openCreateClientModal();
    }
  }, [createClientSignal, isAdmin]);

  // Grupos distintos encontrados nos ativos remotos
  const availableGroups = useMemo(() => {
    const set = new Set<string>();
    for (const a of remoteAssets) {
      if (a.grupo_nome) set.add(a.grupo_nome);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [remoteAssets]);

  const filteredInstallationsForSelect = useMemo(() => {
    if (filterClientId === 'todos') return installations;
    return installations.filter((i) => String(i.client_id) === filterClientId);
  }, [installations, filterClientId]);

  function openCreateClientModal() {
    setEditingClient(null);
    setClientNome('');
    setClientDoc('');
    setClientStatus('ativo');
    setClientObs('');
    setClientModalOpen(true);
  }

  function openEditClientModal(client: CloudClient) {
    setEditingClient(client);
    setClientNome(client.nome);
    setClientDoc(client.documento_ref);
    setClientStatus(client.status);
    setClientObs(client.observacoes);
    setClientModalOpen(true);
  }

  async function handleSaveClient(e: React.FormEvent) {
    e.preventDefault();
    setSavingClient(true);
    setFeedback(null);
    try {
      if (editingClient) {
        await api.updateCloudClient(editingClient.id, {
          nome: clientNome.trim(),
          documento_ref: clientDoc.trim(),
          status: clientStatus,
          observacoes: clientObs.trim(),
        });
        setFeedback({ type: 'success', text: `Cliente "${clientNome.trim()}" atualizado.` });
      } else {
        await api.createCloudClient({
          nome: clientNome.trim(),
          documento_ref: clientDoc.trim(),
          status: clientStatus,
          observacoes: clientObs.trim(),
        });
        setFeedback({ type: 'success', text: `Cliente "${clientNome.trim()}" cadastrado com sucesso.` });
      }
      setClientModalOpen(false);
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar cliente.',
      });
    } finally {
      setSavingClient(false);
    }
  }

  function openGenerateCodeModal(preselectedClientId?: number) {
    setGeneratedCodeOnce(null);
    setCopiedCode(false);
    setCodeInstName('');
    setCodeHours(24);
    const activeClient =
      preselectedClientId ?? clients.find((c) => c.status === 'ativo')?.id ?? clients[0]?.id;
    setCodeClientId(activeClient ? String(activeClient) : '');
    setCodeModalOpen(true);
  }

  async function handleGenerateCode(e: React.FormEvent) {
    e.preventDefault();
    if (!codeClientId) return;
    setGeneratingCode(true);
    setFeedback(null);
    try {
      const res = await api.createCloudActivationCode(Number(codeClientId), {
        installation_name: codeInstName.trim() || undefined,
        expires_in_hours: codeHours,
      });
      setGeneratedCodeOnce({
        code: res.activation_code,
        clientName: res.record.client_name || '',
        expiresAt: res.record.expires_at,
      });
      await loadAllCloudData(true);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao gerar código de ativação.',
      });
    } finally {
      setGeneratingCode(false);
    }
  }

  async function handleRevokeCode(codeId: number) {
    try {
      await api.revokeCloudActivationCode(codeId);
      setFeedback({ type: 'success', text: 'Código de ativação revogado.' });
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao revogar código.',
      });
    }
  }

  async function handleRevokeInstallation(inst: CloudInstallation) {
    try {
      await api.revokeCloudInstallation(inst.id);
      setRevokingInstId(null);
      setFeedback({
        type: 'success',
        text: `Instalação "${inst.nome}" revogada. A credencial do agente foi bloqueada imediatamente.`,
      });
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao revogar instalação.',
      });
    }
  }

  async function handleDeleteInstallation(inst: CloudInstallation) {
    setDeletingInstId(inst.id);
    setFeedback(null);
    try {
      await api.deleteCloudInstallation(inst.id);
      setConfirmDeleteInstId(null);
      if (filterInstallationId === String(inst.id)) {
        setFilterInstallationId('todas');
      }
      setFeedback({
        type: 'success',
        text: `Instalação "${inst.nome}" removida com sucesso.`,
      });
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao excluir instalação.',
      });
    } finally {
      setDeletingInstId(null);
    }
  }

  async function handleDeleteRemoteAsset(asset: CloudRemoteAsset) {
    setDeletingAssetId(asset.id);
    setFeedback(null);
    try {
      await api.deleteCloudRemoteAsset(asset.id);
      setConfirmDeleteAssetId(null);
      setFeedback({
        type: 'success',
        text: `Ativo remoto "${asset.name}" (${asset.ip_address}) excluído.`,
      });
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao excluir ativo remoto.',
      });
    } finally {
      setDeletingAssetId(null);
    }
  }

  async function handleClearClientAssets(client: CloudClient) {
    setClearingClientAssets(true);
    setFeedback(null);
    try {
      const res = await api.deleteCloudClientAssets(client.id);
      setConfirmClearFilteredAssets(false);
      if (deleteClientTarget && deleteClientTarget.id === client.id) {
        setDeleteClientTarget(res.client);
      }
      setFeedback({
        type: 'success',
        text: `${res.deleted_count} ativo(s) remoto(s) do cliente "${client.nome}" foram apagados. O cliente agora pode ser excluído.`,
      });
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao apagar ativos do cliente.',
      });
    } finally {
      setClearingClientAssets(false);
    }
  }

  async function handleConfirmDeleteClient() {
    if (!deleteClientTarget) return;
    setDeletingClient(true);
    setFeedback(null);
    try {
      const targetName = deleteClientTarget.nome;
      const targetId = deleteClientTarget.id;
      await api.deleteCloudClient(targetId);
      setDeleteClientTarget(null);
      if (filterClientId === String(targetId)) {
        setFilterClientId('todos');
        setFilterInstallationId('todas');
      }
      setFeedback({
        type: 'success',
        text: `Cliente "${targetName}" excluído permanentemente.`,
      });
      await loadAllCloudData(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao excluir cliente.',
      });
    } finally {
      setDeletingClient(false);
    }
  }

  async function openTenantAccessModal() {
    setTenantModalOpen(true);
    try {
      const res = await api.listUsers();
      const nonAdmins = res.users.filter((u) => u.role !== 'admin');
      setAllUsers(nonAdmins);
      if (nonAdmins.length > 0) {
        const firstId = nonAdmins[0].id;
        setSelectedTenantUserId(firstId);
        const assigned = await api.getUserCloudClients(firstId);
        setSelectedTenantClientIds(assigned.client_ids);
      } else {
        setSelectedTenantUserId(null);
        setSelectedTenantClientIds([]);
      }
    } catch {
      // ignore
    }
  }

  async function handleSelectTenantUser(userId: number) {
    setSelectedTenantUserId(userId);
    try {
      const res = await api.getUserCloudClients(userId);
      setSelectedTenantClientIds(res.client_ids);
    } catch {
      setSelectedTenantClientIds([]);
    }
  }

  async function handleSaveTenantAccess() {
    if (!selectedTenantUserId) return;
    setSavingTenantAccess(true);
    try {
      await api.setUserCloudClients(selectedTenantUserId, selectedTenantClientIds);
      setFeedback({
        type: 'success',
        text: 'Permissões de isolamento multi-tenant atualizadas com sucesso.',
      });
      setTenantModalOpen(false);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar permissões do usuário.',
      });
    } finally {
      setSavingTenantAccess(false);
    }
  }

  async function openInstallationHardware(inst: CloudInstallation) {
    setInstHwModal({
      installationName: inst.nome,
      clientName: inst.client_name,
      hardware: null,
      loading: true,
    });
    try {
      const res = await api.getCloudInstallationHardware(inst.id);
      setInstHwModal({
        installationName: res.installation.nome,
        clientName: res.installation.client_name,
        hardware: res.hardware,
        loading: false,
      });
    } catch {
      setInstHwModal({
        installationName: inst.nome,
        clientName: inst.client_name,
        hardware: null,
        loading: false,
      });
    }
  }

  async function openAssetTelemetry(asset: CloudRemoteAsset) {
    setTelemetryAsset(asset);
    setTelemetryPoints([]);
    setLoadingTelemetry(true);
    try {
      const res = await api.getCloudRemoteAssetTelemetry(asset.id, 60);
      setTelemetryPoints(res.points);
    } catch {
      setTelemetryPoints([]);
    } finally {
      setLoadingTelemetry(false);
    }
  }

  if (loading && !overview) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        <span>Carregando NetPulse Cloud...</span>
      </div>
    );
  }

  const summary = overview?.summary;

  return (
    <div className="space-y-5">
      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300'
          }`}
        >
          <span className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Tabs + Ações rápidas */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl w-fit">
          {(
            [
              { id: 'overview', label: 'Visão Consolidada', icon: Cloud },
              { id: 'clients', label: `Clientes (${clients.length})`, icon: Building2 },
              { id: 'installations', label: `Instalações & Agentes (${installations.length})`, icon: KeyRound },
              { id: 'assets', label: `Equipamentos (${remoteAssets.length})`, icon: Server },
              { id: 'incidents', label: `Incidentes (${remoteIncidents.length})`, icon: AlertTriangle },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAllCloudData(false)}
            disabled={refreshing}
            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>

          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => openGenerateCodeModal()}
                disabled={clients.length === 0}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Gerar Código de Ativação</span>
              </button>
              <button
                type="button"
                onClick={openTenantAccessModal}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Users className="w-3.5 h-3.5" />
                <span>Acesso Multi-Tenant</span>
              </button>
              <button
                type="button"
                onClick={openCreateClientModal}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Novo Cliente</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Clientes Autorizados</p>
            <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
              {summary.clients_active}
              <span className="text-xs font-normal text-slate-400 ml-1">/ {summary.clients_total}</span>
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Isolamento multi-tenant ativo</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Agentes Conectados</p>
            <p className="mt-1 text-2xl font-bold text-emerald-600 tabular-nums">
              {summary.installations_online}
              <span className="text-xs font-normal text-slate-400 ml-1">/ {summary.installations_total}</span>
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {summary.installations_offline} offline · {summary.installations_revoked} revogado(s)
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Equipamentos Remotos</p>
            <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
              {summary.remote_assets_total}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              <span className="text-emerald-600 font-semibold">{summary.remote_assets_online} OK</span>
              {' · '}
              <span className="text-amber-600 font-semibold">{summary.remote_assets_alerta} alerta</span>
              {' · '}
              <span className="text-red-600 font-semibold">{summary.remote_assets_offline} offline</span>
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Incidentes (24h)</p>
            <p className="mt-1 text-2xl font-bold text-red-600 tabular-nums">
              {summary.open_incidents_24h}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Eventos críticos e alertas recebidos</p>
          </div>
        </div>
      )}

      {/* TAB 1: VISÃO CONSOLIDADA POR CLIENTE (SEM MISTURAR TENANTS) */}
      {tab === 'overview' && (
        <div className="space-y-4">
          {clients.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center space-y-3">
              <Cloud className="w-10 h-10 text-sky-500 mx-auto" />
              <h3 className="text-base font-semibold text-slate-900">
                Nenhum cliente configurado no NetPulse Cloud
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Cadastre um cliente, gere um código temporário de ativação e conecte suas instalações remotas via HTTPS (mesmo atrás de CGNAT, sem VPN nem abertura de portas).
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openCreateClientModal}
                  className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Cadastrar Primeiro Cliente</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {clients.map((client) => (
                <div
                  key={client.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4 hover:border-sky-300 transition-colors"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-sky-600 shrink-0" />
                        <h3 className="text-sm font-bold text-slate-900 truncate">{client.nome}</h3>
                      </div>
                      {client.documento_ref && (
                        <p className="mt-0.5 text-[11px] font-mono text-slate-500">
                          Ref: {client.documento_ref}
                        </p>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                        client.status === 'ativo'
                          ? 'bg-emerald-50 text-emerald-700'
                          : client.status === 'suspenso'
                            ? 'bg-red-50 text-red-700'
                            : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {client.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-slate-50 border border-slate-100 p-2">
                      <p className="text-[10px] text-slate-500">Agentes Online</p>
                      <p className="text-sm font-bold text-emerald-600 tabular-nums">
                        {client.online_installations_count}/{client.installations_count}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-100 p-2">
                      <p className="text-[10px] text-slate-500">Equipamentos</p>
                      <p className="text-sm font-bold text-slate-900 tabular-nums">
                        {client.assets_count}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-100 p-2">
                      <p className="text-[10px] text-slate-500">Offline</p>
                      <p
                        className={`text-sm font-bold tabular-nums ${
                          client.offline_assets_count > 0 ? 'text-red-600' : 'text-slate-600'
                        }`}
                      >
                        {client.offline_assets_count}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => {
                        setFilterClientId(String(client.id));
                        setFilterInstallationId('todas');
                        setTab('assets');
                      }}
                      className="text-xs font-semibold text-sky-600 hover:text-sky-700 cursor-pointer"
                    >
                      Ver Equipamentos →
                    </button>
                    {isAdmin && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openGenerateCodeModal(client.id)}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-slate-100 cursor-pointer"
                          title="Gerar código de ativação"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>Código</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditClientModal(client)}
                          className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer inline-flex items-center"
                          title="Editar cliente"
                          aria-label={`Editar cliente ${client.nome}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteClientTarget(client)}
                          className="p-1.5 rounded-md border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer inline-flex items-center"
                          title={
                            client.assets_count > 0
                              ? `Apagar ativos e excluir cliente (${client.assets_count} ativo(s))`
                              : 'Excluir cliente'
                          }
                          aria-label={`Excluir cliente ${client.nome}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CLIENTES */}
      {tab === 'clients' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Gerenciamento de Clientes ({clients.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Cadastre, edite ou remova clientes (a exclusão é liberada após apagar os ativos vinculados)
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={openCreateClientModal}
                className="min-h-[34px] px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Novo Cliente</span>
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-3 px-4 font-semibold">Cliente</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Instalações (Online/Total)</th>
                  <th className="py-3 px-4 font-semibold">Equipamentos</th>
                  <th className="py-3 px-4 font-semibold">Cadastro</th>
                  {isAdmin && <th className="py-3 px-4 font-semibold text-right">Ações</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {clients.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900">{c.nome}</p>
                      <p className="text-[11px] font-mono text-slate-400">{c.client_uid}</p>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                          c.status === 'ativo'
                            ? 'bg-emerald-50 text-emerald-700'
                            : c.status === 'suspenso'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {c.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums">
                      {c.online_installations_count} / {c.installations_count}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums">
                      {c.assets_count} ({c.offline_assets_count} offline)
                    </td>
                    <td className="py-3 px-4 text-slate-500">{formatDateBr(c.created_at)}</td>
                    {isAdmin && (
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openGenerateCodeModal(c.id)}
                          className="px-2.5 py-1 rounded-md border border-sky-200 bg-sky-50 text-sky-700 font-medium hover:bg-sky-100 cursor-pointer"
                        >
                          Gerar Código
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditClientModal(c)}
                          className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer inline-flex items-center"
                          title="Editar cliente"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteClientTarget(c)}
                          className="p-1.5 rounded-md border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer inline-flex items-center"
                          title={
                            c.assets_count > 0
                              ? `Apagar ativos e excluir cliente (${c.assets_count} ativo(s))`
                              : 'Excluir cliente'
                          }
                          aria-label={`Excluir cliente ${c.nome}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {clients.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      Nenhum cliente encontrado.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: INSTALAÇÕES, AGENTES & CÓDIGOS DE ATIVAÇÃO */}
      {tab === 'installations' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Instalações e Agentes Vinculados
              </h3>
              <select
                value={filterClientId}
                onChange={(e) => {
                  setFilterClientId(e.target.value);
                  setFilterInstallationId('todas');
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 text-xs"
              >
                <option value="todos">Todos os Clientes</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome}
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Cliente / Instalação</th>
                    <th className="py-2.5 px-4 font-semibold">Agente / Versão</th>
                    <th className="py-2.5 px-4 font-semibold">Status</th>
                    <th className="py-2.5 px-4 font-semibold">Último Contato</th>
                    <th className="py-2.5 px-4 font-semibold">IP de Origem</th>
                    <th className="py-2.5 px-4 font-semibold">Ativos</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {installations.map((inst) => (
                    <tr key={inst.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">{inst.nome}</p>
                        <p className="text-[11px] text-sky-700 font-medium">{inst.client_name}</p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-mono text-slate-800">{inst.agent_id}</p>
                        <p className="text-[11px] text-slate-500">
                          v{inst.agent_version} {inst.hostname ? `· ${inst.hostname}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            inst.status === 'online'
                              ? 'bg-emerald-50 text-emerald-700'
                              : inst.status === 'revogada'
                                ? 'bg-red-50 text-red-700'
                                : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {inst.status === 'online' ? (
                            <Wifi className="w-3 h-3" />
                          ) : inst.status === 'revogada' ? (
                            <Ban className="w-3 h-3" />
                          ) : (
                            <WifiOff className="w-3 h-3" />
                          )}
                          <span className="capitalize">{inst.status}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">
                        {formatDateBr(inst.last_contact_at)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">
                        {inst.last_source_ip || '—'}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">
                        {inst.assets_count} ({inst.offline_assets_count} off)
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => void openInstallationHardware(inst)}
                          className="px-2.5 py-1 rounded-md border border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 font-medium inline-flex items-center gap-1 cursor-pointer"
                          title="Ver dashboard completo de hardware (LibreHardwareMonitor)"
                        >
                          <Cpu className="w-3.5 h-3.5" />
                          <span>Hardware</span>
                        </button>
                        {isAdmin &&
                          (inst.status !== 'revogada' ? (
                            revokingInstId === inst.id ? (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleRevokeInstallation(inst)}
                                  className="px-2 py-1 rounded bg-red-600 text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRevokingInstId(null)}
                                  className="px-2 py-1 rounded border border-slate-200 text-[11px] cursor-pointer"
                                >
                                  Cancelar
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setRevokingInstId(inst.id)}
                                className="px-2.5 py-1 rounded-md border border-red-200 text-red-700 hover:bg-red-50 font-medium cursor-pointer"
                              >
                                Revogar
                              </button>
                            )
                          ) : (
                            <span className="text-[11px] text-slate-400">Revogada</span>
                          ))}
                        {isAdmin && inst.assets_count === 0 && (
                          confirmDeleteInstId === inst.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingInstId === inst.id}
                                onClick={() => void handleDeleteInstallation(inst)}
                                className="px-2 py-1 rounded bg-red-600 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {deletingInstId === inst.id ? 'Excluindo...' : 'Confirmar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteInstId(null)}
                                className="px-2 py-1 rounded border border-slate-200 text-[11px] cursor-pointer"
                              >
                                Cancelar
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteInstId(inst.id)}
                              className="p-1.5 rounded-md border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer inline-flex items-center"
                              title="Excluir instalação sem ativos"
                              aria-label={`Excluir instalação ${inst.nome}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                  {installations.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        Nenhuma instalação ativada ainda. Gere um código de ativação para conectar um agente.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {isAdmin && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Códigos de Ativação Temporários (Armazenados como Hash SHA-256)
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2.5 px-4 font-semibold">Prefixo</th>
                      <th className="py-2.5 px-4 font-semibold">Cliente</th>
                      <th className="py-2.5 px-4 font-semibold">Instalação Sugerida</th>
                      <th className="py-2.5 px-4 font-semibold">Status</th>
                      <th className="py-2.5 px-4 font-semibold">Validade</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {codes.map((code) => (
                      <tr key={code.id}>
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-800">
                          {code.code_prefix}-****-****
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">
                          {code.client_name || `#${code.client_id}`}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {code.installation_name || '—'}
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                              code.status === 'ativo'
                                ? 'bg-emerald-50 text-emerald-700'
                                : code.status === 'usado'
                                  ? 'bg-sky-50 text-sky-700'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {code.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-500">
                          {formatDateBr(code.expires_at)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {code.status === 'ativo' ? (
                            <button
                              type="button"
                              onClick={() => void handleRevokeCode(code.id)}
                              className="px-2.5 py-1 rounded border border-red-200 text-red-700 hover:bg-red-50 font-medium cursor-pointer"
                            >
                              Revogar
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {codes.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-500">
                          Nenhum código gerado até o momento.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: EQUIPAMENTOS REMOTOS (FILTROS POR CLIENTE, INSTALAÇÃO, GRUPO, CATEGORIA, STATUS) */}
      {tab === 'assets' && (
        <div className="space-y-4">
          {isAdmin && filterClientId !== 'todos' && (() => {
            const selectedClientObj = clients.find((c) => String(c.id) === filterClientId);
            if (!selectedClientObj) return null;
            return (
              <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs">
                  <Building2 className="w-4 h-4 text-sky-600 shrink-0" />
                  <span className="font-bold text-slate-900">{selectedClientObj.nome}</span>
                  <span className="text-slate-500">
                    · <strong className="font-mono text-slate-700">{selectedClientObj.assets_count}</strong> ativo(s) remoto(s) vinculado(s)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedClientObj.assets_count > 0 ? (
                    confirmClearFilteredAssets ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="text-xs text-red-700 font-medium">
                          Apagar todos os {selectedClientObj.assets_count} ativo(s)?
                        </span>
                        <button
                          type="button"
                          disabled={clearingClientAssets}
                          onClick={() => void handleClearClientAssets(selectedClientObj)}
                          className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                        >
                          {clearingClientAssets ? 'Apagando...' : 'Confirmar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearFilteredAssets(false)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 cursor-pointer"
                        >
                          Cancelar
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearFilteredAssets(true)}
                        className="px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Apagar Todos os Ativos ({selectedClientObj.assets_count})</span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => setDeleteClientTarget(selectedClientObj)}
                      className="px-3 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Excluir Cliente "{selectedClientObj.nome}"</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="relative lg:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar nome, IP, MAC, cliente..."
                className="w-full min-h-[38px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            <select
              value={filterClientId}
              onChange={(e) => {
                setFilterClientId(e.target.value);
                setFilterInstallationId('todas');
              }}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
            >
              <option value="todos">Cliente: Todos</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nome}
                </option>
              ))}
            </select>

            <select
              value={filterInstallationId}
              onChange={(e) => setFilterInstallationId(e.target.value)}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
            >
              <option value="todas">Instalação: Todas</option>
              {filteredInstallationsForSelect.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.client_name} · {i.nome}
                </option>
              ))}
            </select>

            <select
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value)}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
            >
              <option value="todos">Categoria: Todas</option>
              <option value="servidor">Servidor</option>
              <option value="switch">Switch</option>
              <option value="periferico">Periférico</option>
            </select>

            <div className="flex gap-2">
              <select
                value={filterGroup}
                onChange={(e) => setFilterGroup(e.target.value)}
                className="w-1/2 min-h-[38px] px-2 py-1.5 rounded-lg border border-slate-200 text-xs"
              >
                <option value="todos">Grupo</option>
                <option value="sem_grupo">Sem grupo</option>
                {availableGroups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="w-1/2 min-h-[38px] px-2 py-1.5 rounded-lg border border-slate-200 text-xs"
              >
                <option value="todos">Status</option>
                <option value="online">OK</option>
                <option value="alerta">Alerta</option>
                <option value="offline">Offline</option>
              </select>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Cliente / Instalação</th>
                    <th className="py-2.5 px-4 font-semibold">Equipamento</th>
                    <th className="py-2.5 px-4 font-semibold">IP / MAC</th>
                    <th className="py-2.5 px-4 font-semibold">Grupo / Tipo</th>
                    <th className="py-2.5 px-4 font-semibold">Status</th>
                    <th className="py-2.5 px-4 font-semibold">Ping / CPU / RAM / Temp</th>
                    <th className="py-2.5 px-4 font-semibold">Tráfego / Uptime</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {remoteAssets.map((a) => {
                    const disp = getAssetStatusDisplay(a.status);
                    return (
                      <tr key={a.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-sky-700">{a.client_name}</p>
                          <p className="text-[11px] text-slate-500">{a.installation_name}</p>
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">{a.name}</p>
                          <p className="text-[11px] text-slate-500">{a.location || '—'}</p>
                        </td>
                        <td className="py-3 px-4 font-mono">
                          <p className="text-slate-800">{a.ip_address}</p>
                          <p className="text-[11px] text-slate-400">{a.mac_address || '—'}</p>
                        </td>
                        <td className="py-3 px-4">
                          {a.grupo_nome && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-white mb-0.5"
                              style={{ backgroundColor: a.grupo_cor || '#0284c7' }}
                            >
                              <Layers className="w-2.5 h-2.5" />
                              {a.grupo_nome}
                            </span>
                          )}
                          <p className="text-[11px] text-slate-500">{assetTypeLabel(a.asset_type as AssetType)}</p>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              disp.tone === 'green'
                                ? 'bg-emerald-50 text-emerald-700'
                                : disp.tone === 'yellow'
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {disp.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-slate-700">
                          <div>
                            Ping: {a.last_ping_ms !== null ? `${a.last_ping_ms.toFixed(1)}ms` : '—'}
                          </div>
                          <div>
                            CPU: {a.cpu_usage !== null ? `${a.cpu_usage.toFixed(0)}%` : '—'} · RAM:{' '}
                            {a.memory_usage !== null ? `${a.memory_usage.toFixed(0)}%` : '—'} · Temp:{' '}
                            {a.temperature_c !== null ? `${a.temperature_c.toFixed(0)}°C` : '—'}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-slate-600">
                          <div>
                            ↓ {a.network_rx_mbps !== null ? `${a.network_rx_mbps.toFixed(1)}M` : '—'} · ↑{' '}
                            {a.network_tx_mbps !== null ? `${a.network_tx_mbps.toFixed(1)}M` : '—'}
                          </div>
                          <div>Up: {formatUptime(a.uptime_sec)}</div>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => void openAssetTelemetry(a)}
                            className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-100 font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Activity className="w-3.5 h-3.5 text-sky-600" />
                            <span>Gráfico</span>
                          </button>
                          {isAdmin &&
                            (confirmDeleteAssetId === a.id ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={deletingAssetId === a.id}
                                  onClick={() => void handleDeleteRemoteAsset(a)}
                                  className="px-2 py-1 rounded bg-red-600 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  {deletingAssetId === a.id ? '...' : 'Apagar'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteAssetId(null)}
                                  className="px-2 py-1 rounded border border-slate-200 text-[11px] cursor-pointer"
                                >
                                  Não
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteAssetId(a.id)}
                                className="p-1.5 rounded-md border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer inline-flex items-center"
                                title={`Excluir ativo ${a.name}`}
                                aria-label={`Excluir ativo ${a.name}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ))}
                        </td>
                      </tr>
                    );
                  })}
                  {remoteAssets.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        Nenhum equipamento remoto encontrado para os filtros aplicados.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: INCIDENTES REMOTOS */}
      {tab === 'incidents' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
            <select
              value={filterClientId}
              onChange={(e) => {
                setFilterClientId(e.target.value);
                setFilterInstallationId('todas');
              }}
              className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
            >
              <option value="todos">Cliente: Todos</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nome}
                </option>
              ))}
            </select>
            <select
              value={filterInstallationId}
              onChange={(e) => setFilterInstallationId(e.target.value)}
              className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
            >
              <option value="todas">Instalação: Todas</option>
              {filteredInstallationsForSelect.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.client_name} · {i.nome}
                </option>
              ))}
            </select>
            <select
              value={filterSeverity}
              onChange={(e) => setFilterSeverity(e.target.value)}
              className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs"
            >
              <option value="todas">Severidade: Todas</option>
              <option value="critico">Crítico</option>
              <option value="alerta">Alerta</option>
              <option value="info">Informativo / Recuperação</option>
            </select>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2.5 px-4 font-semibold">Data/Hora (UTC → Local)</th>
                    <th className="py-2.5 px-4 font-semibold">Cliente / Instalação</th>
                    <th className="py-2.5 px-4 font-semibold">Ativo</th>
                    <th className="py-2.5 px-4 font-semibold">Evento / Severidade</th>
                    <th className="py-2.5 px-4 font-semibold">Duração</th>
                    <th className="py-2.5 px-4 font-semibold">Detalhes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {remoteIncidents.map((inc) => (
                    <tr key={inc.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {formatDateBr(inc.lost_at_utc)}
                      </td>
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-sky-700">{inc.client_name}</p>
                        <p className="text-[11px] text-slate-500">{inc.installation_name}</p>
                      </td>
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-slate-900">{inc.asset_name}</p>
                        <p className="font-mono text-[11px] text-slate-400">
                          {inc.ip_address} {inc.mac_address ? `· ${inc.mac_address}` : ''}
                        </p>
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            inc.severity === 'critico'
                              ? 'bg-red-50 text-red-700'
                              : inc.severity === 'alerta'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {inc.event_type}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {inc.duration_sec !== null ? formatDuration(inc.duration_sec) : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 max-w-[360px]">{inc.details}</td>
                    </tr>
                  ))}
                  {remoteIncidents.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        Nenhum incidente remoto registrado para os filtros atuais.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: EXCLUIR CLIENTE (GUIADO — EXIGE APAGAR ATIVOS ANTES) */}
      {deleteClientTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-red-600" />
                <span>Excluir Cliente — NetPulse Cloud</span>
              </h3>
              <button
                type="button"
                disabled={clearingClientAssets || deletingClient}
                onClick={() => setDeleteClientTarget(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-1">
                <p className="text-xs text-slate-500">Cliente selecionado</p>
                <p className="text-sm font-bold text-slate-900">{deleteClientTarget.nome}</p>
                <p className="text-[11px] font-mono text-slate-500">
                  Instalações: {deleteClientTarget.installations_count} · Ativos remotos:{' '}
                  <strong>{deleteClientTarget.assets_count}</strong>
                </p>
              </div>

              {deleteClientTarget.assets_count > 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-3">
                  <div className="flex items-start gap-2 text-xs text-amber-900">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <p>
                      Este cliente ainda possui{' '}
                      <strong>{deleteClientTarget.assets_count} ativo(s) remoto(s)</strong>{' '}
                      vinculado(s). Apague os ativos primeiro para liberar a exclusão do cliente.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={clearingClientAssets}
                      onClick={() => void handleClearClientAssets(deleteClientTarget)}
                      className="px-3 py-2 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>
                        {clearingClientAssets
                          ? 'Apagando ativos...'
                          : `1. Apagar ${deleteClientTarget.assets_count} Ativo(s) deste Cliente`}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={clearingClientAssets}
                      onClick={() => {
                        const targetId = String(deleteClientTarget.id);
                        setDeleteClientTarget(null);
                        setFilterClientId(targetId);
                        setFilterInstallationId('todas');
                        setTab('assets');
                      }}
                      className="px-3 py-2 rounded-lg border border-amber-300 bg-white text-amber-900 text-xs font-semibold hover:bg-amber-100 cursor-pointer"
                    >
                      Ver ativos um a um
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 flex items-start gap-2 text-xs text-emerald-900">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <p>
                    Nenhum ativo remoto vinculado. O cliente está liberado para exclusão permanente
                    (códigos, instalações vazias e permissões vinculadas também serão removidos).
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={clearingClientAssets || deletingClient}
                  onClick={() => setDeleteClientTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    deleteClientTarget.assets_count > 0 || clearingClientAssets || deletingClient
                  }
                  onClick={() => void handleConfirmDeleteClient()}
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deletingClient ? 'Excluindo...' : 'Excluir Cliente'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CRIAR / EDITAR CLIENTE */}
      {clientModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {editingClient ? 'Editar Cliente' : 'Novo Cliente — NetPulse Cloud'}
              </h3>
              <button
                type="button"
                onClick={() => setClientModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveClient} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nome do Cliente / Empresa *
                </label>
                <input
                  type="text"
                  required
                  value={clientNome}
                  onChange={(e) => setClientNome(e.target.value)}
                  placeholder="Ex.: Clínica Saúde Total — Filial Norte"
                  className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Referência / CNPJ (opcional)
                  </label>
                  <input
                    type="text"
                    value={clientDoc}
                    onChange={(e) => setClientDoc(e.target.value)}
                    placeholder="Ex.: CLI-001"
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
                  <select
                    value={clientStatus}
                    onChange={(e) => setClientStatus(e.target.value as CloudClientStatus)}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  >
                    <option value="ativo">Ativo</option>
                    <option value="inativo">Inativo</option>
                    <option value="suspenso">Suspenso</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Observações</label>
                <textarea
                  rows={2}
                  value={clientObs}
                  onChange={(e) => setClientObs(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setClientModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingClient}
                  className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                >
                  {savingClient ? 'Salvando...' : 'Salvar Cliente'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: GERAR CÓDIGO DE ATIVAÇÃO */}
      {codeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-600" />
                <span>Gerar Código de Ativação Temporário</span>
              </h3>
              <button
                type="button"
                onClick={() => setCodeModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {generatedCodeOnce ? (
              <div className="p-5 space-y-4">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center space-y-2">
                  <p className="text-xs font-semibold text-emerald-800">
                    Código gerado para {generatedCodeOnce.clientName} (uso único)
                  </p>
                  <p className="text-xl font-mono font-bold tracking-wider text-slate-900 select-all">
                    {generatedCodeOnce.code}
                  </p>
                  <p className="text-[11px] text-emerald-700">
                    Expira em: {formatDateBr(generatedCodeOnce.expiresAt)}
                  </p>
                </div>
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <strong>Atenção:</strong> por segurança, este código é armazenado apenas como hash SHA-256 no servidor e não poderá ser exibido novamente após fechar esta janela.
                </p>
                <div className="flex justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(generatedCodeOnce.code);
                      setCopiedCode(true);
                    }}
                    className="px-4 py-2 rounded-lg border border-sky-200 bg-sky-50 text-sky-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? 'Copiado!' : 'Copiar Código'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeModalOpen(false)}
                    className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Concluir
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleGenerateCode} className="p-5 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cliente *</label>
                  <select
                    required
                    value={codeClientId}
                    onChange={(e) => setCodeClientId(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  >
                    {clients
                      .filter((c) => c.status === 'ativo')
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.nome}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nome sugerido da Instalação (opcional)
                  </label>
                  <input
                    type="text"
                    value={codeInstName}
                    onChange={(e) => setCodeInstName(e.target.value)}
                    placeholder="Ex.: Matriz — Servidor Principal"
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Validade (horas)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={codeHours}
                    onChange={(e) => setCodeHours(Number(e.target.value) || 24)}
                    className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCodeModalOpen(false)}
                    className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={generatingCode || !codeClientId}
                    className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                  >
                    {generatingCode ? 'Gerando...' : 'Gerar Código'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* MODAL: ISOLAMENTO MULTI-TENANT POR USUÁRIO */}
      {tenantModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-sky-600" />
                <span>Isolamento Multi-Tenant por Usuário</span>
              </h3>
              <button
                type="button"
                onClick={() => setTenantModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-500">
                Administradores visualizam todos os clientes. Operadores e usuários de Monitoramento acessam somente os clientes marcados abaixo (validado obrigatoriamente no backend).
              </p>
              {allUsers.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  Não há usuários não-administradores cadastrados ainda.
                </p>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Usuário</label>
                    <select
                      value={selectedTenantUserId ?? ''}
                      onChange={(e) => void handleSelectTenantUser(Number(e.target.value))}
                      className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    >
                      {allUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name} ({u.login_id}) — {u.role}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto border border-slate-200 rounded-lg p-3">
                    {clients.map((c) => {
                      const checked = selectedTenantClientIds.includes(c.id);
                      return (
                        <label key={c.id} className="flex items-center gap-2 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedTenantClientIds((prev) => [...prev, c.id]);
                              } else {
                                setSelectedTenantClientIds((prev) => prev.filter((id) => id !== c.id));
                              }
                            }}
                          />
                          <span className="font-medium text-slate-800">{c.nome}</span>
                        </label>
                      );
                    })}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setTenantModalOpen(false)}
                      className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={savingTenantAccess}
                      onClick={() => void handleSaveTenantAccess()}
                      className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                    >
                      {savingTenantAccess ? 'Salvando...' : 'Salvar Permissões'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: HARDWARE COMPLETO DA MÁQUINA CLIENTE (LibreHardwareMonitor) */}
      {instHwModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-slate-50 border border-slate-200 rounded-2xl w-full max-w-6xl max-h-[90vh] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-4 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-sky-600" />
                  <span>Hardware da Máquina Cliente — {instHwModal.installationName}</span>
                </h3>
                <p className="text-xs text-slate-500">Cliente: {instHwModal.clientName}</p>
              </div>
              <button
                type="button"
                onClick={() => setInstHwModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto flex-1">
              {instHwModal.loading ? (
                <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Carregando telemetria de hardware sincronizada...</span>
                </div>
              ) : !instHwModal.hardware ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
                  Ainda não há snapshot de hardware (LibreHardwareMonitor) recebido desta instalação. Aguarde o próximo heartbeat do NetPulse Client Agent.
                </div>
              ) : (
                <HostHardwareDashboard
                  snapshot={instHwModal.hardware}
                  theme={theme}
                  headerBadge={`${instHwModal.clientName} · ${instHwModal.installationName}`}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: TELEMETRIA REMOTA DO EQUIPAMENTO */}
      {telemetryAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Monitor className="w-4 h-4 text-sky-600" />
                  <span>{telemetryAsset.name}</span>
                </h3>
                <p className="text-xs text-slate-500">
                  {telemetryAsset.client_name} · {telemetryAsset.installation_name} ·{' '}
                  <span className="font-mono">{telemetryAsset.ip_address}</span>
                  {telemetryAsset.mac_address ? ` (${telemetryAsset.mac_address})` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTelemetryAsset(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {loadingTelemetry ? (
                <div className="h-56 flex items-center justify-center text-xs text-slate-500 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Carregando histórico remoto...</span>
                </div>
              ) : telemetryPoints.length === 0 ? (
                <div className="h-44 flex items-center justify-center text-xs text-slate-500">
                  Ainda não há amostras históricas suficientes para este equipamento.
                </div>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={telemetryPoints.map((p) => ({
                        ...p,
                        hora: new Date(p.collected_at_utc).toLocaleTimeString('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        }),
                      }))}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#334155' : '#e2e8f0'} />
                      <XAxis dataKey="hora" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="ping_ms" name="Ping (ms)" stroke="#0284c7" dot={false} />
                      <Line type="monotone" dataKey="cpu_usage" name="CPU (%)" stroke="#f59e0b" dot={false} />
                      <Line type="monotone" dataKey="memory_usage" name="Memória (%)" stroke="#8b5cf6" dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
