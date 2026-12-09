import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import type { NetPulseRuntimeMode, UserRecord, UserRole } from './src/types/models';
import {
  generateRecoveryCode,
  hashPassword,
  hashRecoveryCode,
  safeCompareStrings,
  signSessionToken,
  verifyPassword,
  verifyRecoveryCode,
  verifySessionToken,
} from './src/server/authLogic';
import { createAgentRouter } from './src/server/agent/agentRoutes';
import {
  enqueueFullAssetsSnapshot,
  registerSyncSnapshotProvider,
  startCloudAgentWorker,
} from './src/server/agent/cloudAgentService';
import { createCloudRouter } from './src/server/cloud/cloudRoutes';
import { encryptSecret } from './src/server/cryptoSecrets';
import {
  db,
  initDatabase,
  listAllEmailOutbox,
  mapAssetRow,
  mapIncidentRow,
  mapUserRow,
  resolveAssetSnmpCommunity,
  type RawAssetRow,
  type RawIncidentRow,
  type RawUserRow,
} from './src/server/db';
import { createRateLimiter } from './src/server/rateLimiter';
import {
  createAssetGroup,
  deleteAssetGroup,
  groupExists,
  listAssetGroups,
  updateAssetGroup,
} from './src/server/assetGroupService';
import {
  extractAuditContext,
  listAuditLogs,
  recordAuditLog,
} from './src/server/auditService';
import {
  clearLastArpScanResult,
  detectLocalSubnets,
  getLastArpScanResult,
  runArpDiscoveryScan,
  stopActiveArpScan,
} from './src/server/arpDiscovery';
import { collectSnmpTelemetry } from './src/server/snmpClient';
import {
  getPublicSmtpSettings,
  normalizeSmtpSecurity,
  retryOutboxEmail,
  sendTestEmail,
  toSystemSmtpConfigResponse,
  updateSmtpSettings,
  validateSmtpPayload,
  verifySmtpConnection,
} from './src/server/emailService';
import {
  collectHostHardwareSnapshot,
  getCachedHostHardwareSnapshot,
  getHostHardwareHistory,
  startHostHardwareMonitor,
} from './src/server/hardwareMonitor';
import {
  createInventoryAsset,
  deleteInventoryAsset,
  listInventoryAssets,
  updateInventoryAsset,
} from './src/server/inventoryService';
import {
  clearAssetRuntime,
  dismissScreenAlert,
  dispatchEmailNotification,
  enrichAssetWithRuntime,
  getActiveScreenAlerts,
  getAssetHistory,
  ingestRemoteTelemetry,
  isEngineRunning,
  isSmtpConfigured,
  probeAllAssetsNow,
  probeAssetImmediate,
  setEngineRunning,
  startMonitoringEngine,
  toggleSimulatedFault,
  triggerManualPing,
} from './src/server/monitorEngine';
import { buildPythonLocalScript } from './src/server/pythonAgentTemplate';
import {
  isValidEmail,
  isValidIpOrHost,
  normalizeMacAddress,
  validateAssetInput,
  validateUserInput,
} from './src/utils/validation';

interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
}

function resolveRuntimeMode(): NetPulseRuntimeMode {
  const raw = (process.env.NETPULSE_MODE ?? 'hybrid').trim().toLowerCase();
  if (raw === 'local' || raw === 'cloud' || raw === 'hybrid' || raw === 'agent') return raw;
  return 'hybrid';
}

const RUNTIME_MODE = resolveRuntimeMode();
const CLIENT_AGENT_MODE = RUNTIME_MODE === 'agent';
const CLOUD_ENABLED = RUNTIME_MODE === 'cloud' || RUNTIME_MODE === 'hybrid';
const LOCAL_MONITORING_ENABLED =
  RUNTIME_MODE === 'local' || RUNTIME_MODE === 'hybrid' || RUNTIME_MODE === 'agent';

if (CLIENT_AGENT_MODE && process.env.NETPULSE_SKIP_SAMPLE_SEED === undefined) {
  process.env.NETPULSE_SKIP_SAMPLE_SEED = 'true';
}

initDatabase();
if (LOCAL_MONITORING_ENABLED) {
  startMonitoringEngine();
  startHostHardwareMonitor();
}

const app = express();
app.disable('x-powered-by');
if (process.env.NETPULSE_TRUST_PROXY === 'true' || RUNTIME_MODE === 'cloud') {
  app.set('trust proxy', 1);
}
app.use(express.json({ limit: '1mb' }));
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  maxRequests: 30,
  message: 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.',
});

const recoveryRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  maxRequests: 10,
  message: 'Muitas solicitações de recuperação de senha. Aguarde alguns minutos.',
});

function getAdminCount(): number {
  const row = db
    .prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'")
    .get() as { count: number };
  return row.count;
}

function getConfiguredEnvAdminPasscode(): string | null {
  const val = process.env.ADMIN_PASSCODE?.trim();
  return val && val.length > 0 ? val : null;
}

function isLoopbackOrPrivateLanRequest(req: Request): boolean {
  const rawIp = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  return (
    rawIp === '127.0.0.1' ||
    rawIp === '::1' ||
    rawIp === '' ||
    rawIp.startsWith('192.168.') ||
    rawIp.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(rawIp)
  );
}

function getOrCreateClientAgentUser(): UserRecord {
  let agentUser = db
    .prepare("SELECT * FROM users WHERE lower(login_id) = 'client-agent'")
    .get() as RawUserRow | undefined;

  if (!agentUser) {
    const nowIso = new Date().toISOString();
    const randomPass = crypto.randomBytes(32).toString('hex');
    const info = db
      .prepare(
        `INSERT INTO users (login_id, full_name, email, department, role, password_hash, active, created_at, updated_at)
         VALUES ('client-agent', 'NetPulse Client Agent', 'agent@local.lan', 'Monitoramento Cliente', 'admin', ?, 1, ?, ?)`,
      )
      .run(hashPassword(randomPass), nowIso, nowIso);
    agentUser = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as RawUserRow;
  }

  return mapUserRow(agentUser);
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  // No aplicativo dedicado do Cliente (NETPULSE_MODE=agent), requisições da máquina/LAN nunca exigem login
  if (CLIENT_AGENT_MODE && isLoopbackOrPrivateLanRequest(req)) {
    req.authUser = getOrCreateClientAgentUser();
    next();
    return;
  }

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autenticação necessária.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
    return;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE id = ? AND active = 1')
    .get(payload.uid) as RawUserRow | undefined;
  if (!row) {
    res.status(401).json({ error: 'Usuário inativo ou não encontrado.' });
    return;
  }
  req.authUser = mapUserRow(row);
  next();
}

function requireRoles(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Autenticação necessária.' });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({
        error: 'Seu nível de acesso não permite executar esta operação.',
      });
      return;
    }
    next();
  };
}

// ---------- AUTH ROUTES ----------

app.get('/api/auth/status', (_req: Request, res: Response) => {
  const envPass = getConfiguredEnvAdminPasscode();
  const needsAdminSetup = CLIENT_AGENT_MODE ? false : !envPass && getAdminCount() === 0;
  res.json({
    needsAdminSetup,
    smtpConfigured: isSmtpConfigured(),
    runtimeMode: RUNTIME_MODE,
    cloudEnabled: CLOUD_ENABLED,
    localMonitoringEnabled: LOCAL_MONITORING_ENABLED,
    clientAgentMode: CLIENT_AGENT_MODE,
  });
});

// Sessão automática sem tela de login exclusiva do aplicativo do cliente (NETPULSE_MODE=agent)
app.post('/api/auth/client-session', (req: Request, res: Response) => {
  if (!CLIENT_AGENT_MODE) {
    res.status(403).json({ error: 'Sessão automática disponível apenas no NetPulse Client Agent.' });
    return;
  }

  if (!isLoopbackOrPrivateLanRequest(req)) {
    res.status(403).json({ error: 'Acesso direto ao agente permitido somente a partir da máquina ou LAN local.' });
    return;
  }

  const user = getOrCreateClientAgentUser();
  const token = signSessionToken({
    uid: user.id,
    login_id: user.login_id,
    role: user.role,
  });
  res.json({ token, user });
});

