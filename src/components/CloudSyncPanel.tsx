import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  KeyRound,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unplug,
  WifiOff,
} from 'lucide-react';
import type { AgentSyncStatus, LocalAgentStatusResponse } from '../types/models';
import { api } from '../services/api';

const SYNC_STATUS_META: Record<
  AgentSyncStatus,
  { label: string; desc: string; classes: string; icon: 'ok' | 'sync' | 'offline' | 'auth' | 'pending' | 'off' }
> = {
  sincronizado: {
    label: 'Sincronizado',
    desc: 'Agente conectado via HTTPS de saída e fila totalmente confirmada.',
    classes: 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300',
    icon: 'ok',
  },
  sincronizando: {
    label: 'Sincronizando',
    desc: 'Enviando lote de telemetria e eventos para o NetPulse Cloud...',
    classes: 'bg-sky-50 border-sky-200 text-sky-800 dark:bg-sky-950/40 dark:border-sky-800 dark:text-sky-300',
    icon: 'sync',
  },
  dados_pendentes: {
    label: 'Dados pendentes',
    desc: 'Há eventos armazenados com segurança na fila SQLite local aguardando o próximo envio.',
    classes: 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300',
    icon: 'pending',
  },
  sem_conexao: {
    label: 'Sem conexão com o servidor',
    desc: 'Monitoramento local segue operando normalmente; eventos pendentes serão reenviados ao retornar a internet.',
    classes: 'bg-amber-50 border-amber-300 text-amber-900 dark:bg-amber-950/40 dark:border-amber-700 dark:text-amber-300',
    icon: 'offline',
  },
  falha_autenticacao: {
    label: 'Falha de autenticação',
    desc: 'Credencial inválida ou instalação revogada no servidor Cloud. Reative com um novo código ou desconecte.',
    classes: 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300',
    icon: 'auth',
  },
  desativado: {
    label: 'Agente desativado',
    desc: 'Modo A (NetPulse Local puro): funcionando 100% na rede local sem envio externo.',
    classes: 'bg-slate-100 border-slate-200 text-slate-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300',
    icon: 'off',
  },
};

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR');
}

