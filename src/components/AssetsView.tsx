import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Radar,
  Radio,
  Search,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AlertMode,
  AssetGroup,
  AssetType,
  MonitoringMode,
  NetworkAsset,
  SnmpTestResponse,
  SnmpVersion,
} from '../types/models';
import type { AppSection } from './AppShell';
import { api } from '../services/api';
import {
  alertModeLabel,
  monitoringModeLabel,
  monitoringModeToAssetType,
  resolveMonitoringMode,
  validateAssetInput,
} from '../utils/validation';
import { GroupBadge, GroupIcon, GroupSelect } from './GroupIcon';

interface AssetsViewProps {
  assets: NetworkAsset[];
  groups: AssetGroup[];
  onRefresh: () => Promise<void>;
  onNavigateSection?: (section: AppSection) => void;
  createSignal?: number;
}

interface AssetFormState {
  name: string;
  asset_type: AssetType;
  monitoring_mode: MonitoringMode;
  ip_address: string;
  mac_address: string;
  location: string;
  alert_mode: AlertMode;
  alert_email: string;
  check_interval_sec: number;
  cpu_threshold: number;
  temp_threshold: number;
  ping_threshold_ms: number;
  monitoring_enabled: boolean;
  grupo_id: string;
  snmp_enabled: boolean;
  snmp_version: SnmpVersion;
  snmp_community: string;
  snmp_port: number;
}

const EMPTY_FORM: AssetFormState = {
  name: '',
  asset_type: 'servidor',
  monitoring_mode: 'CLIENTE_PING',
  ip_address: '',
  mac_address: '',
  location: '',
  alert_mode: 'tela',
  alert_email: '',
  check_interval_sec: 5,
  cpu_threshold: 85,
  temp_threshold: 75,
  ping_threshold_ms: 120,
  monitoring_enabled: true,
  grupo_id: '',
  snmp_enabled: false,
  snmp_version: '2c',
  snmp_community: 'public',
  snmp_port: 161,
};

