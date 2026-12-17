import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Moon,
  Network,
  RefreshCw,
  Save,
  ServerCog,
  Sun,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AgentConfigResponse,
  AgentTestConnectionResponse,
} from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { api } from '../services/api';
import { MachineHardwareView } from './MachineHardwareView';
import pkg from '../../package.json';

interface SystemMonitorShellProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
}

const APP_VERSION = pkg.version;
const CURRENT_YEAR = new Date().getFullYear();

export function SystemMonitorShell({ theme, onToggleTheme }: SystemMonitorShellProps) {
  const isDark = theme === 'dark';

  const [configPanelOpen, setConfigPanelOpen] = useState(() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      return qs.get('config') === '1';
    } catch {
      return false;
    }
  });

  const [agentData, setAgentData] = useState<AgentConfigResponse | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [protocol, setProtocol] = useState<'http' | 'https'>('http');
  const [serverHost, setServerHost] = useState('127.0.0.1');
  const [serverPort, setServerPort] = useState('3000');
  const [apiKey, setApiKey] = useState('');
  const [hasSavedApiKey, setHasSavedApiKey] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [intervalSec, setIntervalSec] = useState('5');
  const [assetId, setAssetId] = useState('');
  const [selectedNicId, setSelectedNicId] = useState('');
  const [refreshingNics, setRefreshingNics] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<AgentTestConnectionResponse | null>(null);

  const loadConfig = useCallback(async (hydrateForm = false) => {
    try {
      const res = await api.getAgentConfig();
      setAgentData(res);
      if (hydrateForm) {
        setEnabled(res.config.enabled);
        setProtocol(res.config.protocol);
        setServerHost(res.config.server_host);
        setServerPort(String(res.config.server_port));
        setHasSavedApiKey(res.config.has_api_key);
        setIntervalSec(String(res.config.interval_sec));
        setAssetId(res.config.asset_id ? String(res.config.asset_id) : '');
        const nics = res.network_interfaces ?? [];
        if (res.config.network_interface && res.config.source_ip) {
          const exact = nics.find(
            (n) =>
              n.name.toLowerCase() === res.config.network_interface!.toLowerCase() &&
              n.ip === res.config.source_ip,
          );
          setSelectedNicId(
            exact ? exact.id : `${res.config.network_interface}|${res.config.source_ip}`,
          );
        } else if (res.config.source_ip) {
          const byIp = nics.find((n) => n.ip === res.config.source_ip);
          setSelectedNicId(byIp ? byIp.id : `|${res.config.source_ip}`);
        } else if (res.config.network_interface) {
          const byName = nics.find(
            (n) => n.name.toLowerCase() === res.config.network_interface!.toLowerCase(),
          );
          setSelectedNicId(byName ? byName.id : `${res.config.network_interface}|`);
        } else {
          setSelectedNicId('');
        }
      }
    } catch {
      // ignore transient poll errors
    }
  }, []);

  function resolveSelectedNicPayload(): {
    network_interface: string | null;
    source_ip: string | null;
  } {
    if (!selectedNicId) {
      return { network_interface: null, source_ip: null };
    }
    const found = (agentData?.network_interfaces ?? []).find((n) => n.id === selectedNicId);
    if (found) {
      return { network_interface: found.name, source_ip: found.ip };
    }
    const [rawName = '', rawIp = ''] = selectedNicId.split('|');
    return {
      network_interface: rawName.trim() || null,
      source_ip: rawIp.trim() || null,
    };
  }

  async function handleRefreshInterfaces() {
    setRefreshingNics(true);
    try {
      await loadConfig(false);
    } finally {
      setRefreshingNics(false);
    }
  }

  useEffect(() => {
    document.title = 'System Monitor — NetPulse Local';
    void loadConfig(true);
    const timer = setInterval(() => {
      void loadConfig(false);
    }, 4000);
    return () => clearInterval(timer);
  }, [loadConfig]);

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    try {
      const nicSelection = resolveSelectedNicPayload();
      const res = await api.saveAgentConfig({
        enabled,
        protocol,
        server_host: serverHost.trim(),
        server_port: Number(serverPort),
        api_key: apiKey.trim() || undefined,
        interval_sec: Number(intervalSec),
        asset_id: assetId.trim() ? Number(assetId.trim()) : null,
        network_interface: nicSelection.network_interface,
        source_ip: nicSelection.source_ip,
      });
      setAgentData(res);
      setHasSavedApiKey(res.config.has_api_key);
      setApiKey('');
      setSaveMessage({
        type: 'ok',
        text: 'Configurações do servidor salvas e envio de telemetria atualizado com sucesso.',
      });
    } catch (err: unknown) {
      setSaveMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Falha ao salvar configurações.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    setSaveMessage(null);
    try {
      const nicSelection = resolveSelectedNicPayload();
      const res = await api.testAgentConnection({
        protocol,
        server_host: serverHost.trim(),
        server_port: Number(serverPort),
        api_key: apiKey.trim() || undefined,
        asset_id: assetId.trim() ? Number(assetId.trim()) : null,
        network_interface: nicSelection.network_interface,
        source_ip: nicSelection.source_ip,
      });
      setTestResult(res);
      void loadConfig(false);
    } catch (err: unknown) {
      setTestResult({
        ok: false,
        server_reachable: false,
        telemetry_accepted: false,
        latency_ms: 0,
        matched_asset_name: null,
        matched_asset_id: null,
        message: 'Erro ao testar conexão com o servidor.',
        error: err instanceof Error ? err.message : 'Erro desconhecido.',
      });
    } finally {
      setTesting(false);
    }
  }

  const connStatus = agentData?.status;
  const detectedNics = agentData?.network_interfaces ?? [];
  const physicalNics = detectedNics.filter((n) => !n.is_virtual);
  const virtualNics = detectedNics.filter((n) => n.is_virtual);
  const selectedNicMissing =
    Boolean(selectedNicId) && !detectedNics.some((n) => n.id === selectedNicId);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar — Full HD Exclusive Header (Sem Sidebar) */}
      <header className="sticky top-0 z-20 h-14 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-sky-600 flex items-center justify-center shrink-0 shadow-xs">
            <Activity className="w-4 h-4 text-white" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex items-center gap-2.5">
            <h1 className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 truncate">
              System Monitor
            </h1>
            <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold bg-sky-50 text-sky-700 border border-sky-200">
              Modo Cliente
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {/* Live Connection Status Pill */}
          {connStatus && (
            <button
              type="button"
              onClick={() => setConfigPanelOpen((prev) => !prev)}
              title={
                connStatus.last_error
                  ? `Servidor: ${connStatus.server_url} — ${connStatus.last_error}`
                  : `Servidor: ${connStatus.server_url}`
              }
              className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border cursor-pointer transition-colors ${
                connStatus.state === 'connected'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  : connStatus.state === 'paused'
                    ? 'bg-slate-100 text-slate-600 border-slate-300'
                    : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
              }`}
            >
              {connStatus.state === 'connected' ? (
                <Wifi className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
              )}
              <span>
                {connStatus.state === 'connected'
                  ? `Conectado${connStatus.matched_asset_name ? ` · ${connStatus.matched_asset_name}` : ''}`
                  : connStatus.state === 'paused'
                    ? 'Envio Pausado'
                    : 'Servidor Desconectado'}
              </span>
            </button>
          )}

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
            title={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
            className="w-9 h-9 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-700 cursor-pointer transition-colors"
          >
            {isDark ? (
              <Sun className="w-4 h-4 text-amber-400" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4 text-slate-600" aria-hidden="true" />
            )}
          </button>

          {/* Top-Right Icon Button: Abrir / Fechar Configuração de Servidor (Local) */}
          <button
            type="button"
            onClick={() => setConfigPanelOpen((prev) => !prev)}
            aria-expanded={configPanelOpen}
            aria-label="Configuração de Servidor (Local)"
            title="Configuração de Servidor (Local)"
            className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              configPanelOpen
                ? 'bg-sky-600 text-white border-sky-600 hover:bg-sky-700'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
            }`}
          >
            {configPanelOpen ? (
              <X className="w-4 h-4" aria-hidden="true" />
            ) : (
              <ServerCog className="w-4 h-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">Servidor Local</span>
          </button>
        </div>
      </header>

      {/* Painel Colapsável: Configuração de Servidor (Local) */}
      {configPanelOpen && (
        <div className="border-b border-slate-200 bg-white shadow-xs">
          <div className="max-w-[1920px] mx-auto px-4 sm:px-6 py-5">
            <div className="flex items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center">
                  <ServerCog className="w-4 h-4 text-sky-600" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Configuração de Servidor (Local)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Configure o destino do Servidor NetPulse Local para envio contínuo de telemetria em segundo plano.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfigPanelOpen(false)}
                aria-label="Fechar painel de configuração"
                className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              {/* Form */}
              <form onSubmit={handleSaveConfig} className="xl:col-span-8 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Protocolo
                    </label>
                    <select
                      value={protocol}
                      onChange={(e) => setProtocol(e.target.value === 'https' ? 'https' : 'http')}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-sky-600 focus:outline-none"
                    >
                      <option value="http">HTTP</option>
                      <option value="https">HTTPS</option>
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      IP / Hostname do Servidor NetPulse
                    </label>
                    <input
                      type="text"
                      required
                      value={serverHost}
                      onChange={(e) => setServerHost(e.target.value)}
                      placeholder="Ex: 192.168.1.10 ou servidor.lan"
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-600 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Porta
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      required
                      value={serverPort}
                      onChange={(e) => setServerPort(e.target.value)}
                      placeholder="3000"
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-600 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Intervalo de Envio (seg)
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={300}
                      required
                      value={intervalSec}
                      onChange={(e) => setIntervalSec(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-6">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Token / Chave de Telemetria (opcional)
                    </label>
                    <div className="relative">
                      <input
                        type={showApiKey ? 'text' : 'password'}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          hasSavedApiKey
                            ? '•••••••• (chave salva — deixe vazio para manter)'
                            : 'Opcional (x-telemetry-key do servidor)'
                        }
                        className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white pl-3 pr-9 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowApiKey((v) => !v)}
                        aria-label={showApiKey ? 'Ocultar chave' : 'Mostrar chave'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      ID do Ativo (opcional)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={assetId}
                      onChange={(e) => setAssetId(e.target.value)}
                      placeholder="Automático (MAC/IP)"
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-600 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="inline-flex items-center gap-2 min-h-[38px] cursor-pointer text-xs font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => setEnabled(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                      />
                      <span>Envio contínuo ativo</span>
                    </label>
                  </div>
                </div>

                {/* Seleção de Placa de Rede / IP Local para Monitoramento */}
                <div>
                  <label
                    htmlFor="agent-nic-select"
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1"
                  >
                    <Network className="w-3.5 h-3.5 text-sky-600 shrink-0" aria-hidden="true" />
                    <span>Placa de Rede / IP para Monitoramento</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      id="agent-nic-select"
                      value={selectedNicId}
                      onChange={(e) => setSelectedNicId(e.target.value)}
                      className="flex-1 min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-800 focus:border-sky-600 focus:outline-none"
                    >
                      <option value="">
                        Automático (detectar placa de rede principal)
                      </option>
                      {selectedNicMissing && (
                        <option value={selectedNicId}>
                          {selectedNicId.replace('|', ' — ')} (salva · atualmente offline)
                        </option>
                      )}
                      {physicalNics.length > 0 && (
                        <optgroup label="Placas de Rede Físicas">
                          {physicalNics.map((nic) => (
                            <option key={nic.id} value={nic.id}>
                              {nic.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {virtualNics.length > 0 && (
                        <optgroup label="Placas Virtuais / VPN">
                          {virtualNics.map((nic) => (
                            <option key={nic.id} value={nic.id}>
                              {nic.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleRefreshInterfaces()}
                      disabled={refreshingNics}
                      title="Atualizar placas de rede detectadas nesta máquina"
                      aria-label="Atualizar placas de rede"
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${refreshingNics ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span className="hidden sm:inline">Detectar</span>
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Define qual IP e MAC desta máquina serão enviados ao Servidor NetPulse para conciliação e monitoramento.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleTestConnection()}
                    disabled={testing || saving}
                    className="min-h-[38px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                    <span>{testing ? 'Testando...' : 'Testar Conexão com o Servidor'}</span>
                  </button>

                  <button
                    type="submit"
                    disabled={saving || testing}
                    className="min-h-[38px] px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-xs font-semibold text-white disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Salvando...' : 'Salvar Configurações'}</span>
                  </button>
                </div>

                {saveMessage && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${
                      saveMessage.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                  >
                    {saveMessage.type === 'ok' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
                    )}
                    <span>{saveMessage.text}</span>
                  </div>
                )}

                {testResult && (
                  <div
                    className={`rounded-lg border px-3 py-2.5 text-xs space-y-0.5 ${
                      testResult.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                  >
                    <div className="font-semibold flex items-center gap-1.5">
                      {testResult.ok ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-red-600" />
                      )}
                      <span>{testResult.message}</span>
                    </div>
                    {testResult.error && <p className="text-[11px] opacity-90">{testResult.error}</p>}
                  </div>
                )}
              </form>

              {/* Status Card */}
              <div className="xl:col-span-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Status do Envio</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                      connStatus?.state === 'connected'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : connStatus?.state === 'paused'
                          ? 'bg-slate-200 text-slate-600 border-slate-300'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                    }`}
                  >
                    {connStatus?.state === 'connected'
                      ? 'Conectado'
                      : connStatus?.state === 'paused'
                        ? 'Pausado'
                        : 'Desconectado'}
                  </span>
                </div>

                <div className="space-y-1.5 text-[11px] font-mono text-slate-600">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-sans">Destino:</span>
                    <span className="text-slate-900 truncate">{connStatus?.server_url ?? '-'}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-sans">Placa de Rede:</span>
                    <span className="text-slate-900 font-sans font-medium truncate">
                      {connStatus?.local_interface ?? 'Automática'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-sans">IP / MAC Local:</span>
                    <span className="text-slate-900">
                      {connStatus?.local_ip ?? '-'} {connStatus?.local_mac ? `· ${connStatus.local_mac}` : ''}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-sans">Ativo Vinculado:</span>
                    <span className="text-slate-900 font-sans font-semibold">
                      {connStatus?.matched_asset_name ?? 'Aguardando conciliação'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-sans">Último Envio OK:</span>
                    <span className="text-slate-900">
                      {connStatus?.last_success_at
                        ? new Date(connStatus.last_success_at).toLocaleTimeString('pt-BR')
                        : 'Nenhum'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-sans">Pacotes Enviados:</span>
                    <span className="text-slate-900">{connStatus?.total_sent ?? 0}</span>
                  </div>
                </div>

                {connStatus?.last_error && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                    {connStatus.last_error}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content — 100% Width Optimized for Full HD (1920x1080) */}
      <main className="flex-1 w-full max-w-[1920px] mx-auto px-4 sm:px-6 py-5">
        <MachineHardwareView theme={theme} assets={[]} />
      </main>

      <footer className="mt-auto border-t border-slate-200/70 dark:border-slate-800/80 px-4 sm:px-6 py-2.5">
        <div className="max-w-[1920px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-1 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
          <span>© {CURRENT_YEAR} Desenvolvido por Sandro B. Siqueira</span>
          <span className="font-mono tabular-nums opacity-80">
            System Monitor (NetPulse Local Agent) · v{APP_VERSION}
          </span>
        </div>
      </footer>
    </div>
  );
}
