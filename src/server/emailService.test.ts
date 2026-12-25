import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHtmlEmail,
  buildNormalizationEmailTemplate,
  decryptSmtpSecret,
  encryptSmtpSecret,
  formatDateTimeBr,
  formatDowntimeHuman,
  formatSmtpError,
  isResolvedConfigReady,
  normalizeSmtpSecurity,
  validateSmtpPayload,
  type ResolvedSmtpConfig,
} from './emailService';

test('isResolvedConfigReady checks enabled state, host, port, and credentials', () => {
  const base: ResolvedSmtpConfig = {
    enabled: true,
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    seguranca: 'TLS',
    user: 'alerta@empresa.com',
    pass: 'abcd efgh ijkl mnop',
    remetente_nome: 'Monitoramento de Rede',
    from_email: 'alerta@empresa.com',
    reject_unauthorized: true,
    notificar_normalizacao: true,
    source: 'database',
    updated_at: null,
  };
  assert.equal(isResolvedConfigReady(base), true);
  assert.equal(isResolvedConfigReady({ ...base, enabled: false }), false);
  assert.equal(isResolvedConfigReady({ ...base, host: '' }), false);
  assert.equal(isResolvedConfigReady({ ...base, pass: '' }), false);
  // Internal unauthenticated relay (user empty) is allowed
  assert.equal(isResolvedConfigReady({ ...base, user: '', pass: '' }), true);
});

test('validateSmtpPayload validates host, port, password requirement, and sender email', () => {
  assert.equal(
    validateSmtpPayload(
      {
        enabled: true,
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        user: 'noc@empresa.com',
        pass: 'segredo123',
        from_email: 'noc@empresa.com',
        reject_unauthorized: true,
      },
      false,
    ),
    null,
  );

  // Missing password when user is set and no stored pass
  const missingPass = validateSmtpPayload(
    {
      enabled: true,
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      user: 'noc@empresa.com',
      pass: '',
      from_email: 'noc@empresa.com',
      reject_unauthorized: true,
    },
    false,
  );
  assert.ok(missingPass && missingPass.includes('senha'));

  // Keeping existing saved password is valid
  assert.equal(
    validateSmtpPayload(
      {
        enabled: true,
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        user: 'noc@empresa.com',
        pass: '',
        from_email: 'noc@empresa.com',
        reject_unauthorized: true,
      },
      true,
    ),
    null,
  );

  // Invalid port
  const badPort = validateSmtpPayload(
    {
      enabled: true,
      host: 'smtp.gmail.com',
      port: 70000,
      secure: false,
      user: '',
      from_email: 'noc@empresa.com',
      reject_unauthorized: true,
    },
    false,
  );
  assert.ok(badPort && badPort.includes('porta'));
});

test('formatSmtpError translates common Gmail, TLS, and network failures into PT-BR hints', () => {
  const gmailErr = Object.assign(
    new Error('Invalid login: 535-5.7.8 Username and Password not accepted (gmail BadCredentials)'),
    { code: 'EAUTH', responseCode: 535 },
  );
  assert.match(formatSmtpError(gmailErr), /Senha de App/i);

  const tlsErr = new Error('write EPROTO: ssl routines:wrong version number');
  assert.match(formatSmtpError(tlsErr), /porta 465/i);

  const refErr = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:587'), {
    code: 'ECONNREFUSED',
  });
  assert.match(formatSmtpError(refErr), /Conexão recusada/i);
});

test('buildHtmlEmail escapes HTML entities safely', () => {
  const html = buildHtmlEmail('Alerta <script>', 'Linha 1\n<b>IP 10.0.0.1</b>');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;b&gt;IP 10.0.0.1&lt;/b&gt;'));
  assert.ok(html.includes('<br />'));
});

test('encryptSmtpSecret and decryptSmtpSecret encrypt with AES-256-GCM and stay backward compatible', () => {
  const secret = 'minha-senha-app-super-secreta-16';
  const encrypted = encryptSmtpSecret(secret);
  assert.ok(encrypted.startsWith('enc:v1:'));
  assert.notEqual(encrypted, secret);
  assert.equal(encrypted.includes(secret), false);
  assert.equal(decryptSmtpSecret(encrypted), secret);
  // Compatibilidade com senhas legadas em texto puro
  assert.equal(decryptSmtpSecret('senha-legada'), 'senha-legada');
  assert.equal(encryptSmtpSecret(''), '');
});

test('normalizeSmtpSecurity maps TLS, SSL and NONE modes properly', () => {
  assert.equal(normalizeSmtpSecurity('SSL'), 'SSL');
  assert.equal(normalizeSmtpSecurity('tls'), 'TLS');
  assert.equal(normalizeSmtpSecurity('NONE'), 'NONE');
  assert.equal(normalizeSmtpSecurity(undefined, true), 'SSL');
  assert.equal(normalizeSmtpSecurity(undefined, false), 'TLS');
});

test('formatDowntimeHuman and formatDateTimeBr format readable durations and PT-BR timestamps', () => {
  assert.equal(formatDowntimeHuman(45), '45s');
  assert.equal(formatDowntimeHuman(872), '14m 32s');
  assert.equal(formatDowntimeHuman(3910), '1h 05m 10s');
  assert.match(formatDateTimeBr('2026-12-25T14:30:05.000Z'), /^\d{2}\/\d{2}\/2026 \d{2}:\d{2}:05$/);
});

test('buildNormalizationEmailTemplate generates green #10B981 HTML + text recovery email with all fields', () => {
  const email = buildNormalizationEmailTemplate({
    assetName: 'SW-CORE-01',
    ipAddress: '192.168.10.2',
    groupName: 'Switches',
    location: 'Rack Principal',
    failureStartedAtIso: '2026-12-25T14:00:00.000Z',
    returnedAtIso: '2026-12-25T14:14:32.000Z',
    durationSec: 872,
    previousReason: 'Timeout ICMP após 3 tentativas.',
  });

  assert.equal(email.subject, '[NetPulse Local] NORMALIZADO: SW-CORE-01 (192.168.10.2) voltou a operar');
  assert.ok(email.html.includes('#10B981'));
  assert.ok(email.html.includes('Operando Normalmente (Recuperado)'));
  assert.ok(email.html.includes('Switches — Rack Principal'));
  assert.ok(email.html.includes('14m 32s'));
  assert.ok(email.html.includes('Timeout ICMP após 3 tentativas.'));
  assert.ok(email.html.includes('Mensagem automática enviada pelo NetPulse Local.'));
  assert.ok(email.text.includes('Tempo Total Fora do Ar (Downtime): 14m 32s'));
  assert.ok(email.text.includes('Status: Operando Normalmente (Recuperado)'));
});
