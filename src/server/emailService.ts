import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import type {
  EmailOutboxItem,
  SmtpSecurityMode,
  SmtpSettingsPublic,
  SmtpSettingsUpdatePayload,
  SystemSmtpConfigResponse,
} from '../types/models';
import { isValidEmail, isValidIpOrHost } from '../utils/validation';
import { recordAuditLog, type AuditContext } from './auditService';
import {
  DATA_DIR,
  db,
  getStoredSmtpSettings,
  saveStoredSmtpSettings,
} from './db';

const ENC_PREFIX = 'enc:v1:';
let cachedKey: Buffer | null = null;

function getSmtpEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;

  const envSecret =
    process.env.SMTP_ENCRYPTION_KEY?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    '';

  let secretMaterial = envSecret;
  if (!secretMaterial) {
    const keyFile = path.join(DATA_DIR, '.smtp.key');
    try {
      if (fs.existsSync(keyFile)) {
        secretMaterial = fs.readFileSync(keyFile, 'utf8').trim();
      }
      if (!secretMaterial) {
        secretMaterial = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(keyFile, secretMaterial, { encoding: 'utf8', mode: 0o600 });
      }
    } catch {
      secretMaterial = 'netpulse-local-fallback-key';
    }
  }

  cachedKey = crypto.scryptSync(secretMaterial, 'netpulse-smtp-aes256-v1', 32);
  return cachedKey;
}

export function encryptSmtpSecret(plain: string): string {
  if (!plain) return '';
  if (plain.startsWith(ENC_PREFIX)) return plain;
  const key = getSmtpEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSmtpSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) {
    // Compatibilidade com senhas legadas salvas antes da criptografia
    return stored;
  }
  try {
    const payload = stored.slice(ENC_PREFIX.length);
    const [ivHex, tagHex, dataHex] = payload.split(':');
    if (!ivHex || !tagHex || !dataHex) return '';
    const key = getSmtpEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

export function normalizeSmtpSecurity(
  seguranca?: string | null,
  secureFallback?: boolean,
): SmtpSecurityMode {
  const upper = (seguranca ?? '').trim().toUpperCase();
  if (upper === 'SSL' || upper === 'SSL/TLS') return 'SSL';
  if (upper === 'NONE' || upper === 'NENHUMA') return 'NONE';
  if (upper === 'TLS' || upper === 'STARTTLS') return 'TLS';
  return secureFallback ? 'SSL' : 'TLS';
}

export interface ResolvedSmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  seguranca: SmtpSecurityMode;
  user: string;
  pass: string;
  remetente_nome: string;
  from_email: string;
  reject_unauthorized: boolean;
  source: 'database' | 'env' | 'none';
  updated_at: string | null;
}

export function isResolvedConfigReady(cfg: ResolvedSmtpConfig): boolean {
  if (!cfg.enabled) return false;
  if (!cfg.host.trim()) return false;
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) return false;
  if (cfg.user.trim() && !cfg.pass) return false;
  return true;
}

export function resolveActiveSmtpConfig(): ResolvedSmtpConfig {
  const stored = getStoredSmtpSettings();
  if (stored) {
    const seguranca = normalizeSmtpSecurity(stored.seguranca, Boolean(stored.secure));
    const rawSecret = stored.senha_criptografada || stored.pass || '';
    const decryptedPass = decryptSmtpSecret(rawSecret);

    return {
      enabled: Boolean(stored.enabled),
      host: stored.host.trim(),
      port: Number(stored.port) || 587,
      secure: seguranca === 'SSL',
      seguranca,
      user: stored.user.trim(),
      pass: decryptedPass,
      remetente_nome: (stored.remetente_nome ?? '').trim() || 'Monitoramento de Rede',
      from_email: stored.from_email.trim() || stored.user.trim() || 'netpulse@local.lan',
      reject_unauthorized: Boolean(stored.reject_unauthorized),
      source: 'database',
      updated_at: stored.updated_at,
    };
  }

  const envHost = process.env.SMTP_HOST?.trim() ?? '';
  const envPort = Number(process.env.SMTP_PORT || 587);
  const envUser = process.env.SMTP_USER?.trim() ?? '';
  const envPass = process.env.SMTP_PASS?.trim() ?? '';
  const envFrom = process.env.SMTP_FROM?.trim() || envUser || 'netpulse@local.lan';
  const envFromName = process.env.SMTP_FROM_NAME?.trim() || 'Monitoramento de Rede';

  if (envHost) {
    const safePort = Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535 ? envPort : 587;
    const seguranca: SmtpSecurityMode = safePort === 465 ? 'SSL' : 'TLS';
    return {
      enabled: true,
      host: envHost,
      port: safePort,
      secure: seguranca === 'SSL',
      seguranca,
      user: envUser,
      pass: envPass,
      remetente_nome: envFromName,
      from_email: envFrom,
      reject_unauthorized: true,
      source: 'env',
      updated_at: null,
    };
  }

  return {
    enabled: false,
    host: '',
    port: 587,
    secure: false,
    seguranca: 'TLS',
    user: '',
    pass: '',
    remetente_nome: envFromName,
    from_email: envFrom,
    reject_unauthorized: true,
    source: 'none',
    updated_at: null,
  };
}