app.post('/api/auth/bootstrap-admin', (req: Request, res: Response) => {
  const envPass = getConfiguredEnvAdminPasscode();
  if (envPass) {
    res.status(409).json({
      error: 'O administrador local já está configurado via variável de ambiente.',
    });
    return;
  }

  const { full_name, email, department, password } = req.body ?? {};
  const validationError = validateUserInput(
    {
      login_id: 'admin',
      full_name: String(full_name ?? ''),
      email: String(email ?? ''),
      department: String(department ?? 'Infraestrutura TI'),
      role: 'admin',
      password: String(password ?? ''),
    },
    true,
  );
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }

  const claimTx = db.transaction(() => {
    if (getAdminCount() > 0) {
      return null;
    }
    const nowIso = new Date().toISOString();
    const passHash = hashPassword(String(password));
    const info = db
      .prepare(
        `INSERT INTO users (login_id, full_name, email, department, role, password_hash, active, created_at, updated_at)
         VALUES ('admin', ?, ?, ?, 'admin', ?, 1, ?, ?)`,
      )
      .run(
        String(full_name).trim(),
        String(email).trim().toLowerCase(),
        String(department || 'Infraestrutura TI').trim(),
        passHash,
        nowIso,
        nowIso,
      );
    return db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as RawUserRow;
  });

  try {
    const createdRow = claimTx();
    if (!createdRow) {
      res.status(409).json({
        error: 'O administrador local já foi configurado anteriormente.',
      });
      return;
    }
    const user = mapUserRow(createdRow);
    const token = signSessionToken({
      uid: user.id,
      login_id: user.login_id,
      role: user.role,
    });
    res.status(201).json({ token, user });
  } catch {
    res.status(409).json({
      error: 'Não foi possível concluir a configuração inicial do administrador.',
    });
  }
});

app.post('/api/auth/login', loginRateLimiter, (req: Request, res: Response) => {
  const loginIdRaw = String(req.body?.login_id ?? '').trim();
  const passwordRaw = String(req.body?.password ?? '');

  if (!loginIdRaw || !passwordRaw) {
    res.status(400).json({ error: 'Informe o ID de login e a senha.' });
    return;
  }

  const envPass = getConfiguredEnvAdminPasscode();

  // If ADMIN_PASSCODE is set in env, it overrides any fallback hash for 'admin'
  if (envPass && loginIdRaw.toLowerCase() === 'admin') {
    if (!safeCompareStrings(passwordRaw, envPass)) {
      res.status(401).json({ error: 'ID de login ou senha inválidos.' });
      return;
    }
    let adminRow = db
      .prepare("SELECT * FROM users WHERE lower(login_id) = 'admin'")
      .get() as RawUserRow | undefined;

    if (!adminRow) {
      const nowIso = new Date().toISOString();
      const info = db
        .prepare(
          `INSERT INTO users (login_id, full_name, email, department, role, password_hash, active, created_at, updated_at)
           VALUES ('admin', 'Administrador Local', 'admin@empresa.local', 'Infraestrutura TI', 'admin', ?, 1, ?, ?)`,
        )
        .run(hashPassword(envPass), nowIso, nowIso);
      adminRow = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(Number(info.lastInsertRowid)) as RawUserRow;
    }

    const user = mapUserRow(adminRow);
    const token = signSessionToken({
      uid: user.id,
      login_id: user.login_id,
      role: user.role,
    });
    res.json({ token, user });
    return;
  }

  const row = db
    .prepare('SELECT * FROM users WHERE lower(login_id) = lower(?) OR lower(email) = lower(?)')
    .get(loginIdRaw, loginIdRaw) as RawUserRow | undefined;

  if (!row || !row.active || !verifyPassword(passwordRaw, row.password_hash)) {
    res.status(401).json({ error: 'ID de login ou senha inválidos.' });
    return;
  }

  const user = mapUserRow(row);
  const token = signSessionToken({
    uid: user.id,
    login_id: user.login_id,
    role: user.role,
  });
  res.json({ token, user });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.authUser });
});

app.post('/api/auth/forgot-password', recoveryRateLimiter, async (req: Request, res: Response) => {
  const identifier = String(req.body?.identifier ?? '').trim();
  if (!identifier || identifier.length < 3) {
    res.status(400).json({ error: 'Informe seu ID de login ou e-mail cadastrado.' });
    return;
  }

  const userRow = db
    .prepare(
      'SELECT * FROM users WHERE active = 1 AND (lower(login_id) = lower(?) OR lower(email) = lower(?))',
    )
    .get(identifier, identifier) as RawUserRow | undefined;

  if (userRow) {
    const code = generateRecoveryCode();
    const salt = crypto.randomBytes(12).toString('hex');
    const codeHash = hashRecoveryCode(code, salt);
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

    db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0').run(
      userRow.id,
    );
    db.prepare(
      `INSERT INTO password_resets (user_id, code_salt, code_hash, expires_at)
       VALUES (?, ?, ?, ?)`,
    ).run(userRow.id, salt, codeHash, expiresAt);

    await dispatchEmailNotification({
      recipient: userRow.email,
      subject: '[NetPulse Local] Código de Recuperação de Senha',
      body: `Olá ${userRow.full_name},\n\nRecebemos uma solicitação de recuperação de senha para o login "${userRow.login_id}".\n\nSeu código de verificação de 6 dígitos é: ${code}\n\nEste código expira em 15 minutos.`,
      category: 'recuperacao_senha',
    });
  }

  res.json({
    message: isSmtpConfigured()
      ? 'Se o cadastro existir, um código de 6 dígitos foi enviado para o e-mail informado.'
      : 'Se o cadastro existir, o código de 6 dígitos foi gerado e registrado na Caixa de E-mail Local do administrador.',
    smtpConfigured: isSmtpConfigured(),
  });
});

app.post('/api/auth/reset-password', (req: Request, res: Response) => {
  const identifier = String(req.body?.identifier ?? '').trim();
  const code = String(req.body?.code ?? '').trim();
  const newPassword = String(req.body?.newPassword ?? '');

  if (!identifier || !/^\d{6}$/.test(code)) {
    res.status(400).json({ error: 'Informe o identificador e o código numérico de 6 dígitos.' });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: 'A nova senha deve ter no mínimo 6 caracteres.' });
    return;
  }

  const userRow = db
    .prepare(
      'SELECT * FROM users WHERE active = 1 AND (lower(login_id) = lower(?) OR lower(email) = lower(?))',
    )
    .get(identifier, identifier) as RawUserRow | undefined;

  if (!userRow) {
    res.status(400).json({ error: 'Código inválido ou expirado.' });
    return;
  }

  const resetRow = db
    .prepare(
      `SELECT * FROM password_resets
       WHERE user_id = ? AND used = 0
       ORDER BY id DESC LIMIT 1`,
    )
    .get(userRow.id) as
    | {
        id: number;
        user_id: number;
        code_salt: string;
        code_hash: string;
        attempts: number;
        expires_at: string;
        used: number;
      }
    | undefined;

  if (!resetRow || resetRow.attempts >= 5 || Date.parse(resetRow.expires_at) < Date.now()) {
    res.status(400).json({ error: 'Código inválido, expirado ou bloqueado por excesso de tentativas.' });
    return;
  }

  if (!verifyRecoveryCode(code, resetRow.code_salt, resetRow.code_hash)) {
    db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?').run(resetRow.id);
    res.status(400).json({ error: 'Código de verificação incorreto.' });
    return;
  }

  const newHash = hashPassword(newPassword);
  const nowIso = new Date().toISOString();
  const updateTx = db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      newHash,
      nowIso,
      userRow.id,
    );
    db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(resetRow.id);
  });
  updateTx();

  res.json({ message: 'Senha redefinida com sucesso. Você já pode acessar o sistema.' });
});

// ---------- USER MANAGEMENT (ADMIN ONLY) ----------

app.get('/api/users', requireAuth, requireRoles('admin'), (_req: AuthenticatedRequest, res: Response) => {
  const rows = db.prepare('SELECT * FROM users ORDER BY id ASC').all() as RawUserRow[];
  res.json({ users: rows.map(mapUserRow) });
});

