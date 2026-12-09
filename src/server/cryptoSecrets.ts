import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

function resolveDataDir(): string {
  const dir = process.env.NETPULSE_DATA_DIR?.trim()
    ? path.resolve(process.env.NETPULSE_DATA_DIR.trim())
    : path.resolve(process.cwd(), '.data');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

const ENC_PREFIX = 'enc:v1:';
const ACTIVATION_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (sem O/0/I/1)

let cachedMasterKey: Buffer | null = null;

/**
 * Resolve a chave mestra de criptografia AES-256-GCM para segredos locais
 * (comunidades SNMP, credenciais de agente Cloud e senhas SMTP).
 */
export function getSecretsEncryptionKey(saltLabel = 'netpulse-secrets-aes256-v1'): Buffer {
  const envSecret =
    process.env.NETPULSE_ENCRYPTION_KEY?.trim() ||
    process.env.SMTP_ENCRYPTION_KEY?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    '';

  let secretMaterial = envSecret;
  if (!secretMaterial) {
    const dataDir = resolveDataDir();
    // Reaproveita .smtp.key se já existir (compatibilidade 1.1.x) ou cria .secrets.key
    const legacyKeyFile = path.join(dataDir, '.smtp.key');
    const keyFile = fs.existsSync(legacyKeyFile)
      ? legacyKeyFile
      : path.join(dataDir, '.secrets.key');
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

  if (saltLabel === 'netpulse-secrets-aes256-v1' && cachedMasterKey) {
    return cachedMasterKey;
  }

  const derived = crypto.scryptSync(secretMaterial, saltLabel, 32);
  if (saltLabel === 'netpulse-secrets-aes256-v1') {
    cachedMasterKey = derived;
  }
  return derived;
}

export function encryptSecret(plain: string): string {
  if (!plain) return '';
  if (plain.startsWith(ENC_PREFIX)) return plain;
  const key = getSecretsEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) {
    return stored;
  }
  try {
    const payload = stored.slice(ENC_PREFIX.length);
    const [ivHex, tagHex, dataHex] = payload.split(':');
    if (!ivHex || !tagHex || !dataHex) return '';
    const key = getSecretsEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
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

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith(ENC_PREFIX));
}

export function hashOpaqueSecret(value: string): string {
  return crypto.createHash('sha256').update(value.trim()).digest('hex');
}

export function normalizeActivationCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Gera código temporário de ativação no formato NP-XXXX-XXXX-XXXX (~60 bits de entropia)
 */
export function generateActivationCode(): { code: string; prefix: string; hash: string } {
  const bytes = crypto.randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += ACTIVATION_ALPHABET[bytes[i] % ACTIVATION_ALPHABET.length];
  }
  const code = `NP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  const prefix = code.slice(0, 7); // ex.: NP-A4F9
  const hash = hashOpaqueSecret(normalizeActivationCode(code));
  return { code, prefix, hash };
}

/**
 * Gera credencial individual permanente do agente (256 bits)
 */
export function generateAgentToken(): { token: string; prefix: string; hash: string } {
  const rawHex = crypto.randomBytes(32).toString('hex');
  const token = `npa_${rawHex}`;
  const prefix = token.slice(0, 12);
  const hash = hashOpaqueSecret(token);
  return { token, prefix, hash };
}

const SENSITIVE_KEY_REGEX =
  /(token|secret|password|senha|pass|community|authorization|activation_code|agent_token)/i;

/**
 * Mascara tokens, códigos de ativação, senhas e comunidades SNMP em strings ou objetos para log seguro.
 */
export function redactSecretsInText(input: string): string {
  return input
    .replace(/npa_[a-fA-F0-9]{16,}/g, 'npa_********')
    .replace(/NP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/gi, 'NP-****-****-****')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ********');
}

export function redactSecretsObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecretsInText(value) as unknown as T;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretsObject(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_REGEX.test(k) && v !== null && v !== undefined && v !== '') {
      out[k] = '********';
    } else {
      out[k] = redactSecretsObject(v);
    }
  }
  return out as T;
}
