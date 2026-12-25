import React, { useEffect, useMemo, useState } from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Code2,
  Database,
  Download,
  FileText,
  Mail,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import type {
  AssetType,
  EmailOutboxItem,
  IncidentLog,
  SmtpSettingsPublic,
  SmtpSettingsUpdatePayload,
  UserRole,
} from '../types/models';
import { api } from '../services/api';
import { AuditLogsPanel } from './AuditLogsPanel';
import { FailureLogsPanel } from './FailureLogsPanel';
import {
  alertModeLabel,
  assetTypeLabel,
  canViewEmailOutbox,
  escapeCsvCell,
  formatDuration,
} from '../utils/validation';

interface LogsViewProps {
  userRole: UserRole;
}

const EVENT_LABELS: Record<IncidentLog['event_type'], string> = {
  ping_loss: 'Perda de Ping',
  recovery: 'Recuperação',
  threshold_alert: 'Alerta Telemetria',
  manual_test: 'Teste Manual',
};

interface SmtpPreset {
  id: string;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  hint: string;
}

const SMTP_PRESETS: SmtpPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    hint: 'No Gmail/Google Workspace, ative a Verificação em 2 Etapas e gere uma Senha de App de 16 dígitos em myaccount.google.com/apppasswords.',
  },
  {
    id: 'outlook',
    label: 'Outlook / 365',
    host: 'smtp.office365.com',
    port: 587,
    secure: false,
    hint: 'Use seu e-mail completo no campo Usuário e verifique se SMTP AUTH está habilitado na conta Microsoft 365.',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    host: 'smtp.zoho.com',
    port: 465,
    secure: true,
    hint: 'No Zoho Mail, use porta 465 com SSL/TLS ativo e o mesmo e-mail no campo Remetente.',
  },
  {
    id: 'yahoo',
    label: 'Yahoo',
    host: 'smtp.mail.yahoo.com',
    port: 465,
    secure: true,
    hint: 'No Yahoo, gere uma senha de aplicativo nas configurações de segurança da conta.',
  },
];