app.post('/api/users', requireAuth, requireRoles('admin'), (req: AuthenticatedRequest, res: Response) => {
  const { login_id, full_name, email, department, role, password } = req.body ?? {};
  const err = validateUserInput(
    {
      login_id: String(login_id ?? ''),
      full_name: String(full_name ?? ''),
      email: String(email ?? ''),
      department: String(department ?? ''),
      role: String(role ?? ''),
      password: String(password ?? ''),
    },
    true,
  );
  if (err) {
    res.status(400).json({ error: err });
    return;
  }

  const normalizedLogin = String(login_id).trim().toLowerCase();
  const normalizedEmail = String(email).trim().toLowerCase();
  const nowIso = new Date().toISOString();

  try {
    const info = db
      .prepare(
        `INSERT INTO users (login_id, full_name, email, department, role, password_hash, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        normalizedLogin,
        String(full_name).trim(),
        normalizedEmail,
        String(department).trim(),
        String(role),
        hashPassword(String(password)),
        nowIso,
        nowIso,
      );
    const created = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as RawUserRow;
    res.status(201).json({ user: mapUserRow(created) });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Já existe um usuário com este ID de login ou e-mail.' });
      return;
    }
    res.status(500).json({ error: 'Erro ao cadastrar usuário no banco local.' });
  }
});

app.put('/api/users/:id', requireAuth, requireRoles('admin'), (req: AuthenticatedRequest, res: Response) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'ID de usuário inválido.' });
    return;
  }

  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | RawUserRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuário não encontrado.' });
    return;
  }

  const { login_id, full_name, email, department, role, password, active } = req.body ?? {};
  const err = validateUserInput(
    {
      login_id: String(login_id ?? existing.login_id),
      full_name: String(full_name ?? existing.full_name),
      email: String(email ?? existing.email),
      department: String(department ?? existing.department),
      role: String(role ?? existing.role),
      password: password ? String(password) : undefined,
    },
    false,
  );
  if (err) {
    res.status(400).json({ error: err });
    return;
  }

  const nextActive = typeof active === 'boolean' ? (active ? 1 : 0) : existing.active;
  const nextRole = String(role ?? existing.role) as UserRole;

  if (existing.role === 'admin' && (nextRole !== 'admin' || nextActive === 0)) {
    const activeAdmins = (
      db
        .prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin' AND active = 1")
        .get() as { count: number }
    ).count;
    if (activeAdmins <= 1) {
      res.status(400).json({
        error: 'Não é possível desativar ou rebaixar o único administrador ativo do sistema.',
      });
      return;
    }
  }

  const nextPasswordHash =
    password && String(password).length >= 6 ? hashPassword(String(password)) : existing.password_hash;

  try {
    db.prepare(
      `UPDATE users
       SET login_id = ?, full_name = ?, email = ?, department = ?, role = ?, password_hash = ?, active = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      String(login_id ?? existing.login_id).trim().toLowerCase(),
      String(full_name ?? existing.full_name).trim(),
      String(email ?? existing.email).trim().toLowerCase(),
      String(department ?? existing.department).trim(),
      nextRole,
      nextPasswordHash,
      nextActive,
      new Date().toISOString(),
      userId,
    );
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as RawUserRow;
    res.json({ user: mapUserRow(updated) });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'ID de login ou e-mail já utilizado por outro usuário.' });
      return;
    }
    res.status(500).json({ error: 'Erro ao atualizar usuário.' });
  }
});

app.delete(
  '/api/users/:id',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: 'ID de usuário inválido.' });
      return;
    }
    if (req.authUser?.id === userId) {
      res.status(400).json({ error: 'Você não pode excluir o próprio usuário logado.' });
      return;
    }
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
      | RawUserRow
      | undefined;
    if (!target) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    if (target.role === 'admin' && getAdminCount() <= 1) {
      res.status(400).json({ error: 'Não é possível remover o único administrador do sistema.' });
      return;
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    try {
      enqueueFullAssetsSnapshot();
    } catch {
      // ignore
    }

    res.json({ deleted: true });
  },
);

app.post(
  '/api/users/:id/send-recovery',
  requireAuth,
  requireRoles('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = Number(req.params.id);
    const target = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(userId) as
      | RawUserRow
      | undefined;
    if (!target) {
      res.status(404).json({ error: 'Usuário ativo não encontrado.' });
      return;
    }

    const code = generateRecoveryCode();
    const salt = crypto.randomBytes(12).toString('hex');
    const codeHash = hashRecoveryCode(code, salt);
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

    db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0').run(target.id);
    db.prepare(
      `INSERT INTO password_resets (user_id, code_salt, code_hash, expires_at)
       VALUES (?, ?, ?, ?)`,
    ).run(target.id, salt, codeHash, expiresAt);

    const status = await dispatchEmailNotification({
      recipient: target.email,
      subject: '[NetPulse Local] Código de Recuperação de Senha (Emitido pelo Admin)',
      body: `Olá ${target.full_name},\n\nO administrador gerou um código de recuperação de senha para o login "${target.login_id}".\n\nCódigo de 6 dígitos: ${code}\nValidade: 15 minutos.`,
      category: 'recuperacao_senha',
    });

    res.json({
      message: `Código enviado para ${target.email} (${status === 'enviado_smtp' ? 'SMTP' : 'Caixa Local'}).`,
      delivery_status: status,
    });
  },
);

// ---------- NETWORK ASSETS ROUTES ----------

const NETWORK_ASSET_SELECT_SQL = `
  SELECT na.*,
         COALESCE(
           NULLIF(na.mac_address, ''),
           (SELECT inv.mac_address FROM inventory_assets inv
            WHERE inv.network_asset_id = na.id OR inv.ip_address = na.ip_address
            ORDER BY CASE WHEN inv.network_asset_id = na.id THEN 0 ELSE 1 END
            LIMIT 1)
         ) AS resolved_mac_address,
         g.nome AS grupo_nome,
         g.cor AS grupo_cor,
         g.icone AS grupo_icone
  FROM network_assets na
  LEFT JOIN grupos_ativos g ON g.id = na.grupo_id
`;

function queryNetworkAssetById(id: number): RawAssetRow | undefined {
  return db
    .prepare(`${NETWORK_ASSET_SELECT_SQL} WHERE na.id = ?`)
    .get(id) as RawAssetRow | undefined;
}

function queryNetworkAssets(grupoFilter?: string): RawAssetRow[] {
  if (grupoFilter === 'sem_grupo' || grupoFilter === 'none') {
    return db
      .prepare(`${NETWORK_ASSET_SELECT_SQL} WHERE na.grupo_id IS NULL ORDER BY na.id ASC`)
      .all() as RawAssetRow[];
  }
  if (grupoFilter && grupoFilter !== 'todos') {
    const id = Number(grupoFilter);
    if (Number.isInteger(id) && id > 0) {
      return db
        .prepare(`${NETWORK_ASSET_SELECT_SQL} WHERE na.grupo_id = ? ORDER BY na.id ASC`)
        .all(id) as RawAssetRow[];
    }
  }
  return db.prepare(`${NETWORK_ASSET_SELECT_SQL} ORDER BY na.id ASC`).all() as RawAssetRow[];
}

function parseOptionalMac(raw: unknown): { value: string | null; error?: string } {
  if (raw === undefined || raw === null) return { value: null };
  const trimmed = String(raw).trim();
  if (!trimmed) return { value: null };
  const normalized = normalizeMacAddress(trimmed);
  if (!normalized) {
    return { value: null, error: 'Endereço MAC inválido (formato esperado: AA:BB:CC:DD:EE:FF).' };
  }
  return { value: normalized };
}

function parseOptionalGroupId(raw: unknown): { value: number | null; error?: string } {
  if (raw === undefined || raw === null || raw === '' || raw === 'sem_grupo') {
    return { value: null };
  }
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { value: null, error: 'ID do grupo de ativos inválido.' };
  }
  if (!groupExists(id)) {
    return { value: null, error: 'Grupo de ativos selecionado não encontrado.' };
  }
  return { value: id };
}

app.get('/api/assets', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const grupoFilter = typeof req.query.grupo_id === 'string' ? req.query.grupo_id : undefined;
  const rows = queryNetworkAssets(grupoFilter);
  res.json({ assets: rows.map((r) => enrichAssetWithRuntime(mapAssetRow(r))) });
});