export function AssetsView({
  assets,
  groups,
  onRefresh,
  onNavigateSection,
  createSignal = 0,
}: AssetsViewProps) {
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('todos');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<NetworkAsset | null>(null);
  const [form, setForm] = useState<AssetFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [testingSnmp, setTestingSnmp] = useState(false);
  const [snmpTestResult, setSnmpTestResult] = useState<SnmpTestResponse | null>(null);
  const [highlightSnmp, setHighlightSnmp] = useState(false);
  const snmpSectionRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  React.useEffect(() => {
    if (createSignal > 0) {
      openCreateModal();
    }
  }, [createSignal]);

  const selectedGroup = useMemo(
    () => groups.find((g) => String(g.id) === groupFilter) ?? null,
    [groups, groupFilter],
  );

  React.useEffect(() => {
    if (groupFilter !== 'todos' && groupFilter !== 'none' && !selectedGroup) {
      setGroupFilter('todos');
    }
  }, [groupFilter, selectedGroup]);

  const selectedGroupAssetCount = useMemo(() => {
    if (groupFilter === 'none') return assets.filter((a) => !a.grupo_id).length;
    if (selectedGroup) return assets.filter((a) => a.grupo_id === selectedGroup.id).length;
    return assets.length;
  }, [assets, groupFilter, selectedGroup]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assets.filter((a) => {
      if (groupFilter === 'none' && a.grupo_id) return false;
      if (
        groupFilter !== 'todos' &&
        groupFilter !== 'none' &&
        String(a.grupo_id ?? '') !== groupFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.ip_address.toLowerCase().includes(q) ||
        (a.mac_address?.toLowerCase().includes(q) ?? false) ||
        a.location.toLowerCase().includes(q) ||
        (a.grupo?.nome.toLowerCase().includes(q) ?? false)
      );
    });
  }, [assets, search, groupFilter]);

  function openCreateModal() {
    setEditingAsset(null);
    setForm(EMPTY_FORM);
    setSnmpTestResult(null);
    setHighlightSnmp(false);
    setError(null);
    setModalOpen(true);
  }

  function openEditModal(asset: NetworkAsset, options?: { focusSnmp?: boolean }) {
    const currentMode = resolveMonitoringMode({
      monitoring_mode: asset.monitoring_mode,
      snmp_enabled: asset.snmp_enabled,
      asset_type: asset.asset_type,
    });
    const mode: MonitoringMode = options?.focusSnmp ? 'SNMP_PING' : currentMode;
    setEditingAsset(asset);
    setForm({
      name: asset.name,
      asset_type: options?.focusSnmp
        ? monitoringModeToAssetType('SNMP_PING', asset.asset_type)
        : asset.asset_type,
      monitoring_mode: mode,
      ip_address: asset.ip_address,
      mac_address: asset.mac_address ?? '',
      location: asset.location,
      alert_mode: asset.alert_mode,
      alert_email: asset.alert_email,
      check_interval_sec: asset.check_interval_sec,
      cpu_threshold: asset.cpu_threshold,
      temp_threshold: asset.temp_threshold,
      ping_threshold_ms: asset.ping_threshold_ms,
      monitoring_enabled: asset.monitoring_enabled,
      grupo_id: asset.grupo_id ? String(asset.grupo_id) : '',
      snmp_enabled: mode === 'SNMP_PING',
      snmp_version: asset.snmp_version === '1' ? '1' : '2c',
      snmp_community: asset.snmp_community || 'public',
      snmp_port: asset.snmp_port || 161,
    });
    setSnmpTestResult(null);
    setHighlightSnmp(Boolean(options?.focusSnmp));
    setError(null);
    setModalOpen(true);
    if (options?.focusSnmp) {
      window.setTimeout(() => {
        snmpSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }

  async function handleTestSnmp() {
    setSnmpTestResult(null);
    if (!form.ip_address.trim()) {
      setSnmpTestResult({
        ok: false,
        error: 'Informe o Endereço IP ou Hostname do ativo antes de testar o SNMP.',
      });
      return;
    }
    setTestingSnmp(true);
    try {
      const res = await api.testSnmp({
        ip_address: form.ip_address.trim(),
        snmp_version: form.snmp_version,
        snmp_community: form.snmp_community.trim() || 'public',
        snmp_port: Number(form.snmp_port) || 161,
      });
      setSnmpTestResult(res);
    } catch (err: unknown) {
      setSnmpTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Sem resposta SNMP no host informado.',
      });
    } finally {
      setTestingSnmp(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const resolvedAssetType = monitoringModeToAssetType(
      form.monitoring_mode,
      editingAsset?.asset_type,
    );
    const validationErr = validateAssetInput({
      ...form,
      asset_type: resolvedAssetType,
    });
    if (validationErr) {
      setError(validationErr);
      return;
    }

    const payload = {
      ...form,
      asset_type: resolvedAssetType,
      monitoring_mode: form.monitoring_mode,
      snmp_enabled: form.monitoring_mode === 'SNMP_PING',
      mac_address: form.mac_address.trim() ? form.mac_address.trim() : null,
      grupo_id: form.grupo_id ? Number(form.grupo_id) : null,
      snmp_community: form.snmp_community.trim() || 'public',
      snmp_port: Number(form.snmp_port) || 161,
    };

    setSaving(true);
    try {
      if (editingAsset) {
        await api.updateAsset(editingAsset.id, payload);
        setFeedback(`Ativo "${form.name.trim()}" atualizado com sucesso.`);
      } else {
        await api.createAsset(payload);
        setFeedback(`Ativo "${form.name.trim()}" cadastrado e adicionado ao monitoramento.`);
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar ativo de rede.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(asset: NetworkAsset) {
    setError(null);
    try {
      await api.deleteAsset(asset.id);
      setConfirmDeleteId(null);
      setFeedback(`Ativo "${asset.name}" removido do monitoramento.`);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao remover ativo.');
    }
  }

  const requiresEmail = form.alert_mode === 'email' || form.alert_mode === 'ambos';
  const isPingOnly = form.monitoring_mode === 'SOMENTE_PING';
  const isSnmpMode = form.monitoring_mode === 'SNMP_PING';
  const isClientMode = form.monitoring_mode === 'CLIENTE_PING';

  return (
    <div className="space-y-5">
      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between gap-3"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{feedback}</span>
          </span>
          <button
            type="button"
            aria-label="Fechar mensagem"
            onClick={() => setFeedback(null)}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {!modalOpen && error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-center justify-between gap-3"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </span>
          <button
            type="button"
            aria-label="Fechar erro"
            onClick={() => setError(null)}
            className="text-red-700 hover:text-red-900 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Abas da Seção Ativos (padrão: Cadastro de Ativo de Rede) */}
      {onNavigateSection && (
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start w-fit">
          <button
            type="button"
            aria-current="page"
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-xs inline-flex items-center gap-1.5 cursor-default whitespace-nowrap"
          >
            <Server className="w-3.5 h-3.5 text-sky-600" aria-hidden="true" />
            <span>Cadastro de Ativo de Rede</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('inventory')}
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Radar className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Descoberta ARP &amp; Inventário</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('groups')}
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Layers className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Grupos de Ativos ({groups.length})</span>
          </button>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div
          role="tablist"
          aria-label="Grupo selecionado"
          className="flex flex-nowrap overflow-x-auto max-w-full items-center gap-1 p-1 bg-slate-100 rounded-lg self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={groupFilter === 'todos'}
            onClick={() => setGroupFilter('todos')}
            className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              groupFilter === 'todos'
                ? 'bg-white text-slate-900 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>Todos</span>
            <span className="text-[11px] font-mono tabular-nums opacity-70">({assets.length})</span>
          </button>

          {groupFilter === 'none' && (
            <button
              type="button"
              role="tab"
              aria-selected={true}
              onClick={() => setGroupFilter('none')}
              className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <span>Sem Grupo</span>
              <span className="text-[11px] font-mono tabular-nums opacity-70">
                ({selectedGroupAssetCount})
              </span>
            </button>
          )}

          {selectedGroup && (
            <button
              type="button"
              role="tab"
              aria-selected={true}
              onClick={() => setGroupFilter(String(selectedGroup.id))}
              className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <GroupIcon
                icone={selectedGroup.icone}
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: selectedGroup.cor || '#0284c7' }}
              />
              <span>{selectedGroup.nome}</span>
              <span className="text-[11px] font-mono tabular-nums opacity-70">
                ({selectedGroupAssetCount})
              </span>
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <GroupSelect
            ariaLabel="Filtrar ativos por grupo"
            value={groupFilter}
            onChange={setGroupFilter}
            groups={groups}
            includeAllOption
            allLabel="Todos os Grupos"
            noneValue="none"
            noneLabel="Sem Grupo"
            className="sm:min-w-[185px]"
          />

          <div className="relative sm:w-64">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="assets-search" className="sr-only">
              Filtrar ativos cadastrados
            </label>
            <input
              id="assets-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtrar nome, IP, MAC, grupo ou setor..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Novo Ativo</span>
          </button>
        </div>
      </div>

      {/* Assets List */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <Server className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
            {assets.length === 0 ? (
              <>
                <h2 className="mt-3 font-display text-base font-semibold text-slate-900">
                  Nenhum ativo de rede cadastrado
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Use o botão <strong>+ Novo Ativo</strong> acima para cadastrar servidores, switches ou periféricos.
                </p>
              </>
            ) : (
              <>
                <h2 className="mt-3 font-display text-base font-semibold text-slate-900">
                  Nenhum ativo corresponde aos filtros selecionados
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Ajuste a busca ou selecione <strong>Todos os Grupos</strong> para visualizar os {assets.length} ativos cadastrados.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setGroupFilter('todos');
                  }}
                  className="mt-4 min-h-[38px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Limpar Filtros
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Ativo</th>
                    <th className="py-3 px-4">Grupo</th>
                    <th className="py-3 px-4">Monitoramento</th>
                    <th className="py-3 px-4">IP / Host</th>
                    <th className="py-3 px-4">MAC Address</th>
                    <th className="py-3 px-4">Localização</th>
                    <th className="py-3 px-4">Alerta de Falha</th>
                    <th className="py-3 px-4 text-right">Intervalo</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filtered.map((asset) => (
                    <tr key={asset.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-slate-900">{asset.name}</p>
                          {asset.snmp_enabled && (
                            <span
                              className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold font-mono bg-sky-50 text-sky-700 border border-sky-200"
                              title={`Coleta SNMP v${asset.snmp_version ?? '2c'} (porta ${asset.snmp_port ?? 161})`}
                            >
                              SNMP v{asset.snmp_version ?? '2c'}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500">
                          {asset.monitoring_enabled ? 'Monitoramento ativo' : 'Monitoramento pausado'}
                        </p>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <GroupBadge group={asset.grupo} size="sm" />
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {monitoringModeLabel(
                          resolveMonitoringMode({
                            monitoring_mode: asset.monitoring_mode,
                            snmp_enabled: asset.snmp_enabled,
                            asset_type: asset.asset_type,
                          }),
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                        {asset.ip_address}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {asset.mac_address || '—'}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{asset.location}</td>
                      <td className="py-3 px-4">
                        <p className="text-xs font-medium text-slate-800">
                          {alertModeLabel(asset.alert_mode)}
                        </p>
                        {asset.alert_email && (
                          <p className="text-xs font-mono text-slate-500">{asset.alert_email}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                        {asset.check_interval_sec}s
                      </td>
                      <td className="py-3 px-4 text-right">
                        {confirmDeleteId === asset.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleDelete(asset)}
                              className="min-h-[34px] px-2.5 py-1 rounded-md bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer"
                            >
                              Confirmar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="Configurar Monitoramento SNMP"
                              aria-label={`Configurar Monitoramento SNMP de ${asset.name}`}
                              onClick={() => openEditModal(asset, { focusSnmp: true })}
                              className={`w-9 h-9 inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                                resolveMonitoringMode({
                                  monitoring_mode: asset.monitoring_mode,
                                  snmp_enabled: asset.snmp_enabled,
                                  asset_type: asset.asset_type,
                                }) === 'SNMP_PING'
                                  ? 'text-sky-600 bg-sky-50 hover:bg-sky-100'
                                  : 'text-slate-600 hover:bg-sky-50 hover:text-sky-700'
                              }`}
                            >
                              <Radio className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title="Editar Ativo"
                              aria-label={`Editar ativo ${asset.name}`}
                              onClick={() => openEditModal(asset)}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title="Excluir Ativo"
                              aria-label={`Excluir ativo ${asset.name}`}
                              onClick={() => setConfirmDeleteId(asset.id)}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-200">
              {filtered.map((asset) => (
                <div key={asset.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-sm text-slate-900">{asset.name}</p>
                        <GroupBadge group={asset.grupo} size="xs" />
                      </div>
                      <p className="text-xs text-slate-500">
                        {monitoringModeLabel(
                          resolveMonitoringMode({
                            monitoring_mode: asset.monitoring_mode,
                            snmp_enabled: asset.snmp_enabled,
                            asset_type: asset.asset_type,
                          }),
                        )}{' '}
                        · <span className="font-mono text-slate-700">{asset.ip_address}</span>
                      </p>
                      {asset.mac_address && (
                        <p className="text-xs font-mono text-slate-500">
                          MAC: {asset.mac_address}
                        </p>
                      )}
                    </div>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {asset.check_interval_sec}s
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    {asset.location} · Alerta: {alertModeLabel(asset.alert_mode)}
                    {asset.alert_email ? ` (${asset.alert_email})` : ''}
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      title="Configurar Monitoramento SNMP"
                      onClick={() => openEditModal(asset, { focusSnmp: true })}
                      className="min-h-[40px] px-3 rounded-lg border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-800 hover:bg-sky-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>SNMP</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(asset)}
                      className="flex-1 min-h-[40px] rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Editar
                    </button>
                    {confirmDeleteId === asset.id ? (
                      <button
                        type="button"
                        onClick={() => handleDelete(asset)}
                        className="flex-1 min-h-[40px] rounded-lg bg-red-600 text-white text-xs font-medium cursor-pointer"
                      >
                        Confirmar Exclusão
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(asset.id)}
                        className="flex-1 min-h-[40px] rounded-lg border border-red-200 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer"
                      >
                        Excluir
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Create / Edit Asset Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="asset-modal-title"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setModalOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-xl max-h-[92vh] overflow-y-auto bg-white rounded-xl border border-slate-200 p-6 z-10">
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <h2 id="asset-modal-title" className="font-display text-lg font-semibold text-slate-900">
                {editingAsset ? `Editar Ativo — ${editingAsset.name}` : 'Cadastrar Ativo de Rede'}
              </h2>
              <button
                type="button"
                aria-label="Fechar formulário de ativo"
                onClick={() => setModalOpen(false)}
                className="w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {error && (
              <div role="alert" className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="asset-name" className="block text-sm font-medium text-slate-700">
                    Nome do Ativo
                  </label>
                  <input
                    id="asset-name"
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="ex.: SRV-APP-03 ou IMP-RH-02"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="asset-type" className="block text-sm font-medium text-slate-700">
                    Tipo de Equipamento / Monitoramento
                  </label>
                  <select
                    id="asset-type"
                    value={form.monitoring_mode}
                    onChange={(e) => {
                      const nextMode = e.target.value as MonitoringMode;
                      setForm({
                        ...form,
                        monitoring_mode: nextMode,
                        asset_type: monitoringModeToAssetType(nextMode, form.asset_type),
                        snmp_enabled: nextMode === 'SNMP_PING',
                      });
                      setSnmpTestResult(null);
                    }}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  >
                    <option value="CLIENTE_PING">Telemetria Cliente + Ping</option>
                    <option value="SNMP_PING">Telemetria SNMP + Ping</option>
                    <option value="SOMENTE_PING">Somente Ping</option>
                  </select>
                </div>
              </div>

              {isClientMode && (
                <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
                  <strong>Telemetria Cliente + Ping:</strong> requer o cliente/agente de telemetria instalado no host (<span className="font-mono">netpulse_local.py --agent</span>) ou monitoramento da máquina local.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="asset-ip" className="block text-sm font-medium text-slate-700">
                    Endereço IP ou Hostname
                  </label>
                  <input
                    id="asset-ip"
                    type="text"
                    required
                    value={form.ip_address}
                    onChange={(e) => setForm({ ...form, ip_address: e.target.value })}
                    placeholder="ex.: 192.168.10.55"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="asset-location" className="block text-sm font-medium text-slate-700">
                    Localização / Setor
                  </label>
                  <input
                    id="asset-location"
                    type="text"
                    required
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="ex.: Datacenter Rack B1"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="asset-mac" className="block text-sm font-medium text-slate-700">
                    MAC Address (opcional)
                  </label>
                  <input
                    id="asset-mac"
                    type="text"
                    value={form.mac_address}
                    onChange={(e) => setForm({ ...form, mac_address: e.target.value })}
                    placeholder="ex.: AA:BB:CC:DD:EE:FF"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="asset-group" className="block text-sm font-medium text-slate-700">
                    Grupo de Ativo
                  </label>
                  <GroupSelect
                    id="asset-group"
                    ariaLabel="Grupo de Ativo"
                    value={form.grupo_id}
                    onChange={(next) => setForm({ ...form, grupo_id: next })}
                    groups={groups}
                    noneValue=""
                    noneLabel="Sem grupo"
                    className="mt-1.5"
                  />
                </div>
              </div>

              {/* Configuração SNMP — exibida automaticamente quando Telemetria SNMP + Ping estiver selecionada */}
              {!isSnmpMode && (
                <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-500">
                    Deseja monitorar CPU, memória, temperatura, tráfego ou nobreak via SNMP?
                  </span>
                  <button
                    type="button"
                    title="Configurar Monitoramento SNMP"
                    onClick={() => {
                      setForm({
                        ...form,
                        monitoring_mode: 'SNMP_PING',
                        asset_type: monitoringModeToAssetType('SNMP_PING', form.asset_type),
                        snmp_enabled: true,
                      });
                      setHighlightSnmp(true);
                      setSnmpTestResult(null);
                    }}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-sky-300 bg-sky-50 text-sky-800 text-xs font-semibold hover:bg-sky-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Configurar SNMP</span>
                  </button>
                </div>
              )}

              {isSnmpMode && (
                <div ref={snmpSectionRef} className="pt-2 border-t border-slate-200 space-y-3">
                  <div
                    className={`rounded-xl border p-3.5 space-y-3 transition-colors ${
                      highlightSnmp
                        ? 'border-sky-400 bg-sky-50/60 ring-2 ring-sky-500/15'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-sky-600" aria-hidden="true" />
                      <span>Configuração SNMP (CPU, Memória, Temperatura, Tráfego, Nobreak e Uptime)</span>
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-3">
                        <label htmlFor="asset-snmp-ver" className="block text-xs font-medium text-slate-700">
                          Versão SNMP
                        </label>
                        <select
                          id="asset-snmp-ver"
                          value={form.snmp_version}
                          onChange={(e) =>
                            setForm({ ...form, snmp_version: e.target.value as SnmpVersion })
                          }
                          className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
                        >
                          <option value="2c">SNMP v2c</option>
                          <option value="1">SNMP v1</option>
                        </select>
                      </div>

                      <div className="sm:col-span-5">
                        <label htmlFor="asset-snmp-comm" className="block text-xs font-medium text-slate-700">
                          Community (Leitura)
                        </label>
                        <input
                          id="asset-snmp-comm"
                          type="text"
                          value={form.snmp_community}
                          onChange={(e) => setForm({ ...form, snmp_community: e.target.value })}
                          placeholder="public"
                          className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor="asset-snmp-port" className="block text-xs font-medium text-slate-700">
                          Porta UDP
                        </label>
                        <input
                          id="asset-snmp-port"
                          type="number"
                          min={1}
                          max={65535}
                          value={form.snmp_port}
                          onChange={(e) => setForm({ ...form, snmp_port: Number(e.target.value) })}
                          className="mt-1 w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>

                      <div className="sm:col-span-2 flex items-end">
                        <button
                          type="button"
                          disabled={testingSnmp}
                          onClick={() => void handleTestSnmp()}
                          className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-sky-300 bg-sky-50 text-sky-800 text-xs font-semibold hover:bg-sky-100 disabled:opacity-60 inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          {testingSnmp ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{testingSnmp ? '...' : 'Testar'}</span>
                        </button>
                      </div>
                    </div>

                    {snmpTestResult && (
                      <div
                        role="status"
                        className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
                          snmpTestResult.ok
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {snmpTestResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                        )}
                        <div className="space-y-0.5 min-w-0">
                          {snmpTestResult.ok ? (
                            <>
                              <p className="font-semibold">
                                SNMP respondeu com sucesso!
                                {snmpTestResult.sys_name ? ` (${snmpTestResult.sys_name})` : ''}
                                {snmpTestResult.vendor ? ` · Perfil: ${snmpTestResult.vendor}` : ''}
                              </p>
                              {snmpTestResult.sys_descr && (
                                <p className="font-mono text-[11px] opacity-85 truncate">
                                  {snmpTestResult.sys_descr}
                                </p>
                              )}
                              <p className="font-mono text-[11px]">
                                {snmpTestResult.vendor === 'ups' ? 'Carga Saída' : 'CPU'}:{' '}
                                {snmpTestResult.cpu_usage !== null && snmpTestResult.cpu_usage !== undefined ? `${snmpTestResult.cpu_usage}%` : '—'} ·{' '}
                                {snmpTestResult.vendor === 'ups' ? 'Bateria' : 'Memória'}:{' '}
                                {snmpTestResult.memory_usage !== null && snmpTestResult.memory_usage !== undefined ? `${snmpTestResult.memory_usage}%` : '—'} ·{' '}
                                {snmpTestResult.vendor === 'ups' ? 'Temp. Bat.' : 'Temp.'}:{' '}
                                {snmpTestResult.temperature_c !== null && snmpTestResult.temperature_c !== undefined ? `${snmpTestResult.temperature_c}°C` : '—'}
                              </p>
                            </>
                          ) : (
                            <p className="leading-relaxed">{snmpTestResult.error}</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Alert Type Configuration */}
              <div className="pt-2 border-t border-slate-200 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="asset-alert-mode" className="block text-sm font-medium text-slate-700">
                      Tipo de Alerta em Caso de Falha
                    </label>
                    <select
                      id="asset-alert-mode"
                      value={form.alert_mode}
                      onChange={(e) =>
                        setForm({ ...form, alert_mode: e.target.value as AlertMode })
                      }
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    >
                      <option value="tela">Somente na Tela</option>
                      <option value="email">Envio de E-mail</option>
                      <option value="ambos">Tela e Envio de E-mail</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="asset-interval" className="block text-sm font-medium text-slate-700">
                      Intervalo de Verificação (s)
                    </label>
                    <input
                      id="asset-interval"
                      type="number"
                      min={3}
                      max={300}
                      value={form.check_interval_sec}
                      onChange={(e) =>
                        setForm({ ...form, check_interval_sec: Number(e.target.value) })
                      }
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                </div>

                {requiresEmail && (
                  <div>
                    <label htmlFor="asset-alert-email" className="block text-sm font-medium text-slate-700">
                      E-mail para Envio do Alerta de Falha
                    </label>
                    <input
                      id="asset-alert-email"
                      type="email"
                      required
                      value={form.alert_email}
                      onChange={(e) => setForm({ ...form, alert_email: e.target.value })}
                      placeholder="noc@empresa.com.br"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                )}
              </div>

              {/* Thresholds */}
              <div className="pt-2 border-t border-slate-200">
                <p className="text-xs font-medium text-slate-600">
                  {isPingOnly
                    ? 'Limiar de Latência de Ping (Modo Somente Ping monitora apenas conectividade ICMP e latência)'
                    : 'Limiares de Alerta de Telemetria'}
                </p>
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {!isPingOnly && (
                    <>
                      <div>
                        <label htmlFor="asset-cpu-lim" className="block text-xs font-medium text-slate-600">
                          CPU Máx. (%)
                        </label>
                        <input
                          id="asset-cpu-lim"
                          type="number"
                          min={30}
                          max={100}
                          value={form.cpu_threshold}
                          onChange={(e) =>
                            setForm({ ...form, cpu_threshold: Number(e.target.value) })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label htmlFor="asset-temp-lim" className="block text-xs font-medium text-slate-600">
                          Temp. Máx. (°C)
                        </label>
                        <input
                          id="asset-temp-lim"
                          type="number"
                          min={40}
                          max={105}
                          value={form.temp_threshold}
                          onChange={(e) =>
                            setForm({ ...form, temp_threshold: Number(e.target.value) })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <label htmlFor="asset-ping-lim" className="block text-xs font-medium text-slate-600">
                      Ping Máx. (ms)
                    </label>
                    <input
                      id="asset-ping-lim"
                      type="number"
                      min={10}
                      max={2000}
                      value={form.ping_threshold_ms}
                      onChange={(e) =>
                        setForm({ ...form, ping_threshold_ms: Number(e.target.value) })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>
              </div>

              {editingAsset && (
                <label className="flex items-center gap-2.5 pt-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.monitoring_enabled}
                    onChange={(e) =>
                      setForm({ ...form, monitoring_enabled: e.target.checked })
                    }
                    className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                  />
                  <span>Monitoramento automático ativado para este ativo</span>
                </label>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[40px] px-5 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Salvando...' : editingAsset ? 'Salvar Alterações' : 'Cadastrar Ativo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
