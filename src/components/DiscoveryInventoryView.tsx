import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Download,
  Eraser,
  FileSpreadsheet,
  FileText,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  Radar,
  Radio,
  RefreshCw,
  Search,
  Square,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type {
  ArpScanResult,
  AssetGroup,
  AssetType,
  DiscoveredDevice,
  InventoryAsset,
  InventoryAssetPayload,
  LocalSubnetOption,
  MonitoringMode,
  SnmpTestResponse,
  SnmpVersion,
  UserRole,
} from '../types/models';
import { api } from '../services/api';
import {
  exportInventoryCsv,
  exportInventoryExcel,
  exportInventoryPdf,
} from '../utils/inventoryReports';
import { GroupBadge, GroupSelect } from './GroupIcon';
import { PaginationBar } from './PaginationBar';
import {
  assetTypeLabel,
  canManageAssets,
  isValidCidrSubnet,
  monitoringModeToAssetType,
  resolveMonitoringMode,
  statusLabel,
  validateInventoryInput,
} from '../utils/validation';

interface DiscoveryInventoryViewProps {
  userRole: UserRole;
  onMonitoringRefresh: () => Promise<void>;
  createSignal: number;
}

interface InventoryFormState {
  nome: string;
  ip_address: string;
  mac_address: string;
  fabricante: string;
  modelo: string;
  localizacao: string;
  firmware: string;
  asset_type: AssetType;
  monitoring_mode: MonitoringMode;
  grupo_id: string;
  status_monitoramento: boolean;
  snmp_version: SnmpVersion;
  snmp_community: string;
  snmp_port: number;
}

const EMPTY_FORM: InventoryFormState = {
  nome: '',
  ip_address: '',
  mac_address: '',
  fabricante: '',
  modelo: '',
  localizacao: '',
  firmware: '',
  asset_type: 'servidor',
  monitoring_mode: 'CLIENTE_PING',
  grupo_id: '',
  status_monitoramento: true,
  snmp_version: '2c',
  snmp_community: 'public',
  snmp_port: 161,
};