app.post(
  '/api/assets',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const err = validateAssetInput({
      name: String(body.name ?? ''),
      asset_type: String(body.asset_type ?? ''),
      ip_address: String(body.ip_address ?? ''),
      location: String(body.location ?? ''),
      alert_mode: String(body.alert_mode ?? ''),
      alert_email: String(body.alert_email ?? ''),
      check_interval_sec: Number(body.check_interval_sec ?? 5),
      cpu_threshold: Number(body.cpu_threshold ?? 85),
      temp_threshold: Number(body.temp_threshold ?? 75),
      ping_threshold_ms: Number(body.ping_threshold_ms ?? 120),
    });
    if (err) {
      res.status(400).json({ error: err });
      return;
    }

    const parsedGroup = parseOptionalGroupId(body.grupo_id);
    if (parsedGroup.error) {
      res.status(400).json({ error: parsedGroup.error });
      return;
    }

    const parsedMac = parseOptionalMac(body.mac_address);
    if (parsedMac.error) {
      res.status(400).json({ error: parsedMac.error });
      return;
    }

    const assetType = String(body.asset_type);
    const snmpEnabled = Boolean(body.snmp_enabled) ? 1 : 0;
    const snmpVersion = body.snmp_version === '1' ? '1' : '2c';
    const snmpCommunityPlain = String(body.snmp_community ?? 'public').trim() || 'public';
    const snmpCommunityEnc = encryptSecret(snmpCommunityPlain);
    const rawSnmpPort = Number(body.snmp_port ?? 161);
    const snmpPort =
      Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535
        ? rawSnmpPort
        : 161;

    const info = db
      .prepare(
        `INSERT INTO network_assets (
           asset_uid, name, asset_type, ip_address, mac_address, location, alert_mode, alert_email,
           check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
           monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
           temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at,
           grupo_id, snmp_enabled, snmp_version, snmp_community, snmp_community_enc, snmp_port
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'offline', NULL, NULL, NULL, NULL, NULL, NULL, 100, NULL, ?, ?, ?, '', ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        String(body.name).trim(),
        assetType,
        String(body.ip_address).trim(),
        parsedMac.value,
        String(body.location).trim(),
        String(body.alert_mode),
        isValidEmail(String(body.alert_email ?? '')) ? String(body.alert_email).trim() : '',
        Math.round(Number(body.check_interval_sec ?? 5)),
        Math.min(100, Math.max(30, Math.round(Number(body.cpu_threshold ?? 85)))),
        Math.min(105, Math.max(40, Math.round(Number(body.temp_threshold ?? 75)))),
        Math.min(2000, Math.max(10, Math.round(Number(body.ping_threshold_ms ?? 120)))),
        parsedGroup.value,
        snmpEnabled,
        snmpVersion,
        snmpCommunityEnc,
        snmpPort,
      );

    const newId = Number(info.lastInsertRowid);
    await probeAssetImmediate(newId, { suppressAlerts: true });

    const createdRow = queryNetworkAssetById(newId)!;
    const createdAsset = enrichAssetWithRuntime(mapAssetRow(createdRow));

    recordAuditLog({
      context: extractAuditContext(req),
      entidade: 'Ativo',
      entidade_id: newId,
      acao: 'CREATE',
      dados_anteriores: null,
      dados_novos: {
        id: createdAsset.id,
        nome: createdAsset.name,
        ip_address: createdAsset.ip_address,
        mac_address: createdAsset.mac_address ?? null,
        asset_type: createdAsset.asset_type,
        localizacao: createdAsset.location,
        grupo_id: createdAsset.grupo_id ?? null,
        grupo_nome: createdAsset.grupo?.nome ?? null,
        monitoring_enabled: createdAsset.monitoring_enabled,
        snmp_enabled: createdAsset.snmp_enabled,
        snmp_version: createdAsset.snmp_version,
        snmp_port: createdAsset.snmp_port,
        snmp_community: createdAsset.snmp_enabled ? '********' : null,
      },
    });

    try {
      enqueueFullAssetsSnapshot();
    } catch {
      // ignore
    }

    res.status(201).json({ asset: createdAsset });
  },
);

app.put(
  '/api/assets/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assetId = Number(req.params.id);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      res.status(400).json({ error: 'ID de ativo inválido.' });
      return;
    }
    const existingRow = queryNetworkAssetById(assetId);
    if (!existingRow) {
      res.status(404).json({ error: 'Ativo de rede não encontrado.' });
      return;
    }
    const existingAsset = mapAssetRow(existingRow);

    const body = req.body ?? {};
    const merged = {
      name: String(body.name ?? existingRow.name),
      asset_type: String(body.asset_type ?? existingRow.asset_type),
      ip_address: String(body.ip_address ?? existingRow.ip_address),
      location: String(body.location ?? existingRow.location),
      alert_mode: String(body.alert_mode ?? existingRow.alert_mode),
      alert_email: String(body.alert_email ?? existingRow.alert_email),
      check_interval_sec: Number(body.check_interval_sec ?? existingRow.check_interval_sec),
      cpu_threshold: Number(body.cpu_threshold ?? existingRow.cpu_threshold),
      temp_threshold: Number(body.temp_threshold ?? existingRow.temp_threshold),
      ping_threshold_ms: Number(body.ping_threshold_ms ?? existingRow.ping_threshold_ms),
    };

    const err = validateAssetInput(merged);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }

    let nextGrupoId = existingRow.grupo_id ?? null;
    if (body.grupo_id !== undefined) {
      const parsedGroup = parseOptionalGroupId(body.grupo_id);
      if (parsedGroup.error) {
        res.status(400).json({ error: parsedGroup.error });
        return;
      }
      nextGrupoId = parsedGroup.value;
    }

    let nextMac = existingRow.mac_address ?? existingRow.resolved_mac_address ?? null;
    if (body.mac_address !== undefined) {
      const parsedMac = parseOptionalMac(body.mac_address);
      if (parsedMac.error) {
        res.status(400).json({ error: parsedMac.error });
        return;
      }
      nextMac = parsedMac.value;
    }

    const nextMonitoring =
      typeof body.monitoring_enabled === 'boolean'
        ? body.monitoring_enabled
          ? 1
          : 0
        : existingRow.monitoring_enabled;

    const isPeripheral = merged.asset_type === 'periferico';
    const ipChanged = merged.ip_address.trim() !== existingRow.ip_address.trim();

    const nextSnmpEnabled =
      typeof body.snmp_enabled === 'boolean'
        ? body.snmp_enabled
          ? 1
          : 0
        : existingRow.snmp_enabled ?? 0;
    const nextSnmpVersion =
      body.snmp_version !== undefined
        ? body.snmp_version === '1'
          ? '1'
          : '2c'
        : existingRow.snmp_version === '1'
          ? '1'
          : '2c';
    const existingSnmpCommunityPlain = resolveAssetSnmpCommunity(existingRow);
    const providedCommunity =
      typeof body.snmp_community === 'string' ? body.snmp_community.trim() : '';
    const nextSnmpCommunityPlain = providedCommunity || existingSnmpCommunityPlain || 'public';
    const nextSnmpCommunityEnc = encryptSecret(nextSnmpCommunityPlain);
    const rawSnmpPort =
      body.snmp_port !== undefined ? Number(body.snmp_port) : Number(existingRow.snmp_port ?? 161);
    const nextSnmpPort =
      Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535
        ? rawSnmpPort
        : 161;

    const snmpChanged =
      nextSnmpEnabled !== (existingRow.snmp_enabled ?? 0) ||
      nextSnmpVersion !== (existingRow.snmp_version ?? '2c') ||
      nextSnmpCommunityPlain !== existingSnmpCommunityPlain ||
      nextSnmpPort !== Number(existingRow.snmp_port ?? 161);

    db.prepare(
      `UPDATE network_assets
       SET name = ?, asset_type = ?, ip_address = ?, mac_address = ?, location = ?, alert_mode = ?,
           alert_email = ?, check_interval_sec = ?, cpu_threshold = ?, temp_threshold = ?,
           ping_threshold_ms = ?, monitoring_enabled = ?, grupo_id = ?,
           snmp_enabled = ?, snmp_version = ?, snmp_community = '', snmp_community_enc = ?, snmp_port = ?,
           cpu_usage = CASE WHEN ? = 1 THEN NULL ELSE cpu_usage END,
           memory_usage = CASE WHEN ? = 1 THEN NULL ELSE memory_usage END,
           temperature_c = CASE WHEN ? = 1 THEN NULL ELSE temperature_c END,
           network_rx_mbps = CASE WHEN ? = 1 THEN NULL ELSE network_rx_mbps END,
           network_tx_mbps = CASE WHEN ? = 1 THEN NULL ELSE network_tx_mbps END
       WHERE id = ?`,
    ).run(
      merged.name.trim(),
      merged.asset_type,
      merged.ip_address.trim(),
      nextMac,
      merged.location.trim(),
      merged.alert_mode,
      isValidEmail(merged.alert_email) ? merged.alert_email.trim() : '',
      Math.round(merged.check_interval_sec),
      Math.min(100, Math.max(30, Math.round(merged.cpu_threshold))),
      Math.min(105, Math.max(40, Math.round(merged.temp_threshold))),
      Math.min(2000, Math.max(10, Math.round(merged.ping_threshold_ms))),
      nextMonitoring,
      nextGrupoId,
      nextSnmpEnabled,
      nextSnmpVersion,
      nextSnmpCommunityEnc,
      nextSnmpPort,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      assetId,
    );

    // Sincroniza nome, IP, localização, grupo e status de monitoramento caso exista vínculo em inventory_assets
    db.prepare(
      `UPDATE inventory_assets
       SET nome = ?, ip_address = ?, localizacao = ?, asset_type = ?, grupo_id = ?,
           status_monitoramento = ?, updated_at = ?
       WHERE network_asset_id = ?`,
    ).run(
      merged.name.trim(),
      merged.ip_address.trim(),
      merged.location.trim(),
      merged.asset_type,
      nextGrupoId,
      nextMonitoring,
      new Date().toISOString(),
      assetId,
    );

    if (ipChanged || snmpChanged) {
      if (ipChanged) clearAssetRuntime(assetId);
      await probeAssetImmediate(assetId, { suppressAlerts: true });
    }

    const updatedRow = queryNetworkAssetById(assetId)!;
    const updatedAsset = enrichAssetWithRuntime(mapAssetRow(updatedRow));

    recordAuditLog({
      context: extractAuditContext(req),
      entidade: 'Ativo',
      entidade_id: assetId,
      acao: 'UPDATE',
      dados_anteriores: {
        id: existingAsset.id,
        nome: existingAsset.name,
        ip_address: existingAsset.ip_address,
        mac_address: existingAsset.mac_address ?? null,
        asset_type: existingAsset.asset_type,
        localizacao: existingAsset.location,
        grupo_id: existingAsset.grupo_id ?? null,
        grupo_nome: existingAsset.grupo?.nome ?? null,
        monitoring_enabled: existingAsset.monitoring_enabled,
        snmp_enabled: existingAsset.snmp_enabled,
        snmp_version: existingAsset.snmp_version,
        snmp_port: existingAsset.snmp_port,
        snmp_community: existingAsset.snmp_enabled ? '********' : null,
      },
      dados_novos: {
        id: updatedAsset.id,
        nome: updatedAsset.name,
        ip_address: updatedAsset.ip_address,
        mac_address: updatedAsset.mac_address ?? null,
        asset_type: updatedAsset.asset_type,
        localizacao: updatedAsset.location,
        grupo_id: updatedAsset.grupo_id ?? null,
        grupo_nome: updatedAsset.grupo?.nome ?? null,
        monitoring_enabled: updatedAsset.monitoring_enabled,
        snmp_enabled: updatedAsset.snmp_enabled,
        snmp_version: updatedAsset.snmp_version,
        snmp_port: updatedAsset.snmp_port,
        snmp_community: updatedAsset.snmp_enabled ? '********' : null,
      },
    });

    try {
      enqueueFullAssetsSnapshot();
    } catch {
      // ignore
    }

    res.json({ asset: updatedAsset });
  },
);

app.delete(
  '/api/assets/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  (req: AuthenticatedRequest, res: Response) => {
    const assetId = Number(req.params.id);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      res.status(400).json({ error: 'ID de ativo inválido.' });
      return;
    }
    const existingRow = queryNetworkAssetById(assetId);
    if (!existingRow) {
      res.status(404).json({ error: 'Ativo de rede não encontrado.' });
      return;
    }
    const existingAsset = mapAssetRow(existingRow);

    db.prepare('DELETE FROM network_assets WHERE id = ?').run(assetId);
    clearAssetRuntime(assetId);

    recordAuditLog({
      context: extractAuditContext(req),
      entidade: 'Ativo',
      entidade_id: assetId,
      acao: 'DELETE',
      dados_anteriores: {
        id: existingAsset.id,
        nome: existingAsset.name,
        ip_address: existingAsset.ip_address,
        asset_type: existingAsset.asset_type,
        localizacao: existingAsset.location,
        grupo_id: existingAsset.grupo_id ?? null,
        grupo_nome: existingAsset.grupo?.nome ?? null,
      },
      dados_novos: null,
    });

    try {
      enqueueFullAssetsSnapshot();
    } catch {
      // ignore
    }

    res.json({ deleted: true });
  },
);

// ---------- MONITORING & TELEMETRY ROUTES ----------

app.post(
  '/api/snmp/test',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const host = String(body.ip_address ?? '').trim();
    if (!isValidIpOrHost(host)) {
      res.status(400).json({ ok: false, error: 'Informe um endereço IP ou hostname válido.' });
      return;
    }

    const version = body.snmp_version === '1' ? '1' : '2c';
    let community = typeof body.snmp_community === 'string' ? body.snmp_community.trim() : '';
    if (!community && body.asset_id) {
      const existingAssetRow = db
        .prepare('SELECT snmp_community, snmp_community_enc FROM network_assets WHERE id = ?')
        .get(Number(body.asset_id)) as RawAssetRow | undefined;
      if (existingAssetRow) {
        community = resolveAssetSnmpCommunity(existingAssetRow);
      }
    }
    if (!community) community = 'public';
    const rawPort = Number(body.snmp_port ?? 161);
    const port =
      Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 161;

    const result = await collectSnmpTelemetry(null, {
      host,
      port,
      community,
      version,
    });

    if (!result.ok) {
      res.status(502).json({
        ok: false,
        error: result.error ?? 'Falha ao consultar o dispositivo via SNMP.',
      });
      return;
    }

    res.json({
      ok: true,
      sys_name: result.sysName,
      sys_descr: result.sysDescr,
      uptime_sec: result.uptimeSec,
      cpu_usage: result.cpuUsage,
      memory_usage: result.memoryUsage,
      temperature_c: result.temperatureC,
      network_rx_mbps: result.networkRxMbps,
      network_tx_mbps: result.networkTxMbps,
    });
  },
);

function buildMonitoringSnapshot(grupoFilter?: string) {
  const rows = queryNetworkAssets(grupoFilter);
  const assets = rows.map((r) => enrichAssetWithRuntime(mapAssetRow(r)));
  const summary = {
    total: assets.length,
    online: assets.filter((a) => a.status === 'online').length,
    alerta: assets.filter((a) => a.status === 'alerta').length,
    offline: assets.filter((a) => a.status === 'offline').length,
    servidores: assets.filter((a) => a.asset_type === 'servidor').length,
    switches: assets.filter((a) => a.asset_type === 'switch').length,
    perifericos: assets.filter((a) => a.asset_type === 'periferico').length,
  };
  const hostHw = getCachedHostHardwareSnapshot();

  return {
    assets,
    activeAlerts: getActiveScreenAlerts(),
    engineRunning: isEngineRunning(),
    serverTime: new Date().toISOString(),
    hostStorage: hostHw?.storage ?? [],
    hostStorageHostname: hostHw?.hostname,
    summary,
  };
}

app.get('/api/monitoring/snapshot', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const grupoFilter = typeof req.query.grupo_id === 'string' ? req.query.grupo_id : undefined;
  res.json(buildMonitoringSnapshot(grupoFilter));
});

app.post(
  '/api/monitoring/check-all',
  requireAuth,
  async (_req: AuthenticatedRequest, res: Response) => {
    await probeAllAssetsNow();
    res.json(buildMonitoringSnapshot());
  },
);

app.post('/api/telemetry/ingest', async (req: Request, res: Response) => {
  const requiredKey = process.env.TELEMETRY_API_KEY?.trim();
  if (requiredKey) {
    const provided = String(req.headers['x-telemetry-key'] ?? '').trim();
    if (!provided || !safeCompareStrings(provided, requiredKey)) {
      res.status(401).json({ error: 'Chave de telemetria inválida.' });
      return;
    }
  }

  const body = req.body ?? {};
  const remoteIpRaw = req.socket.remoteAddress ?? '';
  const inferredIp = remoteIpRaw.replace(/^::ffff:/, '');
  const targetIp = typeof body.ip_address === 'string' && body.ip_address.trim()
    ? body.ip_address.trim()
    : inferredIp;

  const updated = await ingestRemoteTelemetry({
    asset_id: body.asset_id !== undefined ? Number(body.asset_id) : undefined,
    ip_address: targetIp,
    cpu_usage: body.cpu_usage,
    memory_usage: body.memory_usage,
    temperature_c: body.temperature_c,
    network_rx_mbps: body.network_rx_mbps,
    network_tx_mbps: body.network_tx_mbps,
    disk_usage_pct: body.disk_usage_pct,
    disk_used_gb: body.disk_used_gb,
    disk_total_gb: body.disk_total_gb,
    disk_temperature_c: body.disk_temperature_c,
  });

  if (!updated) {
    res.status(404).json({
      error: `Nenhum ativo cadastrado encontrado para o IP ${targetIp}. Cadastre este IP no NetPulse primeiro.`,
    });
    return;
  }

  res.json({ ok: true, asset: updated });
});

app.get('/api/monitoring/assets/:id/history', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const assetId = Number(req.params.id);
  if (!Number.isInteger(assetId) || assetId <= 0) {
    res.status(400).json({ error: 'ID de ativo inválido.' });
    return;
  }
  const row = db.prepare('SELECT * FROM network_assets WHERE id = ?').get(assetId) as
    | RawAssetRow
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Ativo não encontrado.' });
    return;
  }
  const logs = db
    .prepare('SELECT * FROM incident_logs WHERE asset_id = ? ORDER BY id DESC LIMIT 25')
    .all(assetId) as RawIncidentRow[];

  res.json({
    asset: enrichAssetWithRuntime(mapAssetRow(row)),
    history: getAssetHistory(assetId),
    logs: logs.map(mapIncidentRow),
  });
});

app.post(
  '/api/monitoring/engine',
  requireAuth,
  requireRoles('admin', 'operador'),
  (req: AuthenticatedRequest, res: Response) => {
    const running = Boolean(req.body?.running);
    res.json({ engineRunning: setEngineRunning(running) });
  },
);

app.post(
  '/api/assets/:id/ping',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const assetId = Number(req.params.id);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      res.status(400).json({ error: 'ID de ativo inválido.' });
      return;
    }
    const updated = await triggerManualPing(assetId);
    if (!updated) {
      res.status(404).json({ error: 'Ativo não encontrado.' });
      return;
    }
    res.json({ asset: updated });
  },
);

app.post(
  '/api/assets/:id/simulate-fault',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assetId = Number(req.params.id);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      res.status(400).json({ error: 'ID de ativo inválido.' });
      return;
    }
    const forceOffline = Boolean(req.body?.offline);
    const updated = await toggleSimulatedFault(assetId, forceOffline);
    if (!updated) {
      res.status(404).json({ error: 'Ativo não encontrado.' });
      return;
    }
    res.json({ asset: updated });
  },
);

app.delete(
  '/api/monitoring/alerts/:assetId',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const assetId = Number(req.params.assetId);
    if (Number.isInteger(assetId) && assetId > 0) {
      dismissScreenAlert(assetId);
    }
    res.json({ dismissed: true });
  },
);

// ---------- LOGS, EMAIL OUTBOX & PYTHON EXPORT ----------

app.get('/api/logs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const assetType = String(req.query.assetType ?? 'todos');
  const eventType = String(req.query.eventType ?? 'todos');

  const conditions: string[] = [];
  const params: Array<string> = [];

  if (['servidor', 'switch', 'periferico'].includes(assetType)) {
    conditions.push('asset_type = ?');
    params.push(assetType);
  }
  if (['ping_loss', 'recovery', 'threshold_alert', 'manual_test'].includes(eventType)) {
    conditions.push('event_type = ?');
    params.push(eventType);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM incident_logs ${whereClause} ORDER BY id DESC LIMIT 200`)
    .all(...params) as RawIncidentRow[];

  res.json({ logs: rows.map(mapIncidentRow) });
});

