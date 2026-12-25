import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  DatabaseBackup,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Save,
  Send,
  Server,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import type {
  SmtpSecurityMode,
  SystemSmtpConfigResponse,
  UserRecord,
} from '../types/models';
import { api } from '../services/api';
import { isValidEmail } from '../utils/validation';
import { SystemBackupPanel } from './SystemBackupPanel';

interface SystemSettingsViewProps {
  user: UserRecord;
  onSmtpUpdated?: () => Promise<void>;
  onSystemRestored?: () => Promise<void>;
}

type SettingsTab = 'smtp' | 'backup';

interface SmtpPreset {
  id: string;
  label: string;
  host: string;
  porta: number;
  seguranca: SmtpSecurityMode;
  hint: string;
}

const SMTP_PRESETS: SmtpPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail',
    host: 'smtp.gmail.com',
    porta: 587,
    seguranca: 'TLS',
    hint: 'Use uma Senha de App (16 dígitos) com verificação em 2 etapas ativa.',
  },
  {
    id: 'outlook',
    label: 'Outlook / 365',
    host: 'smtp.office365.com',
    porta: 587,
    seguranca: 'TLS',
    hint: 'Habilite SMTP AUTH na caixa do Microsoft 365.',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    host: 'smtp.zoho.com',
    porta: 465,
    seguranca: 'SSL',
    hint: 'Porta 465 com SSL/TLS ou 587 com STARTTLS.',
  },
  {
    id: 'custom',
    label: 'Personalizado',
    host: '',
    porta: 587,
    seguranca: 'TLS',
    hint: 'Informe o host, porta e criptografia do seu provedor ou relay interno.',
  },
];

