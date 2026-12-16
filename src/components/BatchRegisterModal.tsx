import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Radio,
  X,
} from 'lucide-react';
import type {
  AlertMode,
  AssetGroup,
  BatchRegisterAssetsPayload,
  BatchRegisterAssetsResponse,
  DiscoveredDevice,
  MonitoringMode,
  SnmpVersion,
} from '../types/models';
import { api } from '../services/api';
import { buildDefaultBatchAssetName, getDiscoveryDeviceKey } from '../utils/batchRegistration';
import { isValidEmail } from '../utils/validation';
import { GroupSelect } from './GroupIcon';

interface BatchRegisterModalProps {
  open: boolean;
  devices: DiscoveredDevice[];
  groups: AssetGroup[];
  onRemoveDevice: (deviceKey: string) => void;
  onClose: () => void;
  onSuccess: (response: BatchRegisterAssetsResponse) => Promise<void> | void;
}

export function BatchRegisterModal({
  open,
  devices,
  groups,
  onRemoveDevice,
  onClose,
  onSuccess,
}: BatchRegisterModalProps) {
  const [listExpanded, setListExpanded] = useState(true);
  const [customNames, setCustomNames] = useState<Record<string, string>>({});
  const [grupoId, setGrupoId] = useState<string>('');
  const [localizacao, setLocalizacao] = useState<string>('');
  const [monitoringMode, setMonitoringMode] = useState<MonitoringMode>('SOMENTE_PING');
  const [snmpVersion, setSnmpVersion] = useState<SnmpVersion>('2c');
  const [snmpCommunity, setSnmpCommunity] = useState<string>('public');
  const [snmpPort, setSnmpPort] = useState<number>(161);
  const [alertMode, setAlertMode] = useState<AlertMode>('tela');
  const [alertEmail, setAlertEmail] = useState<string>('');
  const [monitoramentoAtivo, setMonitoramentoAtivo] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setListExpanded(devices.length <= 8);
    // Inicializa nomes automáticos preservando eventuais edições manuais de itens mantidos
    setCustomNames((prev) => {
      const next: Record<string, string> = {};
      for (const dev of devices) {
        const key = getDiscoveryDeviceKey(dev);
        next[key] =
          prev[key] ??
          buildDefaultBatchAssetName({
            hostname: dev.hostname,
            fabricante: dev.fabricante,
            ip_address: dev.ip_address,
          });
      }
      return next;
    });
  }, [open, devices]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const isSnmp = monitoringMode === 'SNMP_PING';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (devices.length === 0) {
      setError('Nenhum dispositivo selecionado para cadastro.');
      return;
    }

    if (isSnmp) {
      if (!snmpCommunity.trim()) {
        setError('Informe a Community String SNMP (ex.: public).');
        return;
      }
      if (!Number.isInteger(snmpPort) || snmpPort < 1 || snmpPort > 65535) {
        setError('Informe uma porta SNMP válida (entre 1 e 65535).');
        return;
      }
    }

    if (alertMode === 'ambos' && alertEmail.trim() && !isValidEmail(alertEmail.trim())) {
      setError('Informe um endereço de e-mail válido para alertas ou deixe em branco.');
      return;
    }

    const payload: BatchRegisterAssetsPayload = {
      dispositivos: devices.map((dev) => {
        const key = getDiscoveryDeviceKey(dev);
        const nome =
          (customNames[key] ?? '').trim() ||
          buildDefaultBatchAssetName({
            hostname: dev.hostname,
            fabricante: dev.fabricante,
            ip_address: dev.ip_address,
          });
        return {
          ip: dev.ip_address,
          mac: dev.mac_address,
          fabricante: dev.fabricante,
          nome,
          modelo: dev.modelo ?? null,
          firmware: dev.firmware ?? null,
          hostname: dev.hostname ?? null,
        };
      }),
      grupo_id: grupoId ? Number(grupoId) : null,
      localizacao: localizacao.trim(),
      tipo_monitoramento: monitoringMode,
      snmp_config: isSnmp
        ? {
            version: snmpVersion,
            community: snmpCommunity.trim() || 'public',
            port: snmpPort,
          }
        : null,
      tipo_alerta: alertMode,
      alert_email: alertMode === 'ambos' ? alertEmail.trim() : '',
      monitoramento_ativo: monitoramentoAtivo,
    };

    setSubmitting(true);
    try {
      const response = await api.registerAssetsBatch(payload);
      await onSuccess(response);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Erro ao executar o cadastro em lote dos ativos.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-register-title"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => {
          if (!submitting) onClose();
        }}
        aria-hidden="true"
      />

      <div className="relative z-10 w-full max-w-2xl max-h-[92vh] bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Cabeçalho */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-700">
              <CheckSquare className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Cadastro em Lote</span>
            </div>
            <h2
              id="batch-register-title"
              className="mt-0.5 font-display text-lg font-semibold text-slate-900"
            >
              Cadastrar {devices.length}{' '}
              {devices.length === 1 ? 'dispositivo selecionado' : 'dispositivos selecionados'}
            </h2>
            <p className="text-xs text-slate-500">
              As configurações abaixo serão aplicadas em conjunto a todos os ativos marcados.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar modal de cadastro em lote"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer shrink-0 disabled:opacity-50"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Corpo rolável */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Resumo recolhível dos dispositivos selecionados */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
            <button
              type="button"
              onClick={() => setListExpanded((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-800 hover:bg-slate-100/70 transition-colors cursor-pointer"
            >
              <span>
                Resumo dos Selecionados ({devices.length}) — Nomes automáticos editáveis
              </span>
              {listExpanded ? (
                <ChevronUp className="w-4 h-4 text-slate-500" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500" aria-hidden="true" />
              )}
            </button>

            {listExpanded && (
              <div className="border-t border-slate-200 max-h-52 overflow-y-auto divide-y divide-slate-200/80 bg-white">
                {devices.map((dev) => {
                  const key = getDiscoveryDeviceKey(dev);
                  const currentName =
                    customNames[key] ??
                    buildDefaultBatchAssetName({
                      hostname: dev.hostname,
                      fabricante: dev.fabricante,
                      ip_address: dev.ip_address,
                    });
                  return (
                    <div
                      key={key}
                      className="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center gap-2 text-xs"
                    >
                      <input
                        type="text"
                        value={currentName}
                        onChange={(e) =>
                          setCustomNames((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        aria-label={`Nome para ${dev.ip_address}`}
                        className="w-full sm:w-44 min-h-[30px] px-2 py-1 rounded-md border border-slate-300 text-xs font-semibold text-slate-900 focus:border-sky-600 focus:outline-none"
                      />
                      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500">
                        <span className="font-mono font-semibold text-slate-700">
                          {dev.ip_address}
                        </span>
                        <span className="font-mono">{dev.mac_address}</span>
                        <span className="truncate max-w-[180px]">{dev.fabricante}</span>
                      </div>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => onRemoveDevice(key)}
                        aria-label={`Remover ${dev.ip_address} do lote`}
                        title="Remover deste lote"
                        className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0 self-end sm:self-center"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Grupo de Ativos & Localização */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="batch-group"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Grupo de Ativos
              </label>
              <GroupSelect
                id="batch-group"
                ariaLabel="Grupo de ativos do lote"
                groups={groups}
                value={grupoId}
                onChange={setGrupoId}
                noneValue=""
                noneLabel="Sem grupo"
                size="sm"
              />
            </div>

            <div>
              <label
                htmlFor="batch-location"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Localização / Setor <span className="font-normal text-slate-400">(opcional)</span>
              </label>
              <input
                id="batch-location"
                type="text"
                value={localizacao}
                onChange={(e) => setLocalizacao(e.target.value)}
                placeholder="Ex.: Rack Principal, Sala TI"
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
              />
            </div>
          </div>

          {/* Tipo de Monitoramento (exatamente as 3 opções padrão) */}
          <div>
            <label
              htmlFor="batch-monitoring-mode"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Tipo de Monitoramento
            </label>
            <select
              id="batch-monitoring-mode"
              value={monitoringMode}
              onChange={(e) => setMonitoringMode(e.target.value as MonitoringMode)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            >
              <option value="SOMENTE_PING">Somente Ping</option>
              <option value="SNMP_PING">Telemetria SNMP + Ping</option>
              <option value="CLIENTE_PING">Telemetria Cliente + Ping</option>
            </select>

            {monitoringMode === 'CLIENTE_PING' && (
              <p className="mt-1.5 text-[11px] text-slate-500 flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5 text-sky-600 shrink-0" aria-hidden="true" />
                <span>
                  Requer o agente cliente (System Monitor / NetPulseLocalAgent) instalado nos hosts para envio de CPU, RAM, temperatura e disco.
                </span>
              </p>
            )}
          </div>

          {/* Campos SNMP condicionais quando Telemetria SNMP + Ping */}
          {isSnmp && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3.5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-sky-900">
                <Radio className="w-4 h-4 text-sky-600 shrink-0" aria-hidden="true" />
                <span>Configuração SNMP Aplicada ao Lote</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="batch-snmp-version"
                    className="block text-[11px] font-medium text-slate-700 mb-1"
                  >
                    Versão SNMP
                  </label>
                  <select
                    id="batch-snmp-version"
                    value={snmpVersion}
                    onChange={(e) => setSnmpVersion(e.target.value as SnmpVersion)}
                    className="w-full min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="2c">SNMP v2c (Padrão)</option>
                    <option value="1">SNMP v1</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="batch-snmp-community"
                    className="block text-[11px] font-medium text-slate-700 mb-1"
                  >
                    Community String
                  </label>
                  <input
                    id="batch-snmp-community"
                    type="text"
                    value={snmpCommunity}
                    onChange={(e) => setSnmpCommunity(e.target.value)}
                    placeholder="public"
                    className="w-full min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="batch-snmp-port"
                    className="block text-[11px] font-medium text-slate-700 mb-1"
                  >
                    Porta UDP
                  </label>
                  <input
                    id="batch-snmp-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={snmpPort}
                    onChange={(e) => setSnmpPort(Number(e.target.value) || 161)}
                    className="w-full min-h-[36px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Tipo de Alerta & Ativar Monitoramento Automático */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-start">
            <div>
              <label
                htmlFor="batch-alert-mode"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Tipo de Alerta
              </label>
              <select
                id="batch-alert-mode"
                value={alertMode}
                onChange={(e) => setAlertMode(e.target.value as AlertMode)}
                className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
              >
                <option value="tela">Somente na Tela</option>
                <option value="ambos">Tela + E-mail</option>
              </select>
            </div>

            {alertMode === 'ambos' ? (
              <div>
                <label
                  htmlFor="batch-alert-email"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  E-mail para Alertas
                </label>
                <input
                  id="batch-alert-email"
                  type="email"
                  value={alertEmail}
                  onChange={(e) => setAlertEmail(e.target.value)}
                  placeholder="noc@empresa.local"
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                />
              </div>
            ) : (
              <div className="sm:pt-6">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={monitoramentoAtivo}
                    onChange={(e) => setMonitoramentoAtivo(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Ativar monitoramento automático</span>
                </label>
              </div>
            )}
          </div>

          {alertMode === 'ambos' && (
            <div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={monitoramentoAtivo}
                  onChange={(e) => setMonitoramentoAtivo(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>Ativar monitoramento automático</span>
              </label>
            </div>
          )}

          {/* Rodapé do Modal */}
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="min-h-[38px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting || devices.length === 0}
              className="min-h-[38px] px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Cadastrando...</span>
                </>
              ) : (
                <>
                  <CheckSquare className="w-4 h-4" aria-hidden="true" />
                  <span>Confirmar Cadastro ({devices.length})</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