app.get(
  '/api/emails',
  requireAuth,
  requireRoles('admin', 'operador'),
  (req: AuthenticatedRequest, res: Response) => {
    const includeRecovery = req.authUser?.role === 'admin';
    res.json({
      emails: listAllEmailOutbox(includeRecovery),
      smtpConfigured: isSmtpConfigured(),
      smtpSettings: getPublicSmtpSettings(),
    });
  },
);

app.post(
  '/api/emails/:id/resend',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const emailId = Number(req.params.id);
    if (!Number.isInteger(emailId) || emailId <= 0) {
      res.status(400).json({ error: 'ID de e-mail inválido.' });
      return;
    }
    const result = await retryOutboxEmail(emailId);
    if (!result.item) {
      res.status(404).json({ error: result.error ?? 'E-mail não encontrado.' });
      return;
    }
    if (!result.ok) {
      res.status(502).json({
        ok: false,
        item: result.item,
        error: result.error ?? 'Falha ao reenviar e-mail via SMTP.',
      });
      return;
    }
    res.json({
      ok: true,
      item: result.item,
      message: 'E-mail reenviado com sucesso via SMTP.',
    });
  },
);

app.get(
  '/api/settings/smtp',
  requireAuth,
  requireRoles('admin', 'operador'),
  (_req: AuthenticatedRequest, res: Response) => {
    res.json({ settings: getPublicSmtpSettings() });
  },
);