export function isSmtpConfigured(): boolean {
  return isResolvedConfigReady(resolveActiveSmtpConfig());
}

export function getPublicSmtpSettings(): SmtpSettingsPublic {
  const cfg = resolveActiveSmtpConfig();
  return {
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    seguranca: cfg.seguranca,
    user: cfg.user,
    has_pass: Boolean(cfg.pass),
    remetente_nome: cfg.remetente_nome,
    from_email: cfg.from_email,
    reject_unauthorized: cfg.reject_unauthorized,
    source: cfg.source,
    configured: isResolvedConfigReady(cfg),
    updated_at: cfg.updated_at,
  };
}

export function toSystemSmtpConfigResponse(pub: SmtpSettingsPublic): SystemSmtpConfigResponse {
  return {
    ativo: pub.enabled,
    host: pub.host,
    porta: pub.port,
    seguranca: pub.seguranca,
    usuario: pub.user,
    senha_configurada: pub.has_pass,
    remetente_nome: pub.remetente_nome,
    remetente_email: pub.from_email,
    reject_unauthorized: pub.reject_unauthorized,
    configured: pub.configured,
    source: pub.source,
    updated_at: pub.updated_at,
  };
}

export function validateSmtpPayload(
  payload: SmtpSettingsUpdatePayload,
  hasExistingPass: boolean,
): string | null {
  const host = (payload.host ?? '').trim();
  const port = Number(payload.port);
  const user = (payload.user ?? '').trim();
  const fromEmail = (payload.from_email ?? '').trim();
  const fromName = (payload.remetente_nome ?? '').trim();

  if (payload.seguranca && !['TLS', 'SSL', 'NONE'].includes(payload.seguranca.toUpperCase())) {
    return 'Tipo de segurança inválido. Selecione TLS (STARTTLS), SSL ou NONE.';
  }

  if (fromName.length > 100) {
    return 'O nome do remetente deve ter no máximo 100 caracteres.';
  }

  if (payload.enabled) {
    if (!host || !isValidIpOrHost(host)) {
      return 'Informe um servidor SMTP válido (ex.: smtp.gmail.com ou 192.168.1.25).';
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return 'Informe uma porta SMTP válida entre 1 e 65535 (ex.: 587 ou 465).';
    }
    const willHavePass = payload.clear_pass
      ? false
      : Boolean(payload.pass && payload.pass.length > 0) || hasExistingPass;
    if (user && !willHavePass) {
      return 'Informe a senha (ou Senha de App) para autenticar o usuário SMTP.';
    }
  } else {
    if (host && !isValidIpOrHost(host)) {
      return 'Endereço do servidor SMTP inválido.';
    }
    if (payload.port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      return 'Informe uma porta SMTP válida entre 1 e 65535.';
    }
  }

  if (fromEmail && !isValidEmail(fromEmail)) {
    return 'Informe um endereço de e-mail remetente válido (ex.: alertas@suaempresa.com.br).';
  }

  return null;
}

function buildMaskedAuditSnapshot(cfg: {
  enabled: boolean;
  host: string;
  port: number;
  seguranca: SmtpSecurityMode;
  user: string;
  hasPass: boolean;
  remetente_nome: string;
  from_email: string;
  reject_unauthorized: boolean;
}) {
  return {
    ativo: cfg.enabled,
    host: cfg.host,
    porta: cfg.port,
    seguranca: cfg.seguranca,
    usuario: cfg.user,
    senha: cfg.hasPass ? '********' : '(não definida)',
    remetente_nome: cfg.remetente_nome,
    remetente_email: cfg.from_email,
    reject_unauthorized: cfg.reject_unauthorized,
  };
}