export function SystemSettingsView({
  user,
  onSmtpUpdated,
  onSystemRestored,
}: SystemSettingsViewProps) {
  const isAdmin = user.role === 'admin';
  const [activeTab, setActiveTab] = useState<SettingsTab>('smtp');
  const [loading, setLoading] = useState(true);

  // Estado do formulário SMTP
  const [ativo, setAtivo] = useState(false);
  const [host, setHost] = useState('');
  const [porta, setPorta] = useState<number>(587);
  const [seguranca, setSeguranca] = useState<SmtpSecurityMode>('TLS');
  const [usuario, setUsuario] = useState('');
  const [senha, setSenha] = useState('');
  const [senhaConfigurada, setSenhaConfigurada] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [remetenteNome, setRemetenteNome] = useState('Monitoramento de Rede');
  const [remetenteEmail, setRemetenteEmail] = useState('');
  const [rejectUnauthorized, setRejectUnauthorized] = useState(true);
  const [notificarNormalizacao, setNotificarNormalizacao] = useState(true);
  const [meta, setMeta] = useState<Pick<SystemSmtpConfigResponse, 'configured' | 'source' | 'updated_at'>>({
    configured: false,
    source: 'none',
    updated_at: null,
  });

  // Feedback de salvamento
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Seção de Teste de Envio
  const [emailDestino, setEmailDestino] = useState(user.email || '');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    type: 'success' | 'error';
    message: string;
    detail?: string;
    sentAt?: string;
  } | null>(null);

  async function loadSmtpConfig() {
    setLoading(true);
    try {
      const cfg = await api.getSystemSmtpConfig();
      setAtivo(cfg.ativo);
      setHost(cfg.host);
      setPorta(cfg.porta || 587);
      setSeguranca(cfg.seguranca || 'TLS');
      setUsuario(cfg.usuario);
      setSenha('');
      setSenhaConfigurada(cfg.senha_configurada);
      setRemetenteNome(cfg.remetente_nome || 'Monitoramento de Rede');
      setRemetenteEmail(cfg.remetente_email || '');
      setRejectUnauthorized(cfg.reject_unauthorized);
      setNotificarNormalizacao(cfg.notificar_normalizacao ?? true);
      setMeta({
        configured: cfg.configured,
        source: cfg.source,
        updated_at: cfg.updated_at,
      });
    } catch (err: unknown) {
      setSaveFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao carregar configurações SMTP.',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSmtpConfig();
  }, []);

  function applyPreset(preset: SmtpPreset) {
    if (preset.host) setHost(preset.host);
    setPorta(preset.porta);
    setSeguranca(preset.seguranca);
    setAtivo(true);
    setSaveFeedback(null);
  }

  function handleSecurityChange(nextSec: SmtpSecurityMode) {
    setSeguranca(nextSec);
    // Ajusta porta padrão somente se o usuário ainda estiver usando uma das portas padrão
    if (porta === 587 || porta === 465 || porta === 25) {
      if (nextSec === 'SSL') setPorta(465);
      else if (nextSec === 'TLS') setPorta(587);
      else setPorta(25);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaveFeedback(null);

    if (ativo && !host.trim()) {
      setSaveFeedback({
        type: 'error',
        text: 'Informe o endereço do servidor SMTP (Host) antes de ativar o envio.',
      });
      return;
    }

    if (!Number.isInteger(porta) || porta < 1 || porta > 65535) {
      setSaveFeedback({
        type: 'error',
        text: 'Informe uma porta SMTP válida entre 1 e 65535.',
      });
      return;
    }

    if (remetenteEmail.trim() && !isValidEmail(remetenteEmail.trim())) {
      setSaveFeedback({
        type: 'error',
        text: 'Informe um endereço de e-mail do remetente válido.',
      });
      return;
    }

    setSaving(true);
    try {
      const res = await api.saveSystemSmtpConfig({
        ativo,
        host: host.trim(),
        porta,
        seguranca,
        usuario: usuario.trim(),
        senha: senha.length > 0 ? senha : undefined,
        remetente_nome: remetenteNome.trim() || 'Monitoramento de Rede',
        remetente_email: remetenteEmail.trim(),
        reject_unauthorized: rejectUnauthorized,
        notificar_normalizacao: notificarNormalizacao,
      });

      setAtivo(res.ativo);
      setHost(res.host);
      setPorta(res.porta);
      setSeguranca(res.seguranca);
      setUsuario(res.usuario);
      setSenha('');
      setSenhaConfigurada(res.senha_configurada);
      setRemetenteNome(res.remetente_nome);
      setRemetenteEmail(res.remetente_email);
      setRejectUnauthorized(res.reject_unauthorized);
      setNotificarNormalizacao(res.notificar_normalizacao ?? true);
      setMeta({
        configured: res.configured,
        source: res.source,
        updated_at: res.updated_at,
      });
      setSaveFeedback({
        type: 'success',
        text: res.message || 'Configurações SMTP salvas com sucesso.',
      });
      if (onSmtpUpdated) {
        await onSmtpUpdated();
      }
    } catch (err: unknown) {
      setSaveFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Não foi possível salvar as configurações SMTP.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSend(e: React.FormEvent) {
    e.preventDefault();
    setTestResult(null);

    const destino = emailDestino.trim();
    if (!isValidEmail(destino)) {
      setTestResult({
        type: 'error',
        message: 'Informe um endereço de e-mail de destino válido para realizar o teste.',
      });
      return;
    }

    setTesting(true);
    try {
      const res = await api.testSystemSmtpConfig({
        email_destino: destino,
        host: host.trim(),
        porta,
        seguranca,
        usuario: usuario.trim(),
        senha: senha.length > 0 ? senha : undefined,
        remetente_nome: remetenteNome.trim() || 'Monitoramento de Rede',
        remetente_email: remetenteEmail.trim() || usuario.trim(),
        reject_unauthorized: rejectUnauthorized,
      });

      setTestResult({
        type: 'success',
        message:
          res.message ||
          `E-mail de teste enviado com sucesso para ${destino}. Verifique sua caixa de entrada ou spam.`,
        detail: res.host ? `Servidor utilizado: ${res.host}:${res.porta ?? porta} (${seguranca})` : undefined,
        sentAt: res.sent_at ? new Date(res.sent_at).toLocaleString('pt-BR') : undefined,
      });
    } catch (err: unknown) {
      setTestResult({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao conectar ou autenticar no servidor SMTP informado.',
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Cabeçalho e Abas Internas de Configurações do Sistema */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setActiveTab('smtp')}
            aria-current={activeTab === 'smtp' ? 'page' : undefined}
            title="Configurações do Sistema / Servidor SMTP"
            className={`min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
              activeTab === 'smtp'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Settings className="w-3.5 h-3.5 text-sky-600" aria-hidden="true" />
            <span>Configurações / SMTP</span>
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('backup')}
              aria-current={activeTab === 'backup' ? 'page' : undefined}
              title="Backup e Restauração"
              className={`min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                activeTab === 'backup'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <DatabaseBackup className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
              <span>Backup e Restauração</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold border ${
              meta.configured
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${meta.configured ? 'bg-emerald-500' : 'bg-amber-500'}`}
              aria-hidden="true"
            />
            <span>{meta.configured ? 'Envio SMTP Ativo' : 'Envio SMTP Inativo'}</span>
          </span>
          {meta.updated_at && (
            <span className="text-slate-500 font-mono tabular-nums">
              Atualizado: {new Date(meta.updated_at).toLocaleString('pt-BR')}
            </span>
          )}
        </div>
      </div>

      {activeTab === 'smtp' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* COLUNA PRINCIPAL: FORMULÁRIO DE CONFIGURAÇÃO SMTP */}
          <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 text-sky-700 inline-flex items-center justify-center shrink-0">
                  <Server className="w-4 h-4" aria-hidden="true" />
                </span>
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Configuração de Servidor SMTP
                  </h2>
                  <p className="text-xs text-slate-500">
                    Utilizado para alertas de queda, notificações de recuperação e relatórios.
                  </p>
                </div>
              </div>
            </div>

            {loading ? (
              <div className="p-6 space-y-3" aria-busy="true">
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
              </div>
            ) : (
              <form onSubmit={handleSave} className="p-5 space-y-5">
                {saveFeedback && (
                  <div
                    role="alert"
                    className={`rounded-xl border px-4 py-3 text-xs flex items-start gap-2.5 ${
                      saveFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    {saveFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                    )}
                    <span className="leading-relaxed">{saveFeedback.text}</span>
                  </div>
                )}

                {/* Switch: Ativar envio de e-mails */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      Ativar envio de e-mails
                    </p>
                    <p className="text-xs text-slate-500">
                      Habilita o disparo real de alertas e notificações pelo servidor SMTP configurado.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={ativo}
                    aria-label="Ativar envio de e-mails"
                    onClick={() => setAtivo((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-600/30 ${
                      ativo ? 'bg-sky-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                        ativo ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Atalhos de Provedores */}
                <div>
                  <p className="text-xs font-medium text-slate-600 mb-2">
                    Preenchimento rápido por provedor:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {SMTP_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyPreset(preset)}
                        title={preset.hint}
                        className="min-h-[32px] px-3 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 hover:border-sky-400 cursor-pointer transition-colors"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Host, Porta e Segurança */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
                  <div className="sm:col-span-6">
                    <label htmlFor="smtp-host" className="block text-xs font-medium text-slate-700">
                      Servidor (Host) *
                    </label>
                    <input
                      id="smtp-host"
                      type="text"
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      placeholder="Ex.: smtp.gmail.com"
                      className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 font-mono text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="smtp-porta" className="block text-xs font-medium text-slate-700">
                      Porta *
                    </label>
                    <input
                      id="smtp-porta"
                      type="number"
                      min={1}
                      max={65535}
                      value={porta}
                      onChange={(e) => setPorta(Number(e.target.value))}
                      className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 font-mono text-sm tabular-nums focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="smtp-seguranca" className="block text-xs font-medium text-slate-700">
                      Segurança
                    </label>
                    <select
                      id="smtp-seguranca"
                      value={seguranca}
                      onChange={(e) => handleSecurityChange(e.target.value as SmtpSecurityMode)}
                      className="mt-1 w-full min-h-[40px] px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    >
                      <option value="TLS">STARTTLS (TLS)</option>
                      <option value="SSL">SSL/TLS</option>
                      <option value="NONE">Nenhuma</option>
                    </select>
                  </div>

                  <p className="sm:col-span-12 -mt-1.5 text-[11px] text-slate-500">
                    Portas comuns: <strong className="font-mono">587</strong> para STARTTLS (TLS),{' '}
                    <strong className="font-mono">465</strong> para SSL/TLS,{' '}
                    <strong className="font-mono">25</strong> para relay interno sem criptografia.
                  </p>
                </div>

                {/* Usuário e Senha */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="smtp-usuario" className="block text-xs font-medium text-slate-700">
                      Usuário SMTP
                    </label>
                    <input
                      id="smtp-usuario"
                      type="text"
                      autoComplete="username"
                      value={usuario}
                      onChange={(e) => setUsuario(e.target.value)}
                      placeholder="seuemail@dominio.com"
                      className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div>
                    <label htmlFor="smtp-senha" className="block text-xs font-medium text-slate-700">
                      Senha SMTP / Senha de App
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="smtp-senha"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={senha}
                        onChange={(e) => setSenha(e.target.value)}
                        placeholder={
                          senhaConfigurada
                            ? '•••••••• (senha salva)'
                            : 'Digite a senha de autenticação'
                        }
                        className="w-full min-h-[40px] pl-3 pr-10 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Ocultar senha SMTP' : 'Mostrar senha SMTP'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md inline-flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Eye className="w-4 h-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {senhaConfigurada && (
                      <p className="mt-1 text-[11px] text-slate-500">
                        Deixe em branco para manter a senha atual criptografada.
                      </p>
                    )}
                  </div>
                </div>

                {/* Nome e E-mail do Remetente */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="smtp-remetente-nome" className="block text-xs font-medium text-slate-700">
                      Nome do Remetente
                    </label>
                    <input
                      id="smtp-remetente-nome"
                      type="text"
                      value={remetenteNome}
                      onChange={(e) => setRemetenteNome(e.target.value)}
                      placeholder="Monitoramento de Rede"
                      className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>

                  <div>
                    <label htmlFor="smtp-remetente-email" className="block text-xs font-medium text-slate-700">
                      E-mail do Remetente *
                    </label>
                    <input
                      id="smtp-remetente-email"
                      type="email"
                      value={remetenteEmail}
                      onChange={(e) => setRemetenteEmail(e.target.value)}
                      placeholder="alertas@suaempresa.com.br"
                      className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                </div>

                {/* Opções de Notificação e Certificado TLS */}
                <div className="space-y-2.5 pt-1">
                  <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={notificarNormalizacao}
                      onChange={(e) => setNotificarNormalizacao(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                    />
                    <span>
                      <strong className="font-semibold text-slate-900">
                        Notificar por e-mail quando o ativo retornar (Normalização)
                      </strong>
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        Envia automaticamente 1 e-mail de recuperação com o tempo total fora do ar (downtime) para ativos configurados como Tela + E-mail.
                      </span>
                    </span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rejectUnauthorized}
                      onChange={(e) => setRejectUnauthorized(e.target.checked)}
                      className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                    />
                    <span>Exigir certificado TLS/SSL válido (desmarque apenas para servidores internos autoassinados)</span>
                  </label>
                </div>

                <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[11px] text-slate-500 inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                    <span>Senha criptografada em AES-256-GCM e mascarada na auditoria.</span>
                  </p>

                  <button
                    type="submit"
                    disabled={saving}
                    className="min-h-[40px] px-5 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-60 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    {saving ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Save className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>{saving ? 'Salvando...' : 'Salvar Configurações'}</span>
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* COLUNA LATERAL: TESTAR ENVIO DE E-MAIL */}
          <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 inline-flex items-center justify-center shrink-0">
                <Send className="w-4 h-4" aria-hidden="true" />
              </span>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Testar Envio de E-mail
                </h2>
                <p className="text-xs text-slate-500">
                  Valide a conexão, autenticação e entrega real antes ou depois de salvar.
                </p>
              </div>
            </div>

            <form onSubmit={handleTestSend} className="p-5 space-y-4">
              <div>
                <label htmlFor="smtp-test-destino" className="block text-xs font-medium text-slate-700">
                  E-mail de Destino *
                </label>
                <input
                  id="smtp-test-destino"
                  type="email"
                  required
                  value={emailDestino}
                  onChange={(e) => setEmailDestino(e.target.value)}
                  placeholder="seuemail@empresa.com.br"
                  className="mt-1 w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  O teste utiliza os parâmetros preenchidos no formulário ao lado (com timeout de até 12 segundos).
                </p>
              </div>

              <button
                type="submit"
                disabled={testing || loading}
                className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-slate-900 dark:bg-sky-600 text-white text-sm font-semibold hover:bg-slate-800 dark:hover:bg-sky-500 disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {testing ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{testing ? 'Enviando E-mail de Teste...' : 'Enviar E-mail de Teste'}</span>
              </button>

              {/* Área de Resultado do Teste */}
              {testResult && (
                <div
                  role="alert"
                  className={`rounded-xl border p-4 text-xs space-y-1.5 ${
                    testResult.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    {testResult.type === 'success' ? (
                      <CheckCircle2
                        className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertCircle
                        className="w-4 h-4 text-red-600 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    )}
                    <div className="space-y-1 min-w-0">
                      <p className="font-semibold">
                        {testResult.type === 'success'
                          ? 'Envio de teste concluído com sucesso'
                          : 'Falha no envio de teste SMTP'}
                      </p>
                      <p className="leading-relaxed break-words">{testResult.message}</p>
                      {testResult.detail && (
                        <p className="font-mono text-[11px] opacity-80">{testResult.detail}</p>
                      )}
                      {testResult.sentAt && (
                        <p className="font-mono text-[11px] opacity-75">
                          Enviado em: {testResult.sentAt}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1.5 text-xs text-slate-600">
                <p className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-sky-600 shrink-0" aria-hidden="true" />
                  <span>Segurança e Rastreabilidade</span>
                </p>
                <ul className="list-disc pl-4 space-y-1 text-[11px] leading-relaxed">
                  <li>A senha nunca é retornada pela API nem gravada em texto puro no banco.</li>
                  <li>
                    Toda alteração nesta tela é registrada automaticamente em{' '}
                    <strong>Logs e Banco → Auditoria</strong> (<code className="font-mono">ConfiguracaoSMTP</code>) com a senha mascarada (<code className="font-mono">********</code>).
                  </li>
                </ul>
              </div>
            </form>
          </section>
        </div>
      )}

      {activeTab === 'backup' && isAdmin && (
        <SystemBackupPanel
          onRestored={async () => {
            await loadSmtpConfig();
            if (onSystemRestored) {
              await onSystemRestored();
            }
          }}
        />
      )}
    </div>
  );
}