app.put(
  '/api/settings/smtp',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const current = getPublicSmtpSettings();
    const payload = {
      enabled: Boolean(body.enabled),
      host: String(body.host ?? ''),
      port: Number(body.port ?? 587),
      secure: body.secure !== undefined ? Boolean(body.secure) : undefined,
      seguranca:
        body.seguranca !== undefined
          ? normalizeSmtpSecurity(String(body.seguranca))
          : undefined,
      user: String(body.user ?? ''),
      pass: typeof body.pass === 'string' ? body.pass : undefined,
      clear_pass: Boolean(body.clear_pass),
      remetente_nome:
        body.remetente_nome !== undefined ? String(body.remetente_nome) : undefined,
      from_email: String(body.from_email ?? ''),
      reject_unauthorized:
        body.reject_unauthorized === undefined ? true : Boolean(body.reject_unauthorized),
    };

    const err = validateSmtpPayload(payload, current.has_pass);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }

    const updated = updateSmtpSettings(payload, extractAuditContext(req));
    res.json({
      settings: updated,
      message: updated.configured
        ? 'Configuração SMTP salva e ativa para envio real de e-mails.'
        : 'Configuração SMTP salva (envio externo desativado ou incompleto).',
    });
  },
);

// ---------- CONFIGURAÇÕES DO SISTEMA — SERVIDOR SMTP ----------

app.get(
  '/api/configuracoes/smtp',
  requireAuth,
  requireRoles('admin', 'operador'),
  (_req: AuthenticatedRequest, res: Response) => {
    const pub = getPublicSmtpSettings();
    res.json({
      ...toSystemSmtpConfigResponse(pub),
      settings: pub,
    });
  },
);