export function CloudSyncPanel() {
  const [status, setStatus] = useState<LocalAgentStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'activate' | 'sync' | 'toggle' | 'disconnect' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Formulário de ativação (Cloud HTTPS ou Servidor Local LAN)
  const [serverMode, setServerMode] = useState<'cloud' | 'local_lan'>('cloud');
  const [cloudUrl, setCloudUrl] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [installationName, setInstallationName] = useState('');
  const [syncInterval, setSyncInterval] = useState(20);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await api.getLocalAgentStatus();
      setStatus(res);
      setCloudUrl((prev) => prev || res.cloud_url || '');
      setInstallationName((prev) => prev || res.installation_name || '');
      setSyncInterval(res.sync_interval_sec || 20);
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const timer = setInterval(() => {
      void loadStatus();
    }, 5000);
    return () => clearInterval(timer);
  }, [loadStatus]);

  async function handleActivate(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setBusy('activate');
    try {
      const res = await api.activateLocalAgent({
        cloud_url: cloudUrl.trim(),
        activation_code: activationCode.trim(),
        installation_name: installationName.trim() || undefined,
        allow_lan_http: serverMode === 'local_lan',
      });
      setStatus(res.status);
      setActivationCode('');
      setFeedback({ type: 'success', text: res.message });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Falha ao ativar o agente no NetPulse Cloud.',
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleSyncNow() {
    setFeedback(null);
    setBusy('sync');
    try {
      const res = await api.syncLocalAgentNow();
      setStatus(res.status);
      setFeedback({
        type: res.status.sync_status === 'sincronizado' ? 'success' : 'error',
        text:
          res.status.sync_status === 'sincronizado'
            ? 'Sincronização executada com sucesso.'
            : res.status.last_error || `Estado atual: ${SYNC_STATUS_META[res.status.sync_status].label}`,
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao executar sincronização.',
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleToggleEnabled() {
    if (!status) return;
    setFeedback(null);
    setBusy('toggle');
    try {
      const res = await api.updateLocalAgentSettings({
        enabled: !status.enabled,
        sync_interval_sec: syncInterval,
      });
      setStatus(res.status);
      setFeedback({
        type: 'success',
        text: res.status.enabled
          ? 'Sincronização remota ativada.'
          : 'Sincronização remota pausada. O monitoramento local continua ativo.',
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao atualizar configuração do agente.',
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleDisconnect() {
    setFeedback(null);
    setBusy('disconnect');
    try {
      const res = await api.disconnectLocalAgent();
      setStatus(res.status);
      setConfirmDisconnect(false);
      setFeedback({ type: 'success', text: res.message });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao desconectar agente.',
      });
    } finally {
      setBusy(null);
    }
  }

  if (loading || !status) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        <span>Carregando status do NetPulse Agent...</span>
      </div>
    );
  }

  const meta = SYNC_STATUS_META[status.sync_status];

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm flex items-start gap-2.5 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Status Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Cloud className="w-5 h-5 text-sky-600" aria-hidden="true" />
              <span>NetPulse Agent — Sincronização Remota (Modo B / CGNAT)</span>
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Conexão 100% iniciada por HTTPS de saída (porta 443). Não requer IP fixo, abertura de portas nem VPN.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold self-start sm:self-center ${meta.classes}`}
          >
            {meta.icon === 'ok' && <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
            {meta.icon === 'sync' && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {meta.icon === 'offline' && <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />}
            {meta.icon === 'auth' && <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />}
            {meta.icon === 'pending' && <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
            {meta.icon === 'off' && <CloudOff className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{meta.label}</span>
          </span>
        </div>

        <p className="text-xs text-slate-600">{meta.desc}</p>

        {status.last_error && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <strong>Último diagnóstico:</strong> {status.last_error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-medium text-slate-500">Cliente / Instalação</p>
            <p className="mt-1 text-sm font-semibold text-slate-900 truncate">
              {status.configured ? status.client_name || 'Conectado' : 'Modo Local Puro'}
            </p>
            <p className="text-xs text-slate-500 truncate">{status.installation_name}</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-medium text-slate-500">Identificador do Agente</p>
            <p className="mt-1 text-xs font-mono font-semibold text-slate-900 truncate">
              {status.agent_id || 'Não ativado'}
            </p>
            <p className="text-[11px] text-slate-500 font-mono">v{status.agent_version}</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-medium text-slate-500">Fila Offline Persistente</p>
            <p className="mt-1 text-sm font-semibold text-slate-900 tabular-nums">
              {status.queue_pending_count} pendente(s)
            </p>
            <p className="text-[11px] text-slate-500 tabular-nums">
              {status.queue_dead_letter_count} descartado(s)
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-medium text-slate-500">Última Sincronização</p>
            <p className="mt-1 text-xs font-semibold text-slate-900">
              {formatDateBr(status.last_sync_at)}
            </p>
            <p className="text-[11px] text-slate-500">
              Túnel VPN futuro: <span className="font-mono">{status.tunnel_provider}</span>
            </p>
          </div>
        </div>

        {status.configured && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={handleSyncNow}
              disabled={busy !== null || !status.enabled}
              className="min-h-[38px] px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {busy === 'sync' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>Sincronizar Agora</span>
            </button>

            <button
              type="button"
              onClick={handleToggleEnabled}
              disabled={busy !== null}
              className="min-h-[38px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {status.enabled ? (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Pausar Sincronização</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Retomar Sincronização</span>
                </>
              )}
            </button>

            {!confirmDisconnect ? (
              <button
                type="button"
                onClick={() => setConfirmDisconnect(true)}
                disabled={busy !== null}
                className="min-h-[38px] px-3.5 py-2 rounded-lg border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 inline-flex items-center gap-1.5 cursor-pointer ml-auto"
              >
                <Unplug className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Desconectar do Cloud</span>
              </button>
            ) : (
              <div className="flex items-center gap-2 ml-auto">
                <span className="text-xs text-red-700 font-medium">Confirmar desconexão?</span>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  disabled={busy !== null}
                  className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                >
                  Sim, desconectar
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Formulário de Ativação por Código */}
      <form
        onSubmit={handleActivate}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-sky-600" aria-hidden="true" />
              <span>
                {status.configured
                  ? 'Alterar ou Reativar Conexão com o Servidor NetPulse'
                  : 'Conectar ao Servidor NetPulse (Cloud ou Rede Local)'}
              </span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Escolha se deseja enviar o monitoramento para o <strong>NetPulse Cloud (HTTPS/CGNAT)</strong> ou para um <strong>Servidor NetPulse Local na LAN</strong>, usando o código de ativação gerado no servidor.
            </p>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full shrink-0">
            <Lock className="w-3 h-3" aria-hidden="true" />
            <span>{serverMode === 'cloud' ? 'HTTPS + AES-256' : 'LAN + AES-256'}</span>
          </span>
        </div>

        {/* Seletor: Servidor Cloud (HTTPS) vs Servidor Local (LAN) */}
        <div className="flex flex-wrap items-center gap-2 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setServerMode('cloud')}
            className={`min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              serverMode === 'cloud'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Servidor NetPulse Cloud (HTTPS / CGNAT)
          </button>
          <button
            type="button"
            onClick={() => setServerMode('local_lan')}
            className={`min-h-[34px] px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              serverMode === 'local_lan'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Servidor NetPulse Local (Rede Interna / LAN)
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {serverMode === 'cloud'
                ? 'URL HTTPS do Servidor NetPulse Cloud'
                : 'Endereço do Servidor NetPulse Local na LAN'}
            </label>
            <input
              type="url"
              required
              value={cloudUrl}
              onChange={(e) => setCloudUrl(e.target.value)}
              placeholder={
                serverMode === 'cloud'
                  ? 'https://cloud.suaempresa.com.br'
                  : 'http://192.168.1.10:3000'
              }
              className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Código de Ativação
            </label>
            <input
              type="text"
              required
              value={activationCode}
              onChange={(e) => setActivationCode(e.target.value.toUpperCase())}
              placeholder="NP-XXXX-XXXX-XXXX"
              className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nome desta Instalação (Unidade / Filial)
            </label>
            <input
              type="text"
              value={installationName}
              onChange={(e) => setInstallationName(e.target.value)}
              placeholder="Ex.: Matriz SP — Datacenter"
              className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy !== null}
              className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {busy === 'activate' ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              )}
              <span>Ativar e Conectar</span>
            </button>
          </div>
        </div>
      </form>

      {/* Histórico recente de sincronizações */}
      {status.recent_history.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Histórico Recente de Sincronização</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">Data/Hora</th>
                  <th className="py-2 px-3 font-medium">Estado</th>
                  <th className="py-2 px-3 font-medium">Enviados / Ack</th>
                  <th className="py-2 px-3 font-medium">Duração</th>
                  <th className="py-2 pl-3 font-medium">Detalhe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {status.recent_history.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2 pr-3 font-mono text-slate-700 whitespace-nowrap">
                      {formatDateBr(item.finished_at)}
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          item.status === 'ok'
                            ? 'bg-emerald-50 text-emerald-700'
                            : item.status === 'falha_autenticacao'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-700">
                      {item.events_sent} / {item.events_acked}
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                      {item.duration_ms} ms
                    </td>
                    <td className="py-2 pl-3 text-slate-500 truncate max-w-[320px]">
                      {item.error_message || 'Sincronizado'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