export function updateSmtpSettings(
  payload: SmtpSettingsUpdatePayload,
  auditContext?: AuditContext,
): SmtpSettingsPublic {
  const existingRow = getStoredSmtpSettings();
  const current = resolveActiveSmtpConfig();

  const nextPassPlain = payload.clear_pass
    ? ''
    : payload.pass && payload.pass.length > 0
      ? payload.pass
      : current.pass;

  const encryptedPass = nextPassPlain ? encryptSmtpSecret(nextPassPlain) : '';
  const port = Number.isInteger(Number(payload.port)) ? Number(payload.port) : 587;
  const host = (payload.host ?? '').trim();
  const user = (payload.user ?? '').trim();
  const remetenteNome =
    payload.remetente_nome !== undefined
      ? payload.remetente_nome.trim() || 'Monitoramento de Rede'
      : current.remetente_nome;
  const fromEmail = (payload.from_email ?? '').trim() || user || 'netpulse@local.lan';
  const seguranca = normalizeSmtpSecurity(
    payload.seguranca,
    payload.secure !== undefined ? Boolean(payload.secure) : current.secure,
  );
  const rejectUnauthorized =
    payload.reject_unauthorized !== undefined
      ? Boolean(payload.reject_unauthorized)
      : current.reject_unauthorized;

  saveStoredSmtpSettings({
    enabled: Boolean(payload.enabled),
    host,
    port,
    secure: seguranca === 'SSL',
    seguranca,
    user,
    senha_criptografada: encryptedPass,
    remetente_nome: remetenteNome,
    from_email: fromEmail,
    reject_unauthorized: rejectUnauthorized,
  });

  const updated = getPublicSmtpSettings();

  // Auditoria obrigatória com senha mascarada
  recordAuditLog({
    context: auditContext,
    entidade: 'ConfiguracaoSMTP',
    entidade_id: 1,
    acao: existingRow ? 'UPDATE' : 'CREATE',
    dados_anteriores: existingRow
      ? buildMaskedAuditSnapshot({
          enabled: current.enabled,
          host: current.host,
          port: current.port,
          seguranca: current.seguranca,
          user: current.user,
          hasPass: Boolean(current.pass),
          remetente_nome: current.remetente_nome,
          from_email: current.from_email,
          reject_unauthorized: current.reject_unauthorized,
        })
      : null,
    dados_novos: buildMaskedAuditSnapshot({
      enabled: updated.enabled,
      host: updated.host,
      port: updated.port,
      seguranca: updated.seguranca,
      user: updated.user,
      hasPass: updated.has_pass,
      remetente_nome: updated.remetente_nome,
      from_email: updated.from_email,
      reject_unauthorized: updated.reject_unauthorized,
    }),
  });

  return updated;
}

export function formatSmtpError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Erro desconhecido ao enviar e-mail via SMTP.';
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const responseCode =
    typeof err === 'object' && err !== null && 'responseCode' in err
      ? Number((err as { responseCode?: unknown }).responseCode ?? 0)
      : 0;

  if (
    code === 'EAUTH' ||
    responseCode === 535 ||
    responseCode === 534 ||
    /535|534|invalid login|username and password not accepted|badcredentials|authentication failed/i.test(
      raw,
    )
  ) {
    if (/gmail|google|534|application-specific|app password|badcredentials/i.test(raw)) {
      return `Falha de autenticação no Gmail/Google: use uma "Senha de App" de 16 caracteres (com verificação em 2 etapas ativa) em vez da senha normal da conta. (${raw})`;
    }
    return `Falha de autenticação SMTP: usuário ou senha rejeitados pelo servidor. (${raw})`;
  }

  if (/wrong version number|ssl routines|tls/i.test(raw) && !/self[- ]signed|unable to verify/i.test(raw)) {
    return `Erro de criptografia SSL/TLS: para porta 465 selecione SSL/TLS; para porta 587 selecione STARTTLS (TLS). (${raw})`;
  }

  if (/self[- ]signed|unable to verify|DEPTH_ZERO_SELF_SIGNED_CERT|CERT_/i.test(raw)) {
    return `Certificado TLS não confiável ou autoassinado. Para servidor SMTP interno, desative a verificação estrita de certificado. (${raw})`;
  }

  if (code === 'ENOTFOUND' || /ENOTFOUND/i.test(raw)) {
    return `Servidor SMTP não encontrado (DNS). Verifique o endereço do host. (${raw})`;
  }

  if (code === 'ECONNREFUSED' || /ECONNREFUSED/i.test(raw)) {
    return `Conexão recusada pelo servidor SMTP. Verifique o host, a porta e o firewall. (${raw})`;
  }

  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || /timed out|ETIMEDOUT/i.test(raw)) {
    return `Tempo limite excedido ao conectar ao servidor SMTP. Verifique a porta (587/465) e liberação de rede/firewall. (${raw})`;
  }

  return raw;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildHtmlEmail(subject: string, textBody: string): string {
  const safeSubject = escapeHtml(subject);
  const safeBodyHtml = escapeHtml(textBody).replace(/\n/g, '<br />');
  return `<!DOCTYPE html>
<html lang="pt-BR">
  <body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <div style="background:#0f172a;color:#ffffff;padding:16px 24px;">
        <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#38bdf8;font-weight:600;">NetPulse Local</div>
        <div style="margin-top:4px;font-size:16px;font-weight:600;">${safeSubject}</div>
      </div>
      <div style="padding:20px 24px;font-size:14px;line-height:1.6;color:#334155;">
        ${safeBodyHtml}
      </div>
      <div style="padding:12px 24px;background:#f1f5f9;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
        Enviado automaticamente pelo sistema de monitoramento NetPulse Local.
      </div>
    </div>
  </body>
</html>`;
}