app.put(
  '/api/configuracoes/smtp',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const current = getPublicSmtpSettings();
    const rawSecurity = body.seguranca !== undefined ? String(body.seguranca) : undefined;
    const seguranca = normalizeSmtpSecurity(
      rawSecurity,
      body.secure !== undefined ? Boolean(body.secure) : current.secure,
    );

    const payload = {
      enabled: body.ativo !== undefined ? Boolean(body.ativo) : Boolean(body.enabled),
      host: String(body.host ?? ''),
      port: Number(body.porta ?? body.port ?? 587),
      secure: seguranca === 'SSL',
      seguranca,
      user: String(body.usuario ?? body.user ?? ''),
      pass:
        typeof body.senha === 'string'
          ? body.senha
          : typeof body.pass === 'string'
            ? body.pass
            : undefined,
      clear_pass: Boolean(body.limpar_senha ?? body.clear_pass),
      remetente_nome:
        body.remetente_nome !== undefined ? String(body.remetente_nome) : current.remetente_nome,
      from_email: String(body.remetente_email ?? body.from_email ?? ''),
      reject_unauthorized:
        body.reject_unauthorized === undefined ? true : Boolean(body.reject_unauthorized),
    };

    const err = validateSmtpPayload(payload, current.has_pass);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }

    const updated = updateSmtpSettings(payload, extractAuditContext(req));
    res.json({
      ...toSystemSmtpConfigResponse(updated),
      settings: updated,
      message: updated.configured
        ? 'Configurações SMTP salvas com sucesso! Senha armazenada de forma criptografada.'
        : 'Configurações SMTP salvas (envio de e-mails desativado ou aguardando preenchimento completo).',
    });
  },
);

app.post(
  '/api/configuracoes/smtp/testar',
  requireAuth,
  requireRoles('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const emailDestino = String(body.email_destino ?? body.recipient ?? '').trim();
    if (!isValidEmail(emailDestino)) {
      res.status(400).json({
        ok: false,
        error: 'Informe um endereço de e-mail de destino válido para o teste.',
      });
      return;
    }

    const hasInlineForm =
      body.host !== undefined ||
      body.porta !== undefined ||
      body.seguranca !== undefined ||
      body.usuario !== undefined ||
      body.senha !== undefined ||
      body.remetente_email !== undefined ||
      body.remetente_nome !== undefined;

    const override = hasInlineForm
      ? {
          enabled: true,
          host: body.host !== undefined ? String(body.host) : undefined,
          port: body.porta !== undefined ? Number(body.porta) : undefined,
          seguranca:
            body.seguranca !== undefined
              ? normalizeSmtpSecurity(String(body.seguranca))
              : undefined,
          user: body.usuario !== undefined ? String(body.usuario) : undefined,
          pass: typeof body.senha === 'string' ? body.senha : undefined,
          clear_pass: Boolean(body.limpar_senha),
          remetente_nome:
            body.remetente_nome !== undefined ? String(body.remetente_nome) : undefined,
          from_email:
            body.remetente_email !== undefined ? String(body.remetente_email) : undefined,
          reject_unauthorized:
            body.reject_unauthorized !== undefined ? Boolean(body.reject_unauthorized) : undefined,
        }
      : undefined;

    const result = await sendTestEmail(emailDestino, override);
    if (!result.ok) {
      res.status(502).json({
        ok: false,
        delivery_status: result.delivery_status,
        outbox_id: result.outbox_id,
        host: result.host,
        porta: result.porta,
        sent_at: result.sent_at,
        error: result.error ?? 'Falha ao enviar e-mail de teste via servidor SMTP.',
      });
      return;
    }

    res.status(200).json({
      ok: true,
      delivery_status: result.delivery_status,
      outbox_id: result.outbox_id,
      host: result.host,
      porta: result.porta,
      sent_at: result.sent_at,
      message: `E-mail de teste enviado com sucesso para ${emailDestino}. Verifique sua caixa de entrada ou spam.`,
    });
  },
);

app.post(
  '/api/settings/smtp/verify',
  requireAuth,
  requireRoles('admin'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body && Object.keys(req.body).length > 0 ? req.body : undefined;
    const override = body
      ? {
          enabled: true,
          host: body.host !== undefined ? String(body.host) : undefined,
          port: body.port !== undefined ? Number(body.port) : undefined,
          secure: body.secure !== undefined ? Boolean(body.secure) : undefined,
          user: body.user !== undefined ? String(body.user) : undefined,
          pass: typeof body.pass === 'string' ? body.pass : undefined,
          clear_pass: Boolean(body.clear_pass),
          from_email: body.from_email !== undefined ? String(body.from_email) : undefined,
          reject_unauthorized:
            body.reject_unauthorized !== undefined ? Boolean(body.reject_unauthorized) : undefined,
        }
      : undefined;

    const result = await verifySmtpConnection(override);
    if (!result.ok) {
      res.status(400).json({
        ok: false,
        error: result.error ?? 'Não foi possível validar a conexão SMTP.',
      });
      return;
    }
    res.json({
      ok: true,
      message: 'Conexão e autenticação SMTP validadas com sucesso!',
    });
  },
);

app.post(
  '/api/settings/smtp/test',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const recipient = String(req.body?.recipient ?? '').trim();
    if (!isValidEmail(recipient)) {
      res.status(400).json({ error: 'Informe um e-mail de destino válido para o teste.' });
      return;
    }

    const bodySettings = req.body?.settings;
    const override =
      bodySettings && typeof bodySettings === 'object' && req.authUser?.role === 'admin'
        ? {
            enabled: true,
            host: bodySettings.host !== undefined ? String(bodySettings.host) : undefined,
            port: bodySettings.port !== undefined ? Number(bodySettings.port) : undefined,
            secure: bodySettings.secure !== undefined ? Boolean(bodySettings.secure) : undefined,
            user: bodySettings.user !== undefined ? String(bodySettings.user) : undefined,
            pass: typeof bodySettings.pass === 'string' ? bodySettings.pass : undefined,
            clear_pass: Boolean(bodySettings.clear_pass),
            from_email:
              bodySettings.from_email !== undefined ? String(bodySettings.from_email) : undefined,
            reject_unauthorized:
              bodySettings.reject_unauthorized !== undefined
                ? Boolean(bodySettings.reject_unauthorized)
                : undefined,
          }
        : undefined;

    const result = await sendTestEmail(recipient, override);
    if (!result.ok) {
      res.status(400).json({
        ok: false,
        delivery_status: result.delivery_status,
        error: result.error ?? 'Falha ao enviar e-mail de teste.',
      });
      return;
    }

    res.json({
      ok: true,
      delivery_status: result.delivery_status,
      message: `E-mail de teste enviado com sucesso para ${recipient}!`,
    });
  },
);

app.get('/api/export/python-agent', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  const rows = db.prepare('SELECT * FROM network_assets ORDER BY id ASC').all() as RawAssetRow[];
  const script = buildPythonLocalScript(rows.map(mapAssetRow));
  res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="netpulse_local.py"');
  res.send(script);
});

// ---------- ARP DISCOVERY & INVENTORY ROUTES ----------

app.get('/api/discovery/subnets', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json(detectLocalSubnets());
});

app.get('/api/discovery/last', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json({ result: getLastArpScanResult() });
});

app.post(
  '/api/discovery/scan',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const subnet = typeof req.body?.subnet === 'string' ? req.body.subnet : undefined;
      const result = await runArpDiscoveryScan(subnet);
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Falha ao executar varredura ARP na sub-rede.',
      });
    }
  },
);

const handleStopDiscovery = (_req: AuthenticatedRequest, res: Response) => {
  const status = stopActiveArpScan();
  res.json({
    ...status,
    result: getLastArpScanResult(),
  });
};

app.post(
  '/api/discovery/stop',
  requireAuth,
  requireRoles('admin', 'operador'),
  handleStopDiscovery,
);

app.post(
  '/api/arp-scan/parar',
  requireAuth,
  requireRoles('admin', 'operador'),
  handleStopDiscovery,
);

app.post(
  '/api/discovery/clear',
  requireAuth,
  requireRoles('admin', 'operador'),
  (_req: AuthenticatedRequest, res: Response) => {
    clearLastArpScanResult();
    res.json({ cleared: true });
  },
);

app.get('/api/inventory', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const grupoFilter = typeof req.query.grupo_id === 'string' ? req.query.grupo_id : undefined;
  res.json({ assets: listInventoryAssets(grupoFilter) });
});

app.post(
  '/api/inventory',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const result = await createInventoryAsset(
      {
        nome: String(body.nome ?? ''),
        ip_address: String(body.ip_address ?? ''),
        mac_address: String(body.mac_address ?? ''),
        fabricante: String(body.fabricante ?? ''),
        modelo: body.modelo !== undefined ? String(body.modelo) : '',
        localizacao: String(body.localizacao ?? ''),
        firmware: body.firmware !== undefined && body.firmware !== null ? String(body.firmware) : null,
        asset_type: body.asset_type,
        status_monitoramento: body.status_monitoramento !== false,
        grupo_id: body.grupo_id !== undefined ? body.grupo_id : null,
      },
      extractAuditContext(req),
    );
    if (result.error) {
      res.status(result.status ?? 400).json({ error: result.error });
      return;
    }
    res.status(201).json({ asset: result.asset });
  },
);