export function DiscoveryInventoryView({
  userRole,
  onMonitoringRefresh,
  createSignal,
}: DiscoveryInventoryViewProps) {
  const [tab, setTab] = useState<'scan' | 'inventory'>('scan');
  const [subnets, setSubnets] = useState<LocalSubnetOption[]>([]);
  const [subnetInput, setSubnetInput] = useState(() => {
    try {
      const saved = window.localStorage.getItem('netpulse_arp_subnet');
      if (saved && isValidCidrSubnet(saved)) return saved;
    } catch {
      // ignora indisponibilidade de localStorage
    }
    return '';
  });
  const subnetInitializedRef = useRef(Boolean(subnetInput));
  const subnetInputRef = useRef<HTMLInputElement | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const userStoppedScanRef = useRef(false);
  const [scanning, setScanning] = useState(false);
  const [stoppingScan, setStoppingScan] = useState(false);
  const [scanResult, setScanResult] = useState<ArpScanResult | null>(null);
  const [inventory, setInventory] = useState<InventoryAsset[]>([]);
  const [groups, setGroups] = useState<AssetGroup[]>([]);
  const [loadingInventory, setLoadingInventory] = useState(true);

  // Paginação (Descoberta ARP e Inventário)
  const [scanPage, setScanPage] = useState(1);
  const [scanPageSize, setScanPageSize] = useState(15);
  const [invPage, setInvPage] = useState(1);
  const [invPageSize, setInvPageSize] = useState(15);

  // Filtros do inventário
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('todos');
  const [vendorFilter, setVendorFilter] = useState('todos');
  const [locationFilter, setLocationFilter] = useState('todos');
  const [monitoringFilter, setMonitoringFilter] = useState<'todos' | 'ativos' | 'inativos'>('todos');

  // Modal de cadastro / edição
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<InventoryAsset | null>(null);
  const [form, setForm] = useState<InventoryFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [collectingSnmp, setCollectingSnmp] = useState(false);
  const [snmpProbeResult, setSnmpProbeResult] = useState<SnmpTestResponse | null>(null);
  const [highlightSnmp, setHighlightSnmp] = useState(false);
  const snmpSectionRef = useRef<HTMLDivElement | null>(null);

  // Feedback global e exclusão
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<InventoryAsset | null>(null);
  const [removeFromMonitoring, setRemoveFromMonitoring] = useState(true);

  const canEdit = canManageAssets(userRole);

  async function loadAll() {
    setLoadingInventory(true);
    try {
      const [subRes, invRes, lastRes, groupsRes] = await Promise.all([
        api.getDiscoverySubnets(),
        api.listInventory(),
        api.getLastDiscoveryScan(),
        api.listGroups(),
      ]);
      setSubnets(subRes.subnets);
      if (!subnetInitializedRef.current) {
        subnetInitializedRef.current = true;
        setSubnetInput(subRes.defaultSubnet || '192.168.1.0/24');
      }
      setInventory(invRes.assets);
      setGroups(groupsRes.groups);
      if (lastRes.result) {
        setScanResult(lastRes.result);
      }
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao carregar dados de descoberta e inventário.',
      });
    } finally {
      setLoadingInventory(false);
    }
  }

  useEffect(() => {
    void loadAll();
    return () => {
      scanAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (createSignal > 0 && canEdit) {
      openCreateManualModal();
    }
  }, [createSignal, canEdit]);

  const inventoryByMac = useMemo(() => {
    const map = new Map<string, InventoryAsset>();
    for (const item of inventory) {
      map.set(item.mac_address.toUpperCase(), item);
    }
    return map;
  }, [inventory]);

  // Reflete imediatamente cadastros recém-salvos na lista de dispositivos descobertos
  const liveDiscoveredDevices = useMemo(() => {
    if (!scanResult) return [];
    return scanResult.devices.map((dev) => {
      const saved = inventoryByMac.get(dev.mac_address.toUpperCase());
      if (saved) {
        return {
          ...dev,
          sync_status: dev.sync_status === 'ip_atualizado' ? ('ip_atualizado' as const) : ('cadastrado' as const),
          inventory_asset_id: saved.id,
          inventory_asset: saved,
        };
      }
      return dev;
    });
  }, [scanResult, inventoryByMac]);

  const vendorOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of inventory) {
      if (item.fabricante.trim()) set.add(item.fabricante.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [inventory]);

  const locationOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of inventory) {
      if (item.localizacao.trim()) set.add(item.localizacao.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [inventory]);

  const filteredInventory = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inventory.filter((item) => {
      if (groupFilter === 'sem_grupo' && item.grupo_id !== null) return false;
      if (groupFilter !== 'todos' && groupFilter !== 'sem_grupo' && String(item.grupo_id ?? '') !== groupFilter) {
        return false;
      }
      if (vendorFilter !== 'todos' && item.fabricante !== vendorFilter) return false;
      if (locationFilter !== 'todos' && item.localizacao !== locationFilter) return false;
      if (monitoringFilter === 'ativos' && !item.status_monitoramento) return false;
      if (monitoringFilter === 'inativos' && item.status_monitoramento) return false;
      if (!q) return true;
      return (
        item.nome.toLowerCase().includes(q) ||
        item.ip_address.toLowerCase().includes(q) ||
        item.mac_address.toLowerCase().includes(q) ||
        item.fabricante.toLowerCase().includes(q) ||
        item.modelo.toLowerCase().includes(q) ||
        item.localizacao.toLowerCase().includes(q) ||
        (item.grupo?.nome.toLowerCase().includes(q) ?? false)
      );
    });
  }, [inventory, search, groupFilter, vendorFilter, locationFilter, monitoringFilter]);

  // Reset automático da paginação ao alterar filtros ou quantidade por página
  useEffect(() => {
    setInvPage(1);
  }, [search, groupFilter, vendorFilter, locationFilter, monitoringFilter, invPageSize]);

  useEffect(() => {
    const maxPages = Math.max(1, Math.ceil(liveDiscoveredDevices.length / scanPageSize));
    if (scanPage > maxPages) setScanPage(maxPages);
  }, [liveDiscoveredDevices.length, scanPageSize, scanPage]);

  useEffect(() => {
    const maxPages = Math.max(1, Math.ceil(filteredInventory.length / invPageSize));
    if (invPage > maxPages) setInvPage(maxPages);
  }, [filteredInventory.length, invPageSize, invPage]);

  const paginatedDiscoveredDevices = useMemo(() => {
    const start = (scanPage - 1) * scanPageSize;
    return liveDiscoveredDevices.slice(start, start + scanPageSize);
  }, [liveDiscoveredDevices, scanPage, scanPageSize]);

  const paginatedInventory = useMemo(() => {
    const start = (invPage - 1) * invPageSize;
    return filteredInventory.slice(start, start + invPageSize);
  }, [filteredInventory, invPage, invPageSize]);

  function updateSubnetValue(nextValue: string) {
    subnetInitializedRef.current = true;
    setSubnetInput(nextValue);
    try {
      const trimmed = nextValue.trim();
      if (isValidCidrSubnet(trimmed)) {
        window.localStorage.setItem('netpulse_arp_subnet', trimmed);
      }
    } catch {
      // ignora
    }
  }

  async function handleRunScan() {
    const trimmedSubnet = subnetInput.trim();
    if (!isValidCidrSubnet(trimmedSubnet)) {
      setFeedback({
        type: 'error',
        text: 'Sub-rede CIDR inválida. Informe uma faixa entre /8 e /30 (ex.: 192.168.1.0/24, 10.0.0.0/16 ou 10.0.0.0/8).',
      });
      return;
    }

    try {
      window.localStorage.setItem('netpulse_arp_subnet', trimmedSubnet);
    } catch {
      // ignora
    }

    const controller = new AbortController();
    scanAbortRef.current = controller;
    userStoppedScanRef.current = false;
    setScanning(true);
    setStoppingScan(false);
    setFeedback(null);
    setScanPage(1);

    try {
      const result = await api.runArpScan(trimmedSubnet, controller.signal);
      setScanResult(result);
      setScanPage(1);
      const invRes = await api.listInventory();
      setInventory(invRes.assets);
      await onMonitoringRefresh();
      if (result.interrupted) {
        setFeedback({
          type: 'success',
          text: `Varredura interrompida pelo usuário. Exibindo ${result.summary.total_found} dispositivo(s) encontrados até o momento da pausa.`,
        });
      } else {
        setFeedback({
          type: 'success',
          text: `Varredura ARP concluída em ${(result.duration_ms / 1000).toFixed(1)}s na sub-rede ${result.subnet}: ${result.summary.total_found} dispositivo(s) encontrados (${result.summary.pendentes} pendentes, ${result.summary.ips_atualizados} IP(s) atualizados).`,
        });
      }
    } catch (err: unknown) {
      const isAbortError =
        userStoppedScanRef.current ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');

      if (isAbortError) {
        try {
          const lastRes = await api.getLastDiscoveryScan();
          if (lastRes.result) {
            setScanResult(lastRes.result);
            setScanPage(1);
          }
          setFeedback({
            type: 'success',
            text: lastRes.result
              ? `Varredura interrompida pelo usuário. Exibindo ${lastRes.result.summary.total_found} dispositivo(s) encontrados até a interrupção.`
              : 'Varredura interrompida pelo usuário.',
          });
        } catch {
          setFeedback({
            type: 'success',
            text: 'Varredura interrompida pelo usuário.',
          });
        }
      } else {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Erro ao executar varredura ARP.',
        });
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setScanning(false);
      setStoppingScan(false);
    }
  }

  async function handleStopScan() {
    if (!scanning || stoppingScan) return;
    setStoppingScan(true);
    userStoppedScanRef.current = true;

    const currentController = scanAbortRef.current;
    // Garante que a requisição seja encerrada no frontend caso o backend demore a responder após o sinal
    const safetyTimer = window.setTimeout(() => {
      currentController?.abort();
    }, 1800);

    try {
      const res = await api.stopArpScan();
      if (res.result) {
        setScanResult(res.result);
        setScanPage(1);
      }
    } catch {
      currentController?.abort();
    } finally {
      window.clearTimeout(safetyTimer);
    }
  }

  async function handleClearScanResults() {
    if (scanning) return;
    setScanResult(null);
    setScanPage(1);
    setFeedback({
      type: 'success',
      text: 'Tela de busca limpa. Nenhum ativo salvo no inventário foi alterado.',
    });
    try {
      await api.clearDiscoveryResults();
    } catch {
      // ignora erro de rede ao limpar cache em memória; o estado local já foi limpo
    }
  }

  function openCreateManualModal() {
    setEditingAsset(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setSnmpProbeResult(null);
    setHighlightSnmp(false);
    setModalOpen(true);
  }

  function openRegisterFromDiscovery(
    device: DiscoveredDevice,
    options?: { focusSnmp?: boolean },
  ) {
    if (device.inventory_asset) {
      openEditModal(device.inventory_asset, options);
      return;
    }
    const defaultMode: MonitoringMode = options?.focusSnmp
      ? 'SNMP_PING'
      : device.suggested_asset_type === 'switch'
        ? 'SNMP_PING'
        : device.suggested_asset_type === 'periferico'
          ? 'SOMENTE_PING'
          : 'CLIENTE_PING';
    setEditingAsset(null);
    setForm({
      nome: device.suggested_name,
      ip_address: device.ip_address,
      mac_address: device.mac_address,
      fabricante: device.fabricante,
      modelo: device.modelo ?? '',
      localizacao: '',
      firmware: device.firmware ?? '',
      asset_type: options?.focusSnmp
        ? monitoringModeToAssetType('SNMP_PING', device.suggested_asset_type)
        : device.suggested_asset_type,
      monitoring_mode: defaultMode,
      grupo_id: '',
      status_monitoramento: true,
      snmp_version: '2c',
      snmp_community: 'public',
      snmp_port: 161,
    });
    setFormError(null);
    setSnmpProbeResult(null);
    setHighlightSnmp(Boolean(options?.focusSnmp));
    setModalOpen(true);
    if (options?.focusSnmp) {
      window.setTimeout(() => {
        snmpSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }

  function openEditModal(asset: InventoryAsset, options?: { focusSnmp?: boolean }) {
    const currentMode = resolveMonitoringMode({
      monitoring_mode: asset.monitoring_mode,
      snmp_enabled: asset.snmp_enabled,
      asset_type: asset.asset_type,
    });
    const mode: MonitoringMode = options?.focusSnmp ? 'SNMP_PING' : currentMode;
    setEditingAsset(asset);
    setForm({
      nome: asset.nome,
      ip_address: asset.ip_address,
      mac_address: asset.mac_address,
      fabricante: asset.fabricante,
      modelo: asset.modelo,
      localizacao: asset.localizacao,
      firmware: asset.firmware ?? '',
      asset_type: options?.focusSnmp
        ? monitoringModeToAssetType('SNMP_PING', asset.asset_type)
        : asset.asset_type,
      monitoring_mode: mode,
      grupo_id: asset.grupo_id ? String(asset.grupo_id) : '',
      status_monitoramento: asset.status_monitoramento,
      snmp_version: asset.snmp_version === '1' ? '1' : '2c',
      snmp_community: asset.snmp_community || 'public',
      snmp_port: asset.snmp_port || 161,
    });
    setFormError(null);
    setSnmpProbeResult(null);
    setHighlightSnmp(Boolean(options?.focusSnmp));
    setModalOpen(true);
    if (options?.focusSnmp) {
      window.setTimeout(() => {
        snmpSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }

  async function handleCollectSnmpInDiscovery() {
    setSnmpProbeResult(null);
    const targetIp = form.ip_address.trim();
    if (!targetIp) {
      setSnmpProbeResult({
        ok: false,
        error: 'Informe o Endereço IP do ativo antes de coletar via SNMP.',
      });
      return;
    }

    setCollectingSnmp(true);
    try {
      const res = await api.testSnmp({
        ip_address: targetIp,
        snmp_version: form.snmp_version,
        snmp_community: form.snmp_community.trim() || 'public',
        snmp_port: Number(form.snmp_port) || 161,
      });
      setSnmpProbeResult(res);

      if (res.ok) {
        setForm((prev) => ({
          ...prev,
          nome: res.sys_name?.trim() ? res.sys_name.trim() : prev.nome,
          modelo: res.sys_descr?.trim() ? res.sys_descr.trim() : prev.modelo,
          localizacao: res.sys_location?.trim() ? res.sys_location.trim() : prev.localizacao,
          firmware: res.firmware?.trim() ? res.firmware.trim() : prev.firmware,
        }));
      }
    } catch (err: unknown) {
      setSnmpProbeResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Sem resposta SNMP no IP informado.',
      });
    } finally {
      setCollectingSnmp(false);
    }
  }

  async function handleSubmitForm(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    const resolvedAssetType = monitoringModeToAssetType(form.monitoring_mode, form.asset_type);
    const err = validateInventoryInput({
      nome: form.nome,
      ip_address: form.ip_address,
      mac_address: form.mac_address,
      fabricante: form.fabricante,
      localizacao: form.localizacao,
      asset_type: resolvedAssetType,
    });
    if (err) {
      setFormError(err);
      return;
    }

    const payload: InventoryAssetPayload = {
      nome: form.nome.trim(),
      ip_address: form.ip_address.trim(),
      mac_address: form.mac_address.trim(),
      fabricante: form.fabricante.trim(),
      modelo: form.modelo.trim(),
      localizacao: form.localizacao.trim(),
      firmware: form.firmware.trim() ? form.firmware.trim() : null,
      asset_type: resolvedAssetType,
      monitoring_mode: form.monitoring_mode,
      grupo_id: form.grupo_id ? Number(form.grupo_id) : null,
      status_monitoramento: form.status_monitoramento,
      snmp_enabled: form.monitoring_mode === 'SNMP_PING',
      snmp_version: form.snmp_version,
      snmp_community: form.snmp_community.trim() || 'public',
      snmp_port: Number(form.snmp_port) || 161,
    };

    setSaving(true);
    try {
      if (editingAsset) {
        await api.updateInventoryAsset(editingAsset.id, payload);
        setFeedback({
          type: 'success',
          text: `Ativo "${payload.nome}" atualizado no inventário${payload.status_monitoramento ? ' e sincronizado com o monitoramento' : ''}.`,
        });
      } else {
        await api.createInventoryAsset(payload);
        setFeedback({
          type: 'success',
          text: `Ativo "${payload.nome}" cadastrado no inventário${payload.status_monitoramento ? ' e integrado ao monitoramento contínuo' : ''}.`,
        });
      }
      setModalOpen(false);
      const invRes = await api.listInventory();
      setInventory(invRes.assets);
      await onMonitoringRefresh();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Não foi possível salvar o ativo.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDelete) return;
    try {
      await api.deleteInventoryAsset(confirmDelete.id, removeFromMonitoring);
      setFeedback({
        type: 'success',
        text: `Ativo "${confirmDelete.nome}" removido do inventário${removeFromMonitoring ? ' e do monitoramento' : ''}.`,
      });
      setConfirmDelete(null);
      const invRes = await api.listInventory();
      setInventory(invRes.assets);
      await onMonitoringRefresh();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao excluir ativo do inventário.',
      });
    }
  }

  function buildFilterSummaryText(): string | undefined {
    const parts: string[] = [];
    if (search.trim()) parts.push(`Busca="${search.trim()}"`);
    if (groupFilter === 'sem_grupo') {
      parts.push('Grupo=Sem grupo');
    } else if (groupFilter !== 'todos') {
      const grp = groups.find((g) => String(g.id) === groupFilter);
      parts.push(`Grupo=${grp?.nome ?? groupFilter}`);
    }
    if (vendorFilter !== 'todos') parts.push(`Fabricante=${vendorFilter}`);
    if (locationFilter !== 'todos') parts.push(`Localização=${locationFilter}`);
    if (monitoringFilter === 'ativos') parts.push('Somente Monitorados');
    if (monitoringFilter === 'inativos') parts.push('Somente Inventário');
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }

  function handleExport(format: 'csv' | 'xlsx' | 'pdf') {
    if (filteredInventory.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Não há ativos no inventário (ou no filtro atual) para exportar.',
      });
      return;
    }
    if (format === 'csv') {
      exportInventoryCsv(filteredInventory);
      setFeedback({
        type: 'success',
        text: `Relatório CSV exportado com ${filteredInventory.length} ativo(s).`,
      });
    } else if (format === 'xlsx') {
      exportInventoryExcel(filteredInventory);
      setFeedback({
        type: 'success',
        text: `Planilha Excel (.xlsx) exportada com ${filteredInventory.length} ativo(s).`,
      });
    } else {
      exportInventoryPdf(filteredInventory, buildFilterSummaryText());
      setFeedback({
        type: 'success',
        text: `Relatório PDF gerado com ${filteredInventory.length} ativo(s).`,
      });
    }
  }

  const pendingCount = liveDiscoveredDevices.filter((d) => d.sync_status === 'pendente').length;
  const dhcpUpdatedCount = liveDiscoveredDevices.filter((d) => d.sync_status === 'ip_atualizado').length;
  const monitoredInventoryCount = inventory.filter((a) => a.status_monitoramento).length;

  return (
    <div className="space-y-5">
      {/* KPI Summary Cards */}
      <section aria-label="Resumo de descoberta e inventário" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Ativos no Inventário</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">
            {inventory.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">Chave única por MAC Address</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Integrados ao Monitoramento</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-emerald-700 tabular-nums">
            {monitoredInventoryCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Monitoramento contínuo ativo</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Pendentes de Cadastro</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-amber-700 tabular-nums">
            {pendingCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Descobertos na última varredura</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">IPs Atualizados (DHCP)</p>
          <p className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-sky-700 tabular-nums">
            {dhcpUpdatedCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Conciliados automaticamente</p>
        </div>
      </section>

      {/* Tabs & Primary Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setTab('scan')}
            className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              tab === 'scan'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Radar className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Varredura ARP ({liveDiscoveredDevices.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('inventory')}
            className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              tab === 'inventory'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Gestão de Inventário ({inventory.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Atualizar</span>
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={openCreateManualModal}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Cadastro Manual</span>
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`rounded-xl border px-4 py-3 text-xs flex items-start justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span className="leading-relaxed">{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Fechar aviso"
            className="p-1 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* TAB 1: VARREDURA ARP E DESCOBERTA */}
      {tab === 'scan' && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
              <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
                {subnets.length > 0 && (
                  <div>
                    <label htmlFor="subnet-preset" className="block text-xs font-medium text-slate-700">
                      Interfaces de rede detectadas
                    </label>
                    <select
                      id="subnet-preset"
                      value={subnets.some((s) => s.cidr === subnetInput.trim()) ? subnetInput.trim() : '__custom__'}
                      onChange={(e) => {
                        if (e.target.value !== '__custom__') {
                          updateSubnetValue(e.target.value);
                        } else {
                          subnetInputRef.current?.focus();
                          subnetInputRef.current?.select();
                        }
                      }}
                      className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      {subnets.map((s) => (
                        <option key={s.cidr} value={s.cidr}>
                          {s.cidr} — {s.interface_name} ({s.ip_address})
                        </option>
                      ))}
                      <option value="__custom__">Sub-rede personalizada...</option>
                    </select>
                  </div>
                )}

                <div>
                  <label htmlFor="subnet-cidr" className="block text-xs font-medium text-slate-700">
                    Sub-rede CIDR para Varredura ARP (/8 a /30)
                  </label>
                  <input
                    ref={subnetInputRef}
                    id="subnet-cidr"
                    type="text"
                    value={subnetInput}
                    onChange={(e) => updateSubnetValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canEdit && !scanning) {
                        e.preventDefault();
                        void handleRunScan();
                      }
                    }}
                    placeholder="192.168.1.0/24 ou 10.0.0.0/16"
                    className={`mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border font-mono text-sm focus:outline-none focus:ring-2 ${
                      subnetInput.trim() && !isValidCidrSubnet(subnetInput)
                        ? 'border-red-400 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-300 focus:border-sky-600 focus:ring-sky-600/20'
                    }`}
                  />
                </div>
              </div>

              {canEdit && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void handleRunScan()}
                    className="min-h-[40px] px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <Radar className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
                    <span>{scanning ? 'Varrendo rede ARP...' : 'Iniciar Varredura ARP'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={!scanning || stoppingScan}
                    onClick={() => void handleStopScan()}
                    className="min-h-[40px] px-4 py-2 rounded-lg border border-red-300 bg-red-50 text-red-700 text-sm font-semibold hover:bg-red-600 hover:text-white hover:border-red-600 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-red-50 disabled:hover:text-red-700 disabled:hover:border-red-300 inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                    <span>{stoppingScan ? 'Parando...' : 'Parar Busca'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={scanning || (!scanResult && liveDiscoveredDevices.length === 0)}
                    onClick={() => void handleClearScanResults()}
                    className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <Eraser className="w-4 h-4" aria-hidden="true" />
                    <span>Limpar Tela</span>
                  </button>
                </div>
              )}
            </div>

            <p className="text-xs text-slate-500">
              A varredura aceita qualquer faixa CIDR entre <strong>/8 e /30</strong>, dispara consultas rápidas na rede, lê a tabela ARP real do sistema, identifica o <strong>Fabricante (OUI)</strong> pelo MAC Address, tenta coletar <strong>Modelo/Firmware</strong> (SNMP, HTTP e SSH) e concilia automaticamente mudanças de IP via DHCP.
            </p>
            {scanResult?.scan_note && (
              <p className="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                {scanResult.scan_note}
              </p>
            )}
          </section>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700">
                Dispositivos Descobertos na Rede Local
              </p>
              {scanResult && (
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  Sub-rede {scanResult.subnet} · {new Date(scanResult.scanned_at).toLocaleTimeString('pt-BR')} ·{' '}
                  {(scanResult.duration_ms / 1000).toFixed(1)}s
                </p>
              )}
            </div>

            {scanning ? (
              <div className="p-10 text-center space-y-2">
                <Radar className="w-8 h-8 text-sky-600 mx-auto animate-spin" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-900">
                  Varrendo sub-rede {subnetInput}...
                </p>
                <p className="text-xs text-slate-500">
                  Descobrindo IPs ativos, lendo tabela ARP, consultando fabricantes (OUI) e banners SNMP/HTTP/SSH.
                </p>
              </div>
            ) : liveDiscoveredDevices.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Wifi className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
                <p className="text-sm font-semibold text-slate-900">
                  Nenhuma varredura ARP executada ainda
                </p>
                <p className="text-xs text-slate-500">
                  Clique em <strong>Iniciar Varredura ARP</strong> acima para descobrir todos os equipamentos conectados na sua rede local.
                </p>
              </div>
            ) : (
              <>
                <div className="hidden lg:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                        <th className="py-3 px-4">IP Descoberto</th>
                        <th className="py-3 px-4">MAC Address</th>
                        <th className="py-3 px-4">Fabricante (OUI)</th>
                        <th className="py-3 px-4">Modelo / Firmware</th>
                        <th className="py-3 px-4">Situação no Inventário</th>
                        <th className="py-3 px-4 text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {paginatedDiscoveredDevices.map((dev) => (
                        <tr key={dev.mac_address} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                            <div>{dev.ip_address}</div>
                            {dev.is_local_host && (
                              <span className="text-[11px] font-sans font-medium text-sky-700">
                                Esta máquina (Host)
                              </span>
                            )}
                            {dev.previous_ip && (
                              <div className="text-[11px] text-amber-700 font-sans">
                                Anterior: {dev.previous_ip}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                            {dev.mac_address}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-800">
                            <div className="font-medium">{dev.fabricante}</div>
                            {dev.hostname && (
                              <div className="text-[11px] font-mono text-slate-500">{dev.hostname}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600 max-w-xs">
                            <div className="truncate" title={dev.modelo ?? ''}>
                              {dev.modelo || '—'}
                            </div>
                            {dev.firmware && (
                              <div className="text-[11px] font-mono text-slate-500 truncate" title={dev.firmware}>
                                FW: {dev.firmware}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {dev.sync_status === 'pendente' ? (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                  Pendente de Cadastro
                                </span>
                              ) : dev.sync_status === 'ip_atualizado' ? (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-50 text-sky-800 border border-sky-200">
                                  IP Atualizado (DHCP)
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  Cadastrado · {dev.inventory_asset?.nome}
                                </span>
                              )}
                              {dev.inventory_asset?.grupo && (
                                <GroupBadge group={dev.inventory_asset.grupo} size="xs" />
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {canEdit && (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  title="Configurar Monitoramento SNMP"
                                  aria-label={`Configurar Monitoramento SNMP para ${dev.ip_address}`}
                                  onClick={() => openRegisterFromDiscovery(dev, { focusSnmp: true })}
                                  className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer ${
                                    dev.inventory_asset?.monitoring_mode === 'SNMP_PING'
                                      ? 'border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100'
                                      : 'border-slate-200 bg-white text-slate-600 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700'
                                  }`}
                                >
                                  <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openRegisterFromDiscovery(dev)}
                                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                                    dev.sync_status === 'pendente'
                                      ? 'bg-sky-600 text-white hover:bg-sky-700'
                                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {dev.sync_status === 'pendente' ? 'Cadastrar Ativo' : 'Editar'}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards for Discovery */}
                <div className="lg:hidden divide-y divide-slate-200">
                  {paginatedDiscoveredDevices.map((dev) => (
                    <div key={dev.mac_address} className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-mono text-sm font-semibold text-slate-900">
                            {dev.ip_address}
                          </p>
                          <p className="font-mono text-xs text-slate-500">{dev.mac_address}</p>
                        </div>
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                            dev.sync_status === 'pendente'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : dev.sync_status === 'ip_atualizado'
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          }`}
                        >
                          {dev.sync_status === 'pendente'
                            ? 'Pendente'
                            : dev.sync_status === 'ip_atualizado'
                              ? 'IP Atualizado'
                              : 'Cadastrado'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs text-slate-700 font-medium">{dev.fabricante}</p>
                        {dev.inventory_asset?.grupo && (
                          <GroupBadge group={dev.inventory_asset.grupo} size="xs" />
                        )}
                      </div>
                      {(dev.modelo || dev.firmware) && (
                        <p className="text-xs text-slate-500">
                          {dev.modelo || '—'} {dev.firmware ? `· FW: ${dev.firmware}` : ''}
                        </p>
                      )}
                      {canEdit && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            title="Configurar Monitoramento SNMP"
                            onClick={() => openRegisterFromDiscovery(dev, { focusSnmp: true })}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-sky-800 text-xs font-semibold hover:bg-sky-100 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>SNMP</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openRegisterFromDiscovery(dev)}
                            className={`flex-1 min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                              dev.sync_status === 'pendente'
                                ? 'bg-sky-600 text-white'
                                : 'border border-slate-300 bg-white text-slate-700'
                            }`}
                          >
                            {dev.sync_status === 'pendente' ? 'Cadastrar no Inventário' : 'Editar Cadastro'}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <PaginationBar
                  totalItems={liveDiscoveredDevices.length}
                  currentPage={scanPage}
                  pageSize={scanPageSize}
                  onPageChange={setScanPage}
                  onPageSizeChange={(size) => {
                    setScanPageSize(size);
                    setScanPage(1);
                  }}
                  itemLabel="ativos encontrados"
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: GESTÃO DE INVENTÁRIO & RELATÓRIOS */}
      {tab === 'inventory' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Filtros + Botões de Exportação */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/40 space-y-3">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 flex-1">
                <div className="relative">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar nome, IP, MAC, grupo..."
                    className="w-full min-h-[38px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <GroupSelect
                  ariaLabel="Filtrar por grupo"
                  value={groupFilter}
                  onChange={setGroupFilter}
                  groups={groups}
                  includeAllOption
                  allLabel="Todos os grupos"
                  noneValue="sem_grupo"
                  noneLabel="Sem grupo"
                  size="sm"
                />

                <select
                  aria-label="Filtrar por fabricante"
                  value={vendorFilter}
                  onChange={(e) => setVendorFilter(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="todos">Todos os fabricantes</option>
                  {vendorOptions.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtrar por localização"
                  value={locationFilter}
                  onChange={(e) => setLocationFilter(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="todos">Todas as localizações</option>
                  {locationOptions.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtrar por monitoramento"
                  value={monitoringFilter}
                  onChange={(e) => setMonitoringFilter(e.target.value as 'todos' | 'ativos' | 'inativos')}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="todos">Todos os status</option>
                  <option value="ativos">Monitoramento ativo</option>
                  <option value="inativos">Somente inventário</option>
                </select>
              </div>

              {/* Botões de Relatório (CSV, Excel, PDF) */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleExport('csv')}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('xlsx')}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Excel (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('pdf')}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-sky-600 text-white text-xs font-semibold hover:bg-slate-800 dark:hover:bg-sky-500 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Exportar PDF</span>
                </button>
              </div>
            </div>
          </div>

          {loadingInventory ? (
            <div className="p-8 space-y-3" aria-busy="true">
              <div className="h-10 bg-slate-100 rounded animate-pulse" />
              <div className="h-10 bg-slate-100 rounded animate-pulse" />
            </div>
          ) : filteredInventory.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <HardDrive className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-900">
                Nenhum ativo encontrado no inventário
              </p>
              <p className="text-xs text-slate-500">
                Execute uma varredura ARP na aba anterior ou cadastre um ativo manualmente.
              </p>
            </div>
          ) : (
            <>
              <div className="hidden lg:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Nome / Tipo</th>
                      <th className="py-3 px-4">Grupo</th>
                      <th className="py-3 px-4">IP / MAC Address</th>
                      <th className="py-3 px-4">Fabricante / Modelo</th>
                      <th className="py-3 px-4">Localização</th>
                      <th className="py-3 px-4">Firmware</th>
                      <th className="py-3 px-4">Status / Verificação</th>
                      {canEdit && <th className="py-3 px-4 text-right">Ações</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {paginatedInventory.map((asset) => (
                      <tr key={asset.id} className="hover:bg-slate-50/70 align-top">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">{asset.nome}</p>
                          <p className="text-xs text-slate-500">{assetTypeLabel(asset.asset_type)}</p>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <GroupBadge group={asset.grupo} size="sm" emptyVariant="pill" />
                        </td>
                        <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">
                          <p className="font-semibold text-slate-800">{asset.ip_address}</p>
                          <p className="text-slate-500">{asset.mac_address}</p>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <p className="font-medium text-slate-800">{asset.fabricante}</p>
                          <p className="text-slate-500">{asset.modelo || '—'}</p>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700">{asset.localizacao}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-600">
                          {asset.firmware || '—'}
                        </td>
                        <td className="py-3 px-4 text-xs whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            {asset.status_monitoramento ? (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                  asset.monitoring_status === 'offline'
                                    ? 'bg-red-50 text-red-700 border-red-200'
                                    : asset.monitoring_status === 'alerta'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                Monitorado
                                {asset.monitoring_status ? ` · ${statusLabel(asset.monitoring_status)}` : ''}
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                                Somente Inventário
                              </span>
                            )}
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {new Date(asset.ultima_verificacao).toLocaleString('pt-BR')}
                            </span>
                          </div>
                        </td>
                        {canEdit && (
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                title="Configurar Monitoramento SNMP"
                                aria-label={`Configurar Monitoramento SNMP de ${asset.nome}`}
                                onClick={() => openEditModal(asset, { focusSnmp: true })}
                                className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer ${
                                  resolveMonitoringMode({
                                    monitoring_mode: asset.monitoring_mode,
                                    snmp_enabled: asset.snmp_enabled,
                                    asset_type: asset.asset_type,
                                  }) === 'SNMP_PING'
                                    ? 'border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100'
                                    : 'border-slate-200 text-slate-600 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700'
                                }`}
                              >
                                <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                title="Editar Ativo"
                                onClick={() => openEditModal(asset)}
                                aria-label={`Editar ${asset.nome}`}
                                className="w-8 h-8 rounded-lg border border-slate-200 inline-flex items-center justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                title="Excluir Ativo"
                                onClick={() => {
                                  setConfirmDelete(asset);
                                  setRemoveFromMonitoring(Boolean(asset.network_asset_id));
                                }}
                                aria-label={`Excluir ${asset.nome}`}
                                className="w-8 h-8 rounded-lg border border-red-200 inline-flex items-center justify-center text-red-600 hover:bg-red-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Inventory Cards */}
              <div className="lg:hidden divide-y divide-slate-200">
                {paginatedInventory.map((asset) => (
                  <div key={asset.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-sm text-slate-900">{asset.nome}</p>
                          <GroupBadge group={asset.grupo} size="xs" emptyVariant="pill" />
                        </div>
                        <p className="font-mono text-xs text-slate-600">
                          {asset.ip_address} · {asset.mac_address}
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${
                          asset.status_monitoramento
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {asset.status_monitoramento ? 'Monitorado' : 'Inventário'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {asset.fabricante} {asset.modelo ? `· ${asset.modelo}` : ''} · {asset.localizacao}
                    </p>
                    {asset.firmware && (
                      <p className="text-xs font-mono text-slate-500">Firmware: {asset.firmware}</p>
                    )}
                    {canEdit && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          title="Configurar Monitoramento SNMP"
                          onClick={() => openEditModal(asset, { focusSnmp: true })}
                          className="min-h-[36px] px-3 rounded-lg border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>SNMP</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(asset)}
                          className="flex-1 min-h-[36px] rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDelete(asset);
                            setRemoveFromMonitoring(Boolean(asset.network_asset_id));
                          }}
                          className="flex-1 min-h-[36px] rounded-lg border border-red-200 text-xs font-medium text-red-700 cursor-pointer"
                        >
                          Excluir
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <PaginationBar
                totalItems={filteredInventory.length}
                currentPage={invPage}
                pageSize={invPageSize}
                onPageChange={setInvPage}
                onPageSizeChange={(size) => {
                  setInvPageSize(size);
                  setInvPage(1);
                }}
                itemLabel="ativos no inventário"
              />
            </>
          )}
        </div>
      )}

      {/* MODAL: CADASTRO / EDIÇÃO DE ATIVO NO INVENTÁRIO */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inventory-modal-title"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setModalOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-xl bg-white border border-slate-200 rounded-2xl shadow-xl z-10 overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h2 id="inventory-modal-title" className="font-display text-base font-semibold text-slate-900">
                  {editingAsset ? 'Editar Ativo do Inventário' : 'Cadastrar Ativo Descoberto'}
                </h2>
                <p className="text-xs text-slate-500">
                  Identificação única pelo endereço MAC com integração direta ao monitoramento.
                </p>
              </div>
              <button
                type="button"
                aria-label="Fechar formulário"
                onClick={() => setModalOpen(false)}
                className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="p-5 space-y-4 overflow-y-auto">
              {formError && (
                <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label htmlFor="inv-nome" className="block text-xs font-medium text-slate-700">
                    Nome do Ativo *
                  </label>
                  <input
                    id="inv-nome"
                    type="text"
                    required
                    value={form.nome}
                    onChange={(e) => setForm({ ...form, nome: e.target.value })}
                    placeholder="Ex.: Switch Core Andar 2 / Notebook Financeiro"
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-ip" className="block text-xs font-medium text-slate-700">
                    Endereço IP *
                  </label>
                  <input
                    id="inv-ip"
                    type="text"
                    required
                    value={form.ip_address}
                    onChange={(e) => setForm({ ...form, ip_address: e.target.value })}
                    placeholder="192.168.1.10"
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-mac" className="block text-xs font-medium text-slate-700">
                    MAC Address (Chave Única) *
                  </label>
                  <input
                    id="inv-mac"
                    type="text"
                    required
                    value={form.mac_address}
                    onChange={(e) => setForm({ ...form, mac_address: e.target.value })}
                    placeholder="AA:BB:CC:DD:EE:FF"
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-sm uppercase focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-fabricante" className="block text-xs font-medium text-slate-700">
                    Fabricante (OUI) *
                  </label>
                  <input
                    id="inv-fabricante"
                    type="text"
                    required
                    value={form.fabricante}
                    onChange={(e) => setForm({ ...form, fabricante: e.target.value })}
                    placeholder="Ex.: Cisco, TP-Link, Dell..."
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-modelo" className="block text-xs font-medium text-slate-700">
                    Modelo (opcional)
                  </label>
                  <input
                    id="inv-modelo"
                    type="text"
                    value={form.modelo}
                    onChange={(e) => setForm({ ...form, modelo: e.target.value })}
                    placeholder="Ex.: RB750Gr3, OptiPlex 7090..."
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-localizacao" className="block text-xs font-medium text-slate-700">
                    Localização / Setor *
                  </label>
                  <input
                    id="inv-localizacao"
                    type="text"
                    required
                    value={form.localizacao}
                    onChange={(e) => setForm({ ...form, localizacao: e.target.value })}
                    placeholder="Ex.: Rack TI, Recepção, Sala 04..."
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-firmware" className="block text-xs font-medium text-slate-700">
                    Firmware / SO (opcional)
                  </label>
                  <input
                    id="inv-firmware"
                    type="text"
                    value={form.firmware}
                    onChange={(e) => setForm({ ...form, firmware: e.target.value })}
                    placeholder="Ex.: v7.14.2, OpenSSH_9.6..."
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="inv-type" className="block text-xs font-medium text-slate-700">
                    Tipo de Equipamento / Monitoramento
                  </label>
                  <select
                    id="inv-type"
                    value={form.monitoring_mode}
                    onChange={(e) => {
                      const nextMode = e.target.value as MonitoringMode;
                      setForm({
                        ...form,
                        monitoring_mode: nextMode,
                        asset_type: monitoringModeToAssetType(nextMode, form.asset_type),
                      });
                      setSnmpProbeResult(null);
                    }}
                    className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="CLIENTE_PING">Telemetria Cliente + Ping</option>
                    <option value="SNMP_PING">Telemetria SNMP + Ping</option>
                    <option value="SOMENTE_PING">Somente Ping</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="inv-grupo" className="block text-xs font-medium text-slate-700">
                    Grupo de Ativo
                  </label>
                  <GroupSelect
                    id="inv-grupo"
                    ariaLabel="Grupo de Ativo"
                    value={form.grupo_id}
                    onChange={(next) => setForm({ ...form, grupo_id: next })}
                    groups={groups}
                    noneValue=""
                    noneLabel="Sem grupo"
                    size="sm"
                    className="mt-1"
                  />
                </div>

                {form.monitoring_mode === 'CLIENTE_PING' && (
                  <div className="sm:col-span-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
                    <strong>Telemetria Cliente + Ping:</strong> requer o cliente/agente de telemetria instalado no host (<span className="font-mono">netpulse_local.py --agent</span>) ou monitoramento da máquina local.
                  </div>
                )}

                {form.monitoring_mode !== 'SNMP_PING' && (
                  <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
                    <span className="text-xs text-slate-600">
                      Equipamento com suporte SNMP (Switch, Firewall, Nobreak, Câmera IP)?
                    </span>
                    <button
                      type="button"
                      title="Configurar Monitoramento SNMP"
                      onClick={() => {
                        setForm({
                          ...form,
                          monitoring_mode: 'SNMP_PING',
                          asset_type: monitoringModeToAssetType('SNMP_PING', form.asset_type),
                        });
                        setHighlightSnmp(true);
                        setSnmpProbeResult(null);
                      }}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-sky-300 bg-sky-50 text-sky-800 text-xs font-semibold hover:bg-sky-100 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Configurar SNMP</span>
                    </button>
                  </div>
                )}

                {form.monitoring_mode === 'SNMP_PING' && (
                  <div
                    ref={snmpSectionRef}
                    className={`sm:col-span-2 rounded-xl border p-3.5 space-y-3 transition-colors ${
                      highlightSnmp
                        ? 'border-sky-400 bg-sky-50/60 ring-2 ring-sky-500/15'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                        <Radio className="w-3.5 h-3.5 text-sky-600" aria-hidden="true" />
                        <span>Configuração SNMP (v1 / v2c)</span>
                      </p>
                      <button
                        type="button"
                        disabled={collectingSnmp}
                        onClick={() => void handleCollectSnmpInDiscovery()}
                        className="min-h-[34px] px-3 py-1.5 rounded-lg border border-sky-300 bg-sky-50 text-sky-800 text-xs font-semibold hover:bg-sky-100 disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        {collectingSnmp ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {collectingSnmp
                            ? 'Coletando via SNMP...'
                            : 'Testar e Coletar Métricas via SNMP'}
                        </span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-3">
                        <label htmlFor="inv-snmp-ver" className="block text-xs font-medium text-slate-700">
                          Versão SNMP
                        </label>
                        <select
                          id="inv-snmp-ver"
                          value={form.snmp_version}
                          onChange={(e) =>
                            setForm({ ...form, snmp_version: e.target.value as SnmpVersion })
                          }
                          className="mt-1 w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
                        >
                          <option value="2c">SNMP v2c</option>
                          <option value="1">SNMP v1</option>
                        </select>
                      </div>

                      <div className="sm:col-span-6">
                        <label htmlFor="inv-snmp-comm" className="block text-xs font-medium text-slate-700">
                          Community (Leitura)
                        </label>
                        <input
                          id="inv-snmp-comm"
                          type="text"
                          value={form.snmp_community}
                          onChange={(e) => setForm({ ...form, snmp_community: e.target.value })}
                          placeholder="public"
                          className="mt-1 w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label htmlFor="inv-snmp-port" className="block text-xs font-medium text-slate-700">
                          Porta UDP
                        </label>
                        <input
                          id="inv-snmp-port"
                          type="number"
                          min={1}
                          max={65535}
                          value={form.snmp_port}
                          onChange={(e) => setForm({ ...form, snmp_port: Number(e.target.value) })}
                          className="mt-1 w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono tabular-nums"
                        />
                      </div>
                    </div>

                    {snmpProbeResult && (
                      <div
                        role="status"
                        className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
                          snmpProbeResult.ok
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-900'
                        }`}
                      >
                        {snmpProbeResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                        )}
                        <div className="space-y-0.5 min-w-0">
                          {snmpProbeResult.ok ? (
                            <>
                              <p className="font-semibold">
                                SNMP coletado com sucesso! Campos preenchidos automaticamente.
                                {snmpProbeResult.vendor ? ` (${snmpProbeResult.vendor})` : ''}
                              </p>
                              {snmpProbeResult.sys_descr && (
                                <p className="font-mono text-[11px] opacity-85 truncate">
                                  {snmpProbeResult.sys_descr}
                                </p>
                              )}
                              <p className="font-mono text-[11px]">
                                {snmpProbeResult.vendor === 'ups' ? 'Carga Saída' : 'CPU'}:{' '}
                                {snmpProbeResult.cpu_usage !== null && snmpProbeResult.cpu_usage !== undefined ? `${snmpProbeResult.cpu_usage}%` : '—'} ·{' '}
                                {snmpProbeResult.vendor === 'ups' ? 'Bateria' : 'Memória'}:{' '}
                                {snmpProbeResult.memory_usage !== null && snmpProbeResult.memory_usage !== undefined ? `${snmpProbeResult.memory_usage}%` : '—'} ·{' '}
                                {snmpProbeResult.vendor === 'ups' ? 'Temp. Bat.' : 'Temp.'}:{' '}
                                {snmpProbeResult.temperature_c !== null && snmpProbeResult.temperature_c !== undefined ? `${snmpProbeResult.temperature_c}°C` : '—'}
                              </p>
                            </>
                          ) : (
                            <p className="leading-relaxed">{snmpProbeResult.error}</p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="sm:col-span-2">
                  <label className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-sky-200 bg-sky-50 flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.status_monitoramento}
                      onChange={(e) => setForm({ ...form, status_monitoramento: e.target.checked })}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                    />
                    <span className="text-xs font-semibold text-sky-900">
                      Incluir no Monitoramento Contínuo
                    </span>
                  </label>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[38px] px-5 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Salvando...' : editingAsset ? 'Salvar Alterações' : 'Salvar no Inventário'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CONFIRMAÇÃO DE EXCLUSÃO */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setConfirmDelete(null)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-md bg-white border border-slate-200 rounded-2xl p-5 shadow-xl z-10 space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Remover ativo do inventário?
            </h3>
            <p className="text-sm text-slate-600">
              Deseja excluir <strong>{confirmDelete.nome}</strong> ({confirmDelete.ip_address} ·{' '}
              <span className="font-mono text-xs">{confirmDelete.mac_address}</span>)?
            </p>
            {confirmDelete.network_asset_id && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeFromMonitoring}
                  onChange={(e) => setRemoveFromMonitoring(e.target.checked)}
                  className="rounded border-slate-300 text-red-600"
                />
                <span>Remover também da tela de Monitoramento Contínuo</span>
              </label>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="min-h-[36px] px-4 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
              >
                Confirmar Exclusão
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