function mergeConfigWithOverride(
  override?: Partial<SmtpSettingsUpdatePayload>,
): ResolvedSmtpConfig {
  const current = resolveActiveSmtpConfig();
  if (!override) return current;

  const port =
    override.port !== undefined && Number.isInteger(Number(override.port))
      ? Number(override.port)
      : current.port;
  const pass = override.clear_pass
    ? ''
    : override.pass && override.pass.length > 0
      ? override.pass
      : current.pass;
  const seguranca =
    override.seguranca !== undefined
      ? normalizeSmtpSecurity(override.seguranca)
      : override.secure !== undefined
        ? override.secure
          ? 'SSL'
          : 'TLS'
        : current.seguranca;

  return {
    enabled: override.enabled !== undefined ? Boolean(override.enabled) : true,
    host: override.host !== undefined ? override.host.trim() : current.host,
    port,
    secure: seguranca === 'SSL',
    seguranca,
    user: override.user !== undefined ? override.user.trim() : current.user,
    pass,
    remetente_nome:
      override.remetente_nome !== undefined && override.remetente_nome.trim()
        ? override.remetente_nome.trim()
        : current.remetente_nome,
    from_email:
      override.from_email !== undefined && override.from_email.trim()
        ? override.from_email.trim()
        : current.from_email,
    reject_unauthorized:
      override.reject_unauthorized !== undefined
        ? Boolean(override.reject_unauthorized)
        : current.reject_unauthorized,
    source: current.source,
    updated_at: current.updated_at,
  };
}

function createTransporter(cfg: ResolvedSmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.seguranca === 'SSL',
    ignoreTLS: cfg.seguranca === 'NONE',
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 12_000,
    tls: {
      rejectUnauthorized: cfg.reject_unauthorized,
    },
  });
}

function buildFromField(cfg: ResolvedSmtpConfig): { name: string; address: string } | string {
  const address = cfg.from_email || cfg.user || 'netpulse@local.lan';
  const name = (cfg.remetente_nome || '').trim();
  if (name) {
    return { name, address };
  }
  return address;
}

export async function verifySmtpConnection(
  override?: Partial<SmtpSettingsUpdatePayload>,
): Promise<{ ok: boolean; error?: string }> {
  const cfg = mergeConfigWithOverride(override);
  if (!cfg.host) {
    return { ok: false, error: 'Informe o servidor SMTP antes de testar a conexão.' };
  }
  if (cfg.user && !cfg.pass) {
    return { ok: false, error: 'Informe a senha SMTP (ou Senha de App) para autenticar.' };
  }

  try {
    const transporter = createTransporter(cfg);
    await transporter.verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: formatSmtpError(err) };
  }
}

async function sendViaTransporter(
  cfg: ResolvedSmtpConfig,
  params: { recipient: string; subject: string; body: string },
): Promise<{ sent: boolean; error: string }> {
  if (!isResolvedConfigReady(cfg)) {
    return { sent: false, error: '' };
  }
  try {
    const transporter = createTransporter(cfg);
    await transporter.sendMail({
      from: buildFromField(cfg),
      to: params.recipient,
      subject: params.subject,
      text: params.body,
      html: buildHtmlEmail(params.subject, params.body),
    });
    return { sent: true, error: '' };
  } catch (err) {
    return { sent: false, error: formatSmtpError(err) };
  }
}