app.put(
  '/api/inventory/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de inventário inválido.' });
      return;
    }
    const body = req.body ?? {};
    const result = await updateInventoryAsset(
      id,
      {
        nome: body.nome !== undefined ? String(body.nome) : undefined,
        ip_address: body.ip_address !== undefined ? String(body.ip_address) : undefined,
        mac_address: body.mac_address !== undefined ? String(body.mac_address) : undefined,
        fabricante: body.fabricante !== undefined ? String(body.fabricante) : undefined,
        modelo: body.modelo !== undefined ? String(body.modelo) : undefined,
        localizacao: body.localizacao !== undefined ? String(body.localizacao) : undefined,
        firmware:
          body.firmware !== undefined
            ? body.firmware === null
              ? null
              : String(body.firmware)
            : undefined,
        asset_type: body.asset_type,
        status_monitoramento:
          body.status_monitoramento !== undefined ? Boolean(body.status_monitoramento) : undefined,
        grupo_id: body.grupo_id !== undefined ? body.grupo_id : undefined,
      },
      extractAuditContext(req),
    );
    if (result.error) {
      res.status(result.status ?? 400).json({ error: result.error });
      return;
    }
    res.json({ asset: result.asset });
  },
);

app.delete(
  '/api/inventory/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de inventário inválido.' });
      return;
    }
    const removeMonitoring = String(req.query.removeMonitoring ?? '') === 'true';
    const result = deleteInventoryAsset(id, removeMonitoring, extractAuditContext(req));
    if (!result.deleted) {
      res.status(result.status ?? 404).json({ error: result.error ?? 'Ativo não encontrado.' });
      return;
    }
    try {
      enqueueFullAssetsSnapshot();
    } catch {
      // ignore
    }

    res.json({ deleted: true });
  },
);

// ---------- ASSET GROUPS ROUTES ----------

app.get('/api/groups', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json({ groups: listAssetGroups() });
});

app.post(
  '/api/groups',
  requireAuth,
  requireRoles('admin', 'operador'),
  (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    const result = createAssetGroup(
      {
        nome: String(body.nome ?? ''),
        descricao: body.descricao !== undefined ? String(body.descricao) : '',
        cor: body.cor !== undefined ? String(body.cor) : '#0284c7',
        icone: body.icone !== undefined ? String(body.icone) : 'network',
      },
      extractAuditContext(req),
    );
    if (result.error) {
      res.status(result.status ?? 400).json({ error: result.error });
      return;
    }
    res.status(201).json({ group: result.group });
  },
);

const handleUpdateGroup = (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID do grupo inválido.' });
    return;
  }
  const body = req.body ?? {};
  const result = updateAssetGroup(
    id,
    {
      nome: body.nome !== undefined ? String(body.nome) : undefined,
      descricao: body.descricao !== undefined ? String(body.descricao) : undefined,
      cor: body.cor !== undefined ? String(body.cor) : undefined,
      icone: body.icone !== undefined ? String(body.icone) : undefined,
    },
    extractAuditContext(req),
  );
  if (result.error) {
    res.status(result.status ?? 400).json({ error: result.error });
    return;
  }
  res.json({ group: result.group });
};

app.put(
  '/api/groups/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  handleUpdateGroup,
);

app.patch(
  '/api/groups/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  handleUpdateGroup,
);

app.delete(
  '/api/groups/:id',
  requireAuth,
  requireRoles('admin', 'operador'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID do grupo inválido.' });
      return;
    }
    const result = deleteAssetGroup(id, extractAuditContext(req));
    if (!result.deleted) {
      res.status(result.status ?? 404).json({ error: result.error ?? 'Grupo não encontrado.' });
      return;
    }
    try {
      enqueueFullAssetsSnapshot();
    } catch {
      // ignore
    }

    res.json({ deleted: true });
  },
);

// ---------- AUDIT LOGS ROUTE (SOMENTE LEITURA / IMUTÁVEL) ----------

app.get('/api/audit', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const result = listAuditLogs({
    entidade: typeof req.query.entidade === 'string' ? req.query.entidade : undefined,
    acao: typeof req.query.acao === 'string' ? req.query.acao : undefined,
    startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
    endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    page: req.query.page ? Number(req.query.page) : 1,
    pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
  });
  res.json(result);
});

// ---------- NETPULSE CLOUD 2.0 & AGENT SYNC ROUTES ----------

function buildLocalSyncAssetsPayload(): Array<Record<string, unknown>> {
  const rows = db
    .prepare(
      `SELECT na.*,
              COALESCE(
                NULLIF(na.mac_address, ''),
                inv.mac_address
              ) AS resolved_mac_address,
              inv.fabricante AS inv_fabricante,
              inv.modelo AS inv_modelo,
              inv.firmware AS inv_firmware,
              g.nome AS grupo_nome,
              g.cor AS grupo_cor,
              g.icone AS grupo_icone
       FROM network_assets na
       LEFT JOIN inventory_assets inv ON inv.network_asset_id = na.id
       LEFT JOIN grupos_ativos g ON g.id = na.grupo_id
       ORDER BY na.id ASC`,
    )
    .all() as Array<
    RawAssetRow & {
      inv_fabricante?: string | null;
      inv_modelo?: string | null;
      inv_firmware?: string | null;
    }
  >;

  return rows.map((row) => {
    const asset = enrichAssetWithRuntime(mapAssetRow(row));
    // Nunca envia snmp_community nem senhas ao NetPulse Cloud
    return {
      asset_uid: asset.asset_uid || `local-${asset.id}`,
      mac_address: asset.mac_address ?? null,
      name: asset.name,
      asset_type: asset.asset_type,
      ip_address: asset.ip_address,
      location: asset.location,
      fabricante: row.inv_fabricante ?? '',
      modelo: row.inv_modelo ?? '',
      firmware: row.inv_firmware ?? null,
      grupo_nome: asset.grupo?.nome ?? null,
      grupo_cor: asset.grupo?.cor ?? null,
      grupo_icone: asset.grupo?.icone ?? null,
      status: asset.status,
      monitoring_enabled: asset.monitoring_enabled,
      last_ping_ms: asset.last_ping_ms,
      packet_loss_pct: asset.packet_loss_pct,
      cpu_usage: asset.cpu_usage,
      memory_usage: asset.memory_usage,
      temperature_c: asset.temperature_c,
      network_rx_mbps: asset.network_rx_mbps,
      network_tx_mbps: asset.network_tx_mbps,
      uptime_sec: asset.snmp_uptime_sec ?? null,
      snmp_status: asset.snmp_status ?? 'inativo',
      snmp_sys_descr: asset.snmp_sys_descr ?? null,
      telemetry_source: asset.telemetry_source ?? 'ping',
      last_checked_at: asset.last_checked_at,
    };
  });
}

if (LOCAL_MONITORING_ENABLED) {
  registerSyncSnapshotProvider(buildLocalSyncAssetsPayload);
  startCloudAgentWorker();
  app.use('/api/agent', createAgentRouter({ requireAuth, requireRoles }));

  app.get('/api/host/hardware', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    const snapshot = await collectHostHardwareSnapshot(false);
    res.json({
      snapshot,
      history: getHostHardwareHistory(),
    });
  });

  app.post(
    '/api/host/hardware/refresh',
    requireAuth,
    async (_req: AuthenticatedRequest, res: Response) => {
      const snapshot = await collectHostHardwareSnapshot(true);
      res.json({
        snapshot,
        history: getHostHardwareHistory(),
      });
    },
  );
}

if (CLOUD_ENABLED) {
  app.use('/api/cloud', createCloudRouter({ requireAuth, requireRoles }));
}

// ---------- VITE / STATIC FRONTEND ----------

async function startServer(): Promise<void> {
  const PORT = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.NETPULSE_DIST_DIR?.trim()
      ? path.resolve(process.env.NETPULSE_DIST_DIR.trim())
      : path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build dist/index.html não encontrado.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NetPulse Local rodando em http://0.0.0.0:${PORT}`);
  });
}

void startServer();