export function LogsView({ userRole }: LogsViewProps) {
  const [tab, setTab] = useState<'failures' | 'incidents' | 'emails' | 'audit'>('failures');
  const [logs, setLogs] = useState<IncidentLog[]>([]);
  const [emails, setEmails] = useState<EmailOutboxItem[]>([]);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [smtpSettings, setSmtpSettings] = useState<SmtpSettingsPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [assetTypeFilter, setAssetTypeFilter] = useState<'todos' | AssetType>('todos');
  const [eventFilter, setEventFilter] = useState<string>('todos');
  const [search, setSearch] = useState('');
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // SMTP form state
  const [smtpFormOpen, setSmtpFormOpen] = useState(false);
  const [smtpEnabled, setSmtpEnabled] = useState(true);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [smtpFrom, setSmtpFrom] = useState('netpulse@local.lan');
  const [smtpRejectUnauthorized, setSmtpRejectUnauthorized] = useState(true);
  const [activePresetHint, setActivePresetHint] = useState<string | null>(null);
  const [smtpBusy, setSmtpBusy] = useState<'save' | 'verify' | 'test' | null>(null);
  const [smtpFeedback, setSmtpFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [testRecipient, setTestRecipient] = useState('');
  const [resendingId, setResendingId] = useState<number | null>(null);

  const allowEmails = canViewEmailOutbox(userRole);
  const isAdmin = userRole === 'admin';

  function hydrateSmtpForm(settings: SmtpSettingsPublic) {
    setSmtpSettings(settings);
    setSmtpEnabled(settings.enabled || settings.source === 'none');
    setSmtpHost(settings.host);
    setSmtpPort(String(settings.port || 587));
    setSmtpSecure(settings.secure);
    setSmtpUser(settings.user);
    setSmtpPass('');
    setSmtpFrom(settings.from_email || settings.user || 'netpulse@local.lan');
    setSmtpRejectUnauthorized(settings.reject_unauthorized);
  }

  async function loadData() {
    setLoading(true);
    try {
      const logRes = await api.listLogs({
        assetType: assetTypeFilter,
        eventType: eventFilter,
      });
      setLogs(logRes.logs);

      if (allowEmails) {
        const emailRes = await api.listEmails();
        setEmails(emailRes.emails);
        setSmtpConfigured(emailRes.smtpConfigured);
        if (emailRes.smtpSettings) {
          hydrateSmtpForm(emailRes.smtpSettings);
          if (!emailRes.smtpSettings.configured && isAdmin) {
            setSmtpFormOpen(true);
          }
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [assetTypeFilter, eventFilter, allowEmails]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (l) =>
        l.asset_name.toLowerCase().includes(q) ||
        l.ip_address.toLowerCase().includes(q) ||
        l.details.toLowerCase().includes(q),
    );
  }, [logs, search]);

  const hasOpenIncidentLog = useMemo(
    () =>
      filteredLogs.some(
        (l) =>
          l.recovered_at === null &&
          (l.event_type === 'ping_loss' || l.event_type === 'threshold_alert'),
      ),
    [filteredLogs],
  );

  useEffect(() => {
    if (!hasOpenIncidentLog) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasOpenIncidentLog]);

  function getIncidentElapsedSeconds(log: IncidentLog, refNowMs: number): number | null {
    if (log.duration_sec !== null && Number.isFinite(log.duration_sec)) {
      return log.duration_sec;
    }
    if (log.recovered_at) {
      const start = Date.parse(log.lost_at);
      const end = Date.parse(log.recovered_at);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        return Math.max(1, Math.round((end - start) / 1000));
      }
      return null;
    }
    if (log.event_type === 'ping_loss' || log.event_type === 'threshold_alert') {
      const start = Date.parse(log.lost_at);
      if (Number.isFinite(start)) {
        return Math.max(0, Math.round((refNowMs - start) / 1000));
      }
    }
    return null;
  }

  function buildCurrentSmtpPayload(): SmtpSettingsUpdatePayload {
    return {
      enabled: smtpEnabled,
      host: smtpHost.trim(),
      port: Number(smtpPort) || 587,
      secure: smtpSecure,
      user: smtpUser.trim(),
      pass: smtpPass.length > 0 ? smtpPass : undefined,
      from_email: smtpFrom.trim() || smtpUser.trim() || 'netpulse@local.lan',
      reject_unauthorized: smtpRejectUnauthorized,
    };
  }

  function applyPreset(preset: SmtpPreset) {
    setSmtpEnabled(true);
    setSmtpHost(preset.host);
    setSmtpPort(String(preset.port));
    setSmtpSecure(preset.secure);
    setActivePresetHint(preset.hint);
    setSmtpFeedback(null);
  }

  async function handleSaveSmtp(e: React.FormEvent) {
    e.preventDefault();
    setSmtpBusy('save');
    setSmtpFeedback(null);
    try {
      const res = await api.updateSmtpSettings(buildCurrentSmtpPayload());
      hydrateSmtpForm(res.settings);
      setSmtpConfigured(res.settings.configured);
      setSmtpFeedback({ type: 'success', text: res.message });
    } catch (err: unknown) {
      setSmtpFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração SMTP.',
      });
    } finally {
      setSmtpBusy(null);
    }
  }

  async function handleVerifySmtp() {
    setSmtpBusy('verify');
    setSmtpFeedback(null);
    try {
      const res = await api.verifySmtpSettings(buildCurrentSmtpPayload());
      setSmtpFeedback({ type: 'success', text: res.message });
    } catch (err: unknown) {
      setSmtpFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Falha ao conectar ao servidor SMTP.',
      });
    } finally {
      setSmtpBusy(null);
    }
  }

  async function handleSendTestEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!testRecipient.trim()) {
      setSmtpFeedback({
        type: 'error',
        text: 'Informe o e-mail de destino para receber a mensagem de teste.',
      });
      return;
    }
    setSmtpBusy('test');
    setSmtpFeedback(null);
    try {
      const res = await api.sendTestEmail(
        testRecipient.trim(),
        isAdmin ? buildCurrentSmtpPayload() : undefined,
      );
      setSmtpFeedback({ type: 'success', text: res.message });
      await loadData();
    } catch (err: unknown) {
      setSmtpFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Não foi possível enviar o e-mail de teste.',
      });
      await loadData();
    } finally {
      setSmtpBusy(null);
    }
  }

  async function handleResendEmail(emailId: number) {
    setResendingId(emailId);
    setSmtpFeedback(null);
    try {
      const res = await api.resendEmail(emailId);
      setSmtpFeedback({ type: 'success', text: res.message });
      await loadData();
    } catch (err: unknown) {
      setSmtpFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Falha ao reenviar o e-mail via SMTP.',
      });
      await loadData();
    } finally {
      setResendingId(null);
    }
  }

  function handleExportCsv() {
    const exportNow = Date.now();
    const headers = [
      'ID',
      'Ativo',
      'Tipo',
      'IP',
      'Evento',
      'Início da Falha',
      'Retorno da Atividade',
      'Duração (Downtime)',
      'Duracao_Segundos',
      'Canal_Alerta',
      'Email_Enviado',
      'Motivo / Detalhe',
    ];
    const rows = filteredLogs.map((l) => {
      const isOpen =
        l.recovered_at === null &&
        (l.event_type === 'ping_loss' || l.event_type === 'threshold_alert');
      const sec = getIncidentElapsedSeconds(l, exportNow);
      return [
        l.id,
        l.asset_name,
        assetTypeLabel(l.asset_type),
        l.ip_address,
        EVENT_LABELS[l.event_type],
        new Date(l.lost_at).toLocaleString('pt-BR'),
        l.recovered_at
          ? new Date(l.recovered_at).toLocaleString('pt-BR')
          : isOpen
            ? 'Em andamento'
            : '—',
        isOpen && sec !== null ? `${formatDuration(sec)} (em andamento)` : formatDuration(sec),
        sec ?? '',
        alertModeLabel(l.alert_channel),
        l.email_sent ? 'Sim' : 'Não',
        l.details,
      ];
    });
    const csv = [headers, ...rows]
      .map((cols) => cols.map((c) => escapeCsvCell(c)).join(';'))
      .join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `netpulse_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setExportMessage('Arquivo CSV de inatividade (com retorno e duração) exportado com sucesso.');
  }

  function handleExportPdf() {
    const exportNow = Date.now();
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFontSize(13);
    doc.text('NetPulse Local — Relatório de Inatividade, Retorno e Downtime', 40, 38);
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Gerado em: ${new Date().toLocaleString('pt-BR')} · Registros: ${filteredLogs.length}`,
      40,
      54,
    );

    autoTable(doc, {
      startY: 66,
      head: [[
        'Ativo / IP',
        'Evento',
        'Início da Falha',
        'Retorno da Atividade',
        'Duração (Downtime)',
        'Motivo / Detalhe',
      ]],
      body: filteredLogs.map((l) => {
        const isOpen =
          l.recovered_at === null &&
          (l.event_type === 'ping_loss' || l.event_type === 'threshold_alert');
        const sec = getIncidentElapsedSeconds(l, exportNow);
        return [
          `${l.asset_name}\n${l.ip_address}`,
          EVENT_LABELS[l.event_type],
          new Date(l.lost_at).toLocaleString('pt-BR'),
          l.recovered_at
            ? new Date(l.recovered_at).toLocaleString('pt-BR')
            : isOpen
              ? 'Em andamento'
              : '—',
          isOpen && sec !== null ? `${formatDuration(sec)} (ativo)` : formatDuration(sec),
          l.details,
        ];
      }),
      styles: { fontSize: 8, cellPadding: 5, valign: 'top' },
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });

    doc.save(`netpulse_logs_${new Date().toISOString().slice(0, 10)}.pdf`);
    setExportMessage('Relatório PDF de inatividade (com retorno e duração) gerado com sucesso.');
  }

  async function handleDownloadPythonAgent() {
    try {
      const code = await api.downloadPythonAgent();
      const blob = new Blob([code], { type: 'text/x-python;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'netpulse_local.py';
      a.click();
      URL.revokeObjectURL(url);
      setExportMessage('Script Python local (netpulse_local.py) gerado com seus ativos cadastrados.');
    } catch {
      setExportMessage('Não foi possível baixar o script Python local.');
    }
  }

  return (
    <div className="space-y-5">
      {/* Top Tabs & Export Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setTab('failures')}
            className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${tab === 'failures'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Histórico de Falhas e Interrupções</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('incidents')}
            className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${tab === 'incidents'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <Database className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Inatividade e Perda de Ping</span>
          </button>

          {allowEmails && (
            <button
              type="button"
              onClick={() => setTab('emails')}
              className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${tab === 'emails'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Alertas e E-mails ({emails.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`min-h-[36px] px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${tab === 'audit'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Auditoria</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadData()}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Atualizar</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Exportar PDF</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadPythonAgent}
            className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-700 dark:border dark:border-slate-600 text-white text-xs font-medium hover:bg-slate-800 dark:hover:bg-slate-600 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Baixar Script Python Local</span>
          </button>
        </div>
      </div>

      {exportMessage && (
        <p role="status" className="text-xs font-medium text-emerald-700 px-1">
          {exportMessage}
        </p>
      )}

      {tab === 'failures' && <FailureLogsPanel />}

      {tab === 'incidents' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Embedded Incident Filters Header */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/40 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-2.5">
              <div>
                <label htmlFor="log-asset-type" className="sr-only">
                  Filtrar por tipo de ativo
                </label>
                <select
                  id="log-asset-type"
                  value={assetTypeFilter}
                  onChange={(e) => setAssetTypeFilter(e.target.value as 'todos' | AssetType)}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="todos">Todos os tipos de ativo</option>
                  <option value="periferico">Somente Periféricos (Perda de Ping)</option>
                  <option value="servidor">Somente Servidores</option>
                  <option value="switch">Somente Switches</option>
                </select>
              </div>

              <div>
                <label htmlFor="log-event-type" className="sr-only">
                  Filtrar por tipo de evento
                </label>
                <select
                  id="log-event-type"
                  value={eventFilter}
                  onChange={(e) => setEventFilter(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="todos">Todos os eventos</option>
                  <option value="ping_loss">Perda de Ping</option>
                  <option value="recovery">Recuperação</option>
                  <option value="threshold_alert">Alerta de Telemetria</option>
                  <option value="manual_test">Teste Manual</option>
                </select>
              </div>
            </div>

            <div className="relative md:w-72">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="log-search" className="sr-only">
                Pesquisar registros de log
              </label>
              <input
                id="log-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Pesquisar ativo, IP ou detalhe..."
                className="w-full min-h-[38px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
              />
            </div>
          </div>

          {/* Logs Database Table */}
          <div>
            {loading ? (
              <div className="p-8 space-y-3" aria-busy="true">
                <div className="h-10 bg-slate-100 rounded animate-pulse" />
                <div className="h-10 bg-slate-100 rounded animate-pulse" />
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                Nenhum registro de inatividade ou perda de ping encontrado para o filtro selecionado.
              </div>
            ) : (
              <>
                <div className="hidden lg:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                        <th className="py-3 px-4">Ativo / IP</th>
                        <th className="py-3 px-4">Evento</th>
                        <th className="py-3 px-4">Início da Falha</th>
                        <th className="py-3 px-4">Retorno da Atividade</th>
                        <th className="py-3 px-4">Duração (Downtime)</th>
                        <th className="py-3 px-4">Motivo / Detalhe</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {filteredLogs.map((log) => {
                        const isOpen =
                          log.recovered_at === null &&
                          (log.event_type === 'ping_loss' || log.event_type === 'threshold_alert');
                        const elapsedSec = getIncidentElapsedSeconds(log, nowMs);
                        return (
                          <tr key={log.id} className="hover:bg-slate-50/70 align-top">
                            <td className="py-3 px-4 whitespace-nowrap">
                              <p className="font-semibold text-slate-900">{log.asset_name}</p>
                              <p className="text-xs text-slate-500">
                                {assetTypeLabel(log.asset_type)} ·{' '}
                                <span className="font-mono">{log.ip_address}</span>
                              </p>
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span
                                className={`text-xs font-semibold ${log.severity === 'critico'
                                    ? 'text-red-600'
                                    : log.severity === 'alerta'
                                      ? 'text-amber-700'
                                      : 'text-emerald-700'
                                  }`}
                              >
                                {EVENT_LABELS[log.event_type]}
                              </span>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {alertModeLabel(log.alert_channel)}
                                {log.email_sent ? ' · E-mail' : ''}
                              </p>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap tabular-nums">
                              {new Date(log.lost_at).toLocaleString('pt-BR')}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              {log.recovered_at ? (
                                <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                                  <span>{new Date(log.recovered_at).toLocaleString('pt-BR')}</span>
                                </span>
                              ) : isOpen ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-red-50 text-red-700 border-red-200">
                                  <Clock className="w-3 h-3" aria-hidden="true" />
                                  <span>Em andamento</span>
                                </span>
                              ) : (
                                <span className="text-xs text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs whitespace-nowrap tabular-nums">
                              <span className={isOpen ? 'text-amber-700 font-semibold' : 'text-slate-700 font-semibold'}>
                                {formatDuration(elapsedSec)}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-700 leading-relaxed max-w-md">
                              {log.details}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile & Tablet Stacked Log Cards */}
                <div className="lg:hidden divide-y divide-slate-200">
                  {filteredLogs.map((log) => {
                    const isOpen =
                      log.recovered_at === null &&
                      (log.event_type === 'ping_loss' || log.event_type === 'threshold_alert');
                    const elapsedSec = getIncidentElapsedSeconds(log, nowMs);
                    return (
                      <div key={log.id} className="p-4 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-semibold text-sm text-slate-900">{log.asset_name}</p>
                          <span
                            className={`text-xs font-semibold shrink-0 ${log.severity === 'critico'
                                ? 'text-red-600'
                                : log.severity === 'alerta'
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                              }`}
                          >
                            {EVENT_LABELS[log.event_type]}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
                          <span className="text-slate-500">
                            Início: {new Date(log.lost_at).toLocaleString('pt-BR')} · {log.ip_address}
                          </span>
                          {log.recovered_at ? (
                            <span className="text-emerald-700 font-semibold">
                              Retorno: {new Date(log.recovered_at).toLocaleString('pt-BR')}
                            </span>
                          ) : isOpen ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-sans font-semibold border bg-red-50 text-red-700 border-red-200">
                              Em andamento
                            </span>
                          ) : null}
                          <span className={isOpen ? 'text-amber-700 font-semibold' : 'text-slate-700'}>
                            Downtime: {formatDuration(elapsedSec)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">{log.details}</p>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'emails' && allowEmails && (
        <div className="space-y-4">
          {/* SMTP Configuration & Live Test Card */}
          <section
            aria-label="Configuração de Servidor SMTP"
            className="bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Settings2 className="w-4 h-4 text-slate-500" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Envio Real de E-mails (SMTP)
                  </h2>
                  <p className="text-xs text-slate-500">
                    {smtpConfigured
                      ? `Ativo via ${smtpSettings?.host}:${smtpSettings?.port} (${smtpSettings?.source === 'env' ? 'arquivo .env' : 'banco local'})`
                      : 'Ainda não configurado — os e-mails ficam apenas na Caixa de Saída Local'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${smtpConfigured
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}
                >
                  {smtpConfigured ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                      <span>SMTP Ativo</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                      <span>Modo Local</span>
                    </>
                  )}
                </span>

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setSmtpFormOpen((open) => !open)}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {smtpFormOpen ? 'Ocultar Configuração' : 'Configurar SMTP'}
                  </button>
                )}
              </div>
            </div>

            {smtpFeedback && (
              <div
                role="alert"
                className={`mx-4 sm:mx-5 mt-4 rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2 ${smtpFeedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                  }`}
              >
                {smtpFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span className="leading-relaxed">{smtpFeedback.text}</span>
              </div>
            )}

            {isAdmin && smtpFormOpen && (
              <form onSubmit={handleSaveSmtp} className="p-4 sm:p-5 space-y-4">
                {/* Quick Provider Presets */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-slate-500">Preenchimento rápido:</span>
                  {SMTP_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset)}
                      className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-sky-50 hover:border-sky-200 hover:text-sky-800 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {activePresetHint && (
                  <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2 leading-relaxed">
                    {activePresetHint}
                  </p>
                )}

                <div className="grid grid-cols-1 md:grid-cols-6 gap-3.5">
                  <div className="md:col-span-3">
                    <label htmlFor="smtp-host" className="block text-xs font-medium text-slate-700">
                      Servidor SMTP (Host)
                    </label>
                    <input
                      id="smtp-host"
                      type="text"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.gmail.com"
                      className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-mono focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div className="md:col-span-1">
                    <label htmlFor="smtp-port" className="block text-xs font-medium text-slate-700">
                      Porta
                    </label>
                    <input
                      id="smtp-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={smtpPort}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSmtpPort(val);
                        if (val === '465') setSmtpSecure(true);
                        if (val === '587' || val === '25') setSmtpSecure(false);
                      }}
                      className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-mono focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label htmlFor="smtp-from" className="block text-xs font-medium text-slate-700">
                      E-mail Remetente (From)
                    </label>
                    <input
                      id="smtp-from"
                      type="email"
                      value={smtpFrom}
                      onChange={(e) => setSmtpFrom(e.target.value)}
                      placeholder="alertas@suaempresa.com.br"
                      className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div className="md:col-span-3">
                    <label htmlFor="smtp-user" className="block text-xs font-medium text-slate-700">
                      Usuário / E-mail de Autenticação
                    </label>
                    <input
                      id="smtp-user"
                      type="text"
                      value={smtpUser}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSmtpUser(val);
                        if (!smtpFrom || smtpFrom === 'netpulse@local.lan') {
                          setSmtpFrom(val);
                        }
                      }}
                      placeholder="seu-email@gmail.com (vazio para relay interno sem senha)"
                      className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div className="md:col-span-3">
                    <label htmlFor="smtp-pass" className="block text-xs font-medium text-slate-700">
                      Senha ou Senha de App
                    </label>
                    <input
                      id="smtp-pass"
                      type="password"
                      autoComplete="new-password"
                      value={smtpPass}
                      onChange={(e) => setSmtpPass(e.target.value)}
                      placeholder={
                        smtpSettings?.has_pass
                          ? '•••••••••••• (salva — digite apenas para trocar)'
                          : 'Senha SMTP ou Senha de App de 16 caracteres'
                      }
                      className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-700 pt-1">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpEnabled}
                      onChange={(e) => setSmtpEnabled(e.target.checked)}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                    />
                    <span className="font-medium">Ativar envio real via SMTP</span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpSecure}
                      onChange={(e) => setSmtpSecure(e.target.checked)}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                    />
                    <span>Usar SSL/TLS direto (porta 465)</span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!smtpRejectUnauthorized}
                      onChange={(e) => setSmtpRejectUnauthorized(!e.target.checked)}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                    />
                    <span>Aceitar certificado TLS autoassinado (SMTP local)</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100">
                  <button
                    type="submit"
                    disabled={smtpBusy !== null}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
                  >
                    {smtpBusy === 'save' ? 'Salvando...' : 'Salvar Configuração SMTP'}
                  </button>

                  <button
                    type="button"
                    disabled={smtpBusy !== null}
                    onClick={() => void handleVerifySmtp()}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                  >
                    {smtpBusy === 'verify' ? 'Testando conexão...' : 'Testar Conexão SMTP'}
                  </button>
                </div>
              </form>
            )}

            {/* Quick Send Test Email Bar */}
            <form
              onSubmit={handleSendTestEmail}
              className="px-4 sm:px-5 py-3.5 bg-slate-50/50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center gap-2.5"
            >
              <label htmlFor="smtp-test-recipient" className="text-xs font-medium text-slate-700 whitespace-nowrap">
                Enviar e-mail de teste para:
              </label>
              <input
                id="smtp-test-recipient"
                type="email"
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                placeholder="destinatario@dominio.com"
                className="flex-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
              />
              <button
                type="submit"
                disabled={smtpBusy !== null}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-sky-600 text-white text-xs font-medium hover:bg-slate-800 dark:hover:bg-sky-500 disabled:opacity-60 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{smtpBusy === 'test' ? 'Enviando...' : 'Enviar Teste'}</span>
              </button>
            </form>
          </section>

          {/* Email Outbox History */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700">
                Histórico de E-mails de Alerta, Recuperação e Testes
              </p>
              <p className="text-xs text-slate-500">
                Total registrado: <strong className="text-slate-800">{emails.length}</strong>
              </p>
            </div>

            {emails.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                Nenhum e-mail de alerta ou recuperação foi registrado até o momento.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200">
                {emails.map((item) => {
                  const hasSmtpError =
                    item.delivery_status !== 'enviado_smtp' && Boolean(item.error_message);
                  const isSent = item.delivery_status === 'enviado_smtp';
                  return (
                    <li key={item.id} className="p-4 sm:p-5 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <p className="text-sm font-semibold text-slate-900">{item.subject}</p>
                          <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>
                              Para: <span className="font-mono text-slate-700">{item.recipient}</span>
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {item.category === 'recuperacao_senha'
                                ? 'Recuperação de Senha'
                                : 'Alerta de Ativo'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${isSent
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : hasSmtpError
                                    ? 'bg-red-50 text-red-700 border border-red-200'
                                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                                }`}
                            >
                              {isSent
                                ? 'Enviado via SMTP'
                                : hasSmtpError
                                  ? 'Falha no SMTP'
                                  : 'Salvo na Caixa Local'}
                            </span>
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-500 tabular-nums">
                            {new Date(item.created_at).toLocaleString('pt-BR')}
                          </span>
                          {!isSent && smtpConfigured && (
                            <button
                              type="button"
                              disabled={resendingId === item.id}
                              onClick={() => void handleResendEmail(item.id)}
                              className="min-h-[30px] px-2.5 py-1 rounded-md border border-sky-200 bg-sky-50 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-60 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              <span>{resendingId === item.id ? 'Reenviando...' : 'Reenviar'}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {hasSmtpError && (
                        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800 leading-relaxed">
                          <strong>Erro SMTP:</strong> {item.error_message}
                        </div>
                      )}

                      <pre className="whitespace-pre-wrap font-sans text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 leading-relaxed">
                        {item.body}
                      </pre>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'audit' && <AuditLogsPanel />}
    </div>
  );
}