export async function dispatchEmailNotification(params: {
  recipient: string;
  subject: string;
  body: string;
  category: 'alerta_ativo' | 'recuperacao_senha';
}): Promise<'enviado_smtp' | 'caixa_local'> {
  const cfg = resolveActiveSmtpConfig();
  const result = await sendViaTransporter(cfg, params);
  const deliveryStatus: 'enviado_smtp' | 'caixa_local' = result.sent
    ? 'enviado_smtp'
    : 'caixa_local';

  db.prepare(
    `INSERT INTO email_outbox (recipient, subject, body, category, delivery_status, error_message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    params.recipient,
    params.subject,
    params.body,
    params.category,
    deliveryStatus,
    result.error,
    new Date().toISOString(),
  );

  return deliveryStatus;
}

export async function sendTestEmail(
  recipient: string,
  override?: Partial<SmtpSettingsUpdatePayload>,
): Promise<{
  ok: boolean;
  delivery_status: 'enviado_smtp' | 'caixa_local';
  error?: string;
  outbox_id: number;
  host: string;
  porta: number;
  sent_at: string;
}> {
  const cfg = mergeConfigWithOverride(override);
  const sentAtIso = new Date().toISOString();
  const nowStr = new Date(sentAtIso).toLocaleString('pt-BR');
  const subject = '[Teste SMTP] Configuração validada com sucesso';
  const body = `Olá!\n\nEste é um e-mail de teste enviado pelo NetPulse Local para validar a configuração do servidor SMTP.\n\nServidor SMTP: ${cfg.host || '(não configurado)'}:${cfg.port}\nSegurança: ${cfg.seguranca}\nRemetente: ${cfg.remetente_nome} <${cfg.from_email}>\nData/Hora do envio: ${nowStr}\n\nSe você recebeu esta mensagem, o envio de alertas, notificações e relatórios por e-mail está operando corretamente.`;

  if (!isResolvedConfigReady({ ...cfg, enabled: true })) {
    return {
      ok: false,
      delivery_status: 'caixa_local',
      error: 'Preencha os dados obrigatórios do servidor SMTP (host, porta e credenciais) antes de enviar o teste.',
      outbox_id: 0,
      host: cfg.host,
      porta: cfg.port,
      sent_at: sentAtIso,
    };
  }

  const result = await sendViaTransporter({ ...cfg, enabled: true }, {
    recipient,
    subject,
    body,
  });

  const deliveryStatus: 'enviado_smtp' | 'caixa_local' = result.sent
    ? 'enviado_smtp'
    : 'caixa_local';

  const info = db
    .prepare(
      `INSERT INTO email_outbox (recipient, subject, body, category, delivery_status, error_message, created_at)
       VALUES (?, ?, ?, 'alerta_ativo', ?, ?, ?)`,
    )
    .run(recipient, subject, body, deliveryStatus, result.error, sentAtIso);

  return {
    ok: result.sent,
    delivery_status: deliveryStatus,
    error: result.error || undefined,
    outbox_id: Number(info.lastInsertRowid),
    host: cfg.host,
    porta: cfg.port,
    sent_at: sentAtIso,
  };
}

export async function retryOutboxEmail(
  outboxId: number,
): Promise<{ ok: boolean; item: EmailOutboxItem | null; error?: string }> {
  const existing = db
    .prepare('SELECT * FROM email_outbox WHERE id = ?')
    .get(outboxId) as EmailOutboxItem | undefined;
  if (!existing) {
    return { ok: false, item: null, error: 'Registro de e-mail não encontrado.' };
  }

  const cfg = resolveActiveSmtpConfig();
  if (!isResolvedConfigReady(cfg)) {
    return {
      ok: false,
      item: existing,
      error: 'Configure e ative o servidor SMTP antes de reenviar e-mails.',
    };
  }

  const result = await sendViaTransporter(cfg, {
    recipient: existing.recipient,
    subject: existing.subject,
    body: existing.body,
  });

  const nextStatus: 'enviado_smtp' | 'caixa_local' = result.sent
    ? 'enviado_smtp'
    : 'caixa_local';

  db.prepare(
    `UPDATE email_outbox
     SET delivery_status = ?, error_message = ?
     WHERE id = ?`,
  ).run(nextStatus, result.error, outboxId);

  const updated = db
    .prepare('SELECT * FROM email_outbox WHERE id = ?')
    .get(outboxId) as EmailOutboxItem;

  return {
    ok: result.sent,
    item: updated,
    error: result.error || undefined,
  };
}
