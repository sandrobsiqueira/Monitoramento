import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import type { UserRecord, UserRole } from './src/types/models';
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
import {
  db,
  initDatabase,
  listAllEmailOutbox,
  listAssetFailureLogs,
  mapAssetRow,
  mapIncidentRow,
  mapUserRow,
  type RawAssetRow,
  type RawIncidentRow,
  type RawUserRow,
} from './src/server/db';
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
import {
  createScanFavorite,
  deleteScanFavorite,
  listScanFavorites,
  updateScanFavorite,
} from './src/server/scanFavoriteService';
import { collectSnmpTelemetry } from './src/server/snmpClient';
import {
  getMachineHardwareSnapshot,
  startMachineHardwareSampler,
} from './src/server/machineHardwareService';
import {
  extractRequestClientIp,
  getAppMode,
  getDefaultPortForMode,
  getSyntheticAgentUser,
  isAgentMode,
  isLoopbackOrPrivateLanIp,
} from './src/server/agentMode';
import {
  getAgentConfigAndStatus,
  saveAgentConfig,
  startAgentTelemetryForwarder,
  testAgentServerConnection,
} from './src/server/agentForwarder';
import { startLhmWatchdog } from './src/server/lhmWatchdog';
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
  createInventoryAsset,
  createInventoryAssetsBatch,
  deleteInventoryAsset,
  listInventoryAssets,
  updateInventoryAsset,
} from './src/server/inventoryService';
import {
  exportSystemBackup,
  restoreSystemBackup,
  validateSystemBackup,
} from './src/server/backupService';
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
  monitoringModeToAssetType,
  normalizeMacAddress,
  resolveMonitoringMode,
  validateAssetInput,
  validateUserInput,
} from './src/utils/validation';
import { summarizeAssetsByGroup } from './src/utils/painelNoc';

interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
}

initDatabase();
if (!isAgentMode()) {
  startMonitoringEngine();
}

const app = express();
app.disable('x-powered-by');
app.set('etag', false);
app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});
app.use('/api/sistema/backup', express.json({ limit: '25mb' }));
app.use(express.json({ limit: '2mb' }));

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

const SESSION_COOKIE_NAME = 'netpulse_session';
const SESSION_COOKIE_MAX_AGE_SEC = 12 * 60 * 60;

function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function setSessionCookie(res: Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}`,
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  );
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  // No modo cliente (NETPULSE_MODE=agent), autentica automaticamente requisições vindas de loopback ou LAN privada (RFC 1918)
  if (isAgentMode() && isLoopbackOrPrivateLanIp(extractRequestClientIp(req))) {
    req.authUser = getSyntheticAgentUser();
    next();
    return;
  }

  let token: string | null = null;
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    token = header.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
    }
  }

  if (!token) {
    res.status(401).json({ error: 'Autenticação necessária.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    clearSessionCookie(res);
    res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
    return;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE id = ? AND active = 1')
    .get(payload.uid) as RawUserRow | undefined;
  if (!row) {
    clearSessionCookie(res);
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

app.get('/api/auth/status', (req: Request, res: Response) => {
  const envPass = getConfiguredEnvAdminPasscode();
  const needsAdminSetup = !envPass && getAdminCount() === 0;
  const appMode = getAppMode();
  const autoAuthEligible =
    appMode === 'agent' && isLoopbackOrPrivateLanIp(extractRequestClientIp(req));
  res.json({
    needsAdminSetup: appMode === 'agent' ? false : needsAdminSetup,
    smtpConfigured: isSmtpConfigured(),
    appMode,
    autoAuthEligible,
    defaultPort: getDefaultPortForMode(),
  });
});

app.get('/api/auth/agent-session', (req: Request, res: Response) => {
  if (!isAgentMode()) {
    res.status(404).json({ error: 'Modo agente não está ativo neste servidor.' });
    return;
  }
  const clientIp = extractRequestClientIp(req);
  if (!isLoopbackOrPrivateLanIp(clientIp)) {
    res.status(403).json({
      error: 'Acesso automático do System Monitor permitido apenas para loopback ou LAN privada (RFC 1918).',
    });
    return;
  }
  const user = getSyntheticAgentUser();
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
    setSessionCookie(res, token);
    res.status(201).json({ token, user });
  } catch {
    res.status(409).json({
      error: 'Não foi possível concluir a configuração inicial do administrador.',
    });
  }
});

app.post('/api/auth/login', (req: Request, res: Response) => {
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
    setSessionCookie(res, token);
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
  setSessionCookie(res, token);
  res.json({ token, user });
});

app.post('/api/auth/logout', (_req: Request, res: Response) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.authUser });
});

app.post('/api/auth/forgot-password', async (req: Request, res: Response) => {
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
    const monitoringMode = resolveMonitoringMode({
      monitoring_mode: typeof body.monitoring_mode === 'string' ? body.monitoring_mode : undefined,
      snmp_enabled:
        typeof body.monitoring_mode === 'string'
          ? body.monitoring_mode === 'SNMP_PING'
          : Boolean(body.snmp_enabled),
      asset_type: typeof body.asset_type === 'string' ? body.asset_type : undefined,
    });
    const resolvedAssetType = monitoringModeToAssetType(monitoringMode, body.asset_type);

    const err = validateAssetInput({
      name: String(body.name ?? ''),
      asset_type: resolvedAssetType,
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

    const assetType = resolvedAssetType;
    const snmpEnabled = monitoringMode === 'SNMP_PING' ? 1 : 0;
    const snmpVersion = body.snmp_version === '1' ? '1' : '2c';
    const snmpCommunity = String(body.snmp_community ?? 'public').trim() || 'public';
    const rawSnmpPort = Number(body.snmp_port ?? 161);
    const snmpPort =
      Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535
        ? rawSnmpPort
        : 161;

    const info = db
      .prepare(
        `INSERT INTO network_assets (
           name, asset_type, monitoring_mode, ip_address, mac_address, location, alert_mode, alert_email,
           check_interval_sec, cpu_threshold, temp_threshold, ping_threshold_ms,
           monitoring_enabled, status, last_ping_ms, cpu_usage, memory_usage,
           temperature_c, network_rx_mbps, network_tx_mbps, packet_loss_pct, last_checked_at,
           grupo_id, snmp_enabled, snmp_version, snmp_community, snmp_port
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'offline', NULL, NULL, NULL, NULL, NULL, NULL, 100, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(body.name).trim(),
        assetType,
        monitoringMode,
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
        snmpCommunity,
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
        monitoring_mode: createdAsset.monitoring_mode,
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
    const nextMonitoringMode = resolveMonitoringMode({
      monitoring_mode:
        typeof body.monitoring_mode === 'string'
          ? body.monitoring_mode
          : existingAsset.monitoring_mode,
      snmp_enabled:
        typeof body.monitoring_mode === 'string'
          ? body.monitoring_mode === 'SNMP_PING'
          : typeof body.snmp_enabled === 'boolean'
            ? body.snmp_enabled
            : existingRow.snmp_enabled,
      asset_type: body.asset_type !== undefined ? String(body.asset_type) : existingRow.asset_type,
    });
    const nextAssetType = monitoringModeToAssetType(
      nextMonitoringMode,
      body.asset_type !== undefined ? String(body.asset_type) : existingRow.asset_type,
    );

    const merged = {
      name: String(body.name ?? existingRow.name),
      asset_type: nextAssetType,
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

    const isPeripheral = nextMonitoringMode === 'SOMENTE_PING';
    const ipChanged = merged.ip_address.trim() !== existingRow.ip_address.trim();

    const nextSnmpEnabled = nextMonitoringMode === 'SNMP_PING' ? 1 : 0;
    const nextSnmpVersion =
      body.snmp_version !== undefined
        ? body.snmp_version === '1'
          ? '1'
          : '2c'
        : existingRow.snmp_version === '1'
          ? '1'
          : '2c';
    const nextSnmpCommunity =
      body.snmp_community !== undefined
        ? String(body.snmp_community).trim() || 'public'
        : (existingRow.snmp_community ?? 'public');
    const rawSnmpPort =
      body.snmp_port !== undefined ? Number(body.snmp_port) : Number(existingRow.snmp_port ?? 161);
    const nextSnmpPort =
      Number.isInteger(rawSnmpPort) && rawSnmpPort >= 1 && rawSnmpPort <= 65535
        ? rawSnmpPort
        : 161;

    const modeOrSnmpChanged =
      nextMonitoringMode !== existingAsset.monitoring_mode ||
      nextSnmpEnabled !== (existingRow.snmp_enabled ?? 0) ||
      nextSnmpVersion !== (existingRow.snmp_version ?? '2c') ||
      nextSnmpCommunity !== (existingRow.snmp_community ?? 'public') ||
      nextSnmpPort !== Number(existingRow.snmp_port ?? 161);

    db.prepare(
      `UPDATE network_assets
       SET name = ?, asset_type = ?, monitoring_mode = ?, ip_address = ?, mac_address = ?, location = ?, alert_mode = ?,
           alert_email = ?, check_interval_sec = ?, cpu_threshold = ?, temp_threshold = ?,
           ping_threshold_ms = ?, monitoring_enabled = ?, grupo_id = ?,
           snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?,
           cpu_usage = CASE WHEN ? = 1 THEN NULL ELSE cpu_usage END,
           memory_usage = CASE WHEN ? = 1 THEN NULL ELSE memory_usage END,
           temperature_c = CASE WHEN ? = 1 THEN NULL ELSE temperature_c END,
           network_rx_mbps = CASE WHEN ? = 1 THEN NULL ELSE network_rx_mbps END,
           network_tx_mbps = CASE WHEN ? = 1 THEN NULL ELSE network_tx_mbps END
       WHERE id = ?`,
    ).run(
      merged.name.trim(),
      merged.asset_type,
      nextMonitoringMode,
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
      nextSnmpCommunity,
      nextSnmpPort,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      isPeripheral ? 1 : 0,
      assetId,
    );

    // Sincroniza nome, IP, localização, modo, SNMP, grupo e status de monitoramento caso exista vínculo em inventory_assets
    db.prepare(
      `UPDATE inventory_assets
       SET nome = ?, ip_address = ?, localizacao = ?, asset_type = ?, monitoring_mode = ?, grupo_id = ?,
           snmp_enabled = ?, snmp_version = ?, snmp_community = ?, snmp_port = ?,
           status_monitoramento = ?, updated_at = ?
       WHERE network_asset_id = ?`,
    ).run(
      merged.name.trim(),
      merged.ip_address.trim(),
      merged.location.trim(),
      merged.asset_type,
      nextMonitoringMode,
      nextGrupoId,
      nextSnmpEnabled,
      nextSnmpVersion,
      nextSnmpCommunity,
      nextSnmpPort,
      nextMonitoring,
      new Date().toISOString(),
      assetId,
    );

    if (ipChanged || modeOrSnmpChanged) {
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
        monitoring_mode: existingAsset.monitoring_mode,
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
        monitoring_mode: updatedAsset.monitoring_mode,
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
    const community = String(body.snmp_community ?? 'public').trim() || 'public';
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
      vendor: result.vendor,
      sys_name: result.sysName,
      sys_descr: result.sysDescr,
      sys_object_id: result.sysObjectId,
      sys_location: result.sysLocation,
      firmware: result.firmware,
      uptime_sec: result.uptimeSec,
      cpu_usage: result.cpuUsage,
      memory_usage: result.memoryUsage,
      temperature_c: result.temperatureC,
      network_rx_mbps: result.networkRxMbps,
      network_tx_mbps: result.networkTxMbps,
      disk_percent: result.diskPercent,
      disk_used_bytes: result.diskUsedBytes,
      disk_free_bytes: result.diskFreeBytes,
      disk_total_bytes: result.diskTotalBytes,
      disk_partitions: result.diskPartitions,
      active_interfaces: result.activeInterfaces,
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
    byGroup: summarizeAssetsByGroup(assets),
  };

  return {
    assets,
    activeAlerts: getActiveScreenAlerts(),
    engineRunning: isEngineRunning(),
    serverTime: new Date().toISOString(),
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
  requireRoles('admin', 'operador'),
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
    mac_address: typeof body.mac_address === 'string' ? body.mac_address.trim() : null,
    hostname: typeof body.hostname === 'string' ? body.hostname.trim() : null,
    cpu_usage: body.cpu_usage,
    memory_usage: body.memory_usage,
    temperature_c: body.temperature_c,
    network_rx_mbps: body.network_rx_mbps,
    network_tx_mbps: body.network_tx_mbps,
    disk_used_bytes: body.disk_used_bytes,
    disk_free_bytes: body.disk_free_bytes,
    disk_total_bytes: body.disk_total_bytes,
    disk_percent: body.disk_percent,
    disk_partitions: body.disk_partitions,
    telemetry_source_hw:
      typeof body.telemetry_source_hw === 'string' ? body.telemetry_source_hw : null,
    hardware_snapshot: body.hardware_snapshot,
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
  requireRoles('admin', 'operador'),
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
  requireRoles('admin', 'operador'),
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

app.get('/api/logs/falhas', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const result = listAssetFailureLogs({
    ativoId: req.query.ativo_id ? Number(req.query.ativo_id) : undefined,
    grupoId: typeof req.query.grupo_id === 'string' ? req.query.grupo_id : undefined,
    tipoMonitoramento:
      typeof req.query.tipo_monitoramento === 'string' ? req.query.tipo_monitoramento : undefined,
    tipoEvento: typeof req.query.tipo_evento === 'string' ? req.query.tipo_evento : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
    endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    page: req.query.page ? Number(req.query.page) : 1,
    pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
  });
  res.json(result);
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
      notificar_normalizacao:
        body.notificar_normalizacao === undefined
          ? current.notificar_normalizacao
          : Boolean(body.notificar_normalizacao),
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
      notificar_normalizacao:
        body.notificar_normalizacao === undefined
          ? current.notificar_normalizacao
          : Boolean(body.notificar_normalizacao),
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

app.get('/api/export/python-agent', requireAuth, requireRoles('admin', 'operador'), (_req: AuthenticatedRequest, res: Response) => {
  const rows = db.prepare('SELECT * FROM network_assets ORDER BY id ASC').all() as RawAssetRow[];
  const script = buildPythonLocalScript(rows.map(mapAssetRow));
  res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="netpulse_local.py"');
  res.send(script);
});

// ---------- ARP DISCOVERY & INVENTORY ROUTES ----------

app.get('/api/discovery/subnets', requireAuth, requireRoles('admin', 'operador'), (_req: AuthenticatedRequest, res: Response) => {
  res.json(detectLocalSubnets());
});

app.get('/api/discovery/last', requireAuth, requireRoles('admin', 'operador'), (_req: AuthenticatedRequest, res: Response) => {
  res.json({ result: getLastArpScanResult() });
});

app.post(
  '/api/discovery/scan',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body ?? {};
      const result = await runArpDiscoveryScan({
        modo: body.modo === 'faixa' ? 'faixa' : body.modo === 'cidr' ? 'cidr' : undefined,
        subnet: typeof body.subnet === 'string' ? body.subnet : undefined,
        cidr: typeof body.cidr === 'string' ? body.cidr : undefined,
        subrede: typeof body.subrede === 'string' ? body.subrede : undefined,
        mascara: typeof body.mascara === 'string' ? body.mascara : undefined,
        ip_inicial: typeof body.ip_inicial === 'string' ? body.ip_inicial : undefined,
        ip_final: typeof body.ip_final === 'string' ? body.ip_final : undefined,
        faixa: typeof body.faixa === 'string' ? body.faixa : undefined,
        velocidade:
          body.velocidade === 'leve' || body.velocidade === 'normal' || body.velocidade === 'turbo'
            ? body.velocidade
            : undefined,
        max_workers: body.max_workers !== undefined ? Number(body.max_workers) : undefined,
        coletar_banners: Boolean(body.coletar_banners),
      });
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Falha ao executar varredura ARP na rede.',
      });
    }
  },
);

// Endpoint SSE (text/event-stream) para streaming progressivo em tempo real da Varredura ARP
app.post(
  '/api/discovery/scan/stream',
  requireAuth,
  requireRoles('admin', 'operador'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body ?? {};
    req.setTimeout(0);
    res.setTimeout(0);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    // Em requisições POST, req 'close' dispara logo após ler o body JSON;
    // devemos monitorar res 'close' para detectar desconexão real do cliente.
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
      }
    });

    const keepAliveTimer = setInterval(() => {
      if (closed || res.writableEnded) return;
      try {
        res.write(': keepalive\n\n');
      } catch {
        closed = true;
      }
    }, 15_000);

    const sendSse = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        closed = true;
      }
    };

    try {
      const result = await runArpDiscoveryScan(
        {
          modo: body.modo === 'faixa' ? 'faixa' : body.modo === 'cidr' ? 'cidr' : undefined,
          subnet: typeof body.subnet === 'string' ? body.subnet : undefined,
          cidr: typeof body.cidr === 'string' ? body.cidr : undefined,
          subrede: typeof body.subrede === 'string' ? body.subrede : undefined,
          mascara: typeof body.mascara === 'string' ? body.mascara : undefined,
          ip_inicial: typeof body.ip_inicial === 'string' ? body.ip_inicial : undefined,
          ip_final: typeof body.ip_final === 'string' ? body.ip_final : undefined,
          faixa: typeof body.faixa === 'string' ? body.faixa : undefined,
          velocidade:
            body.velocidade === 'leve' || body.velocidade === 'normal' || body.velocidade === 'turbo'
              ? body.velocidade
              : undefined,
          max_workers: body.max_workers !== undefined ? Number(body.max_workers) : undefined,
          coletar_banners: Boolean(body.coletar_banners),
        },
        {
          onStart: (info) => sendSse('start', info),
          onDevice: (device) => sendSse('device', device),
          onProgress: (progress) => sendSse('progress', progress),
        },
      );
      sendSse('done', result);
    } catch (err: unknown) {
      sendSse('error', {
        error: err instanceof Error ? err.message : 'Falha ao executar varredura ARP na rede.',
      });
    } finally {
      clearInterval(keepAliveTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  },
);

// ---------- FAIXAS / SUB-REDES FAVORITAS DE VARREDURA ARP ----------

const handleListScanFavorites = (_req: AuthenticatedRequest, res: Response) => {
  res.json({ favorites: listScanFavorites() });
};

const handleCreateScanFavorite = (req: AuthenticatedRequest, res: Response) => {
  const body = req.body ?? {};
  const result = createScanFavorite(
    {
      nome: String(body.nome ?? ''),
      tipo: body.tipo,
      cidr: body.cidr !== undefined && body.cidr !== null ? String(body.cidr) : null,
      ip_inicial:
        body.ip_inicial !== undefined && body.ip_inicial !== null ? String(body.ip_inicial) : null,
      ip_final:
        body.ip_final !== undefined && body.ip_final !== null ? String(body.ip_final) : null,
      descricao: body.descricao !== undefined ? String(body.descricao) : '',
    },
    extractAuditContext(req),
  );
  if (result.error) {
    res.status(result.status ?? 400).json({ error: result.error });
    return;
  }
  res.status(201).json({ favorite: result.favorite });
};

const handleUpdateScanFavorite = (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de faixa favorita inválido.' });
    return;
  }
  const body = req.body ?? {};
  const result = updateScanFavorite(
    id,
    {
      nome: body.nome !== undefined ? String(body.nome) : undefined,
      tipo: body.tipo,
      cidr: body.cidr !== undefined ? (body.cidr === null ? null : String(body.cidr)) : undefined,
      ip_inicial:
        body.ip_inicial !== undefined
          ? body.ip_inicial === null
            ? null
            : String(body.ip_inicial)
          : undefined,
      ip_final:
        body.ip_final !== undefined
          ? body.ip_final === null
            ? null
            : String(body.ip_final)
          : undefined,
      descricao: body.descricao !== undefined ? String(body.descricao) : undefined,
    },
    extractAuditContext(req),
  );
  if (result.error) {
    res.status(result.status ?? 400).json({ error: result.error });
    return;
  }
  res.json({ favorite: result.favorite });
};

const handleDeleteScanFavorite = (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de faixa favorita inválido.' });
    return;
  }
  const result = deleteScanFavorite(id, extractAuditContext(req));
  if (!result.deleted) {
    res.status(result.status ?? 404).json({ error: result.error ?? 'Faixa favorita não encontrada.' });
    return;
  }
  res.json({ deleted: true });
};

app.get('/api/arp-scan/favoritos', requireAuth, requireRoles('admin', 'operador'), handleListScanFavorites);
app.post('/api/arp-scan/favoritos', requireAuth, requireRoles('admin', 'operador'), handleCreateScanFavorite);
app.put('/api/arp-scan/favoritos/:id', requireAuth, requireRoles('admin', 'operador'), handleUpdateScanFavorite);
app.delete('/api/arp-scan/favoritos/:id', requireAuth, requireRoles('admin', 'operador'), handleDeleteScanFavorite);

app.get('/api/discovery/favorites', requireAuth, requireRoles('admin', 'operador'), handleListScanFavorites);
app.post('/api/discovery/favorites', requireAuth, requireRoles('admin', 'operador'), handleCreateScanFavorite);
app.put('/api/discovery/favorites/:id', requireAuth, requireRoles('admin', 'operador'), handleUpdateScanFavorite);
app.delete('/api/discovery/favorites/:id', requireAuth, requireRoles('admin', 'operador'), handleDeleteScanFavorite);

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

app.get('/api/inventory', requireAuth, requireRoles('admin', 'operador'), (req: AuthenticatedRequest, res: Response) => {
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
        monitoring_mode: body.monitoring_mode,
        status_monitoramento: body.status_monitoramento !== false,
        grupo_id: body.grupo_id !== undefined ? body.grupo_id : null,
        snmp_enabled: body.snmp_enabled !== undefined ? Boolean(body.snmp_enabled) : undefined,
        snmp_version: body.snmp_version,
        snmp_community: body.snmp_community !== undefined ? String(body.snmp_community) : undefined,
        snmp_port: body.snmp_port !== undefined ? Number(body.snmp_port) : undefined,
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

const handleBatchRegisterAssets = async (req: AuthenticatedRequest, res: Response) => {
  const body = req.body ?? {};
  const result = await createInventoryAssetsBatch(
    {
      dispositivos: Array.isArray(body.dispositivos) ? body.dispositivos : [],
      grupo_id: body.grupo_id !== undefined ? body.grupo_id : null,
      localizacao: body.localizacao !== undefined ? String(body.localizacao) : '',
      tipo_monitoramento: body.tipo_monitoramento,
      snmp_config: body.snmp_config ?? null,
      tipo_alerta: body.tipo_alerta,
      alert_email: body.alert_email !== undefined ? String(body.alert_email) : '',
      monitoramento_ativo: body.monitoramento_ativo !== false,
    },
    extractAuditContext(req),
  );
  if (result.error) {
    res.status(result.status ?? 400).json({ error: result.error });
    return;
  }
  res.status(result.status ?? 201).json(result.result);
};

app.post(
  '/api/ativos/cadastro-lote',
  requireAuth,
  requireRoles('admin', 'operador'),
  handleBatchRegisterAssets,
);

app.post(
  '/api/inventory/batch',
  requireAuth,
  requireRoles('admin', 'operador'),
  handleBatchRegisterAssets,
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
        monitoring_mode: body.monitoring_mode,
        status_monitoramento:
          body.status_monitoramento !== undefined ? Boolean(body.status_monitoramento) : undefined,
        grupo_id: body.grupo_id !== undefined ? body.grupo_id : undefined,
        snmp_enabled: body.snmp_enabled !== undefined ? Boolean(body.snmp_enabled) : undefined,
        snmp_version: body.snmp_version,
        snmp_community: body.snmp_community !== undefined ? String(body.snmp_community) : undefined,
        snmp_port: body.snmp_port !== undefined ? Number(body.snmp_port) : undefined,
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
    res.json({ deleted: true });
  },
);

// ---------- BACKUP E RESTAURAÇÃO DO SISTEMA (EXCLUSIVO ADMINISTRADOR) ----------

function parseBoolFlag(val: unknown, fallback: boolean): boolean {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'sim') return true;
  if (s === 'false' || s === '0' || s === 'nao' || s === 'não') return false;
  return fallback;
}

const handleExportSystemBackup = (req: AuthenticatedRequest, res: Response) => {
  const src = req.method === 'POST' ? (req.body ?? {}) : (req.query ?? {});
  const sections = {
    usuarios: parseBoolFlag(src.usuarios, true),
    grupos: parseBoolFlag(src.grupos, true),
    ativos: parseBoolFlag(src.ativos, true),
    favoritos: parseBoolFlag(src.favoritos, true),
    smtp: parseBoolFlag(src.smtp, true),
    logs_falhas: parseBoolFlag(src.logs_falhas, false),
  };

  const { filename, backup } = exportSystemBackup(sections, extractAuditContext(req));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Backup-Filename', filename);
  res.send(JSON.stringify(backup, null, 2));
};

app.get('/api/sistema/backup/exportar', requireAuth, requireRoles('admin'), handleExportSystemBackup);
app.post('/api/sistema/backup/exportar', requireAuth, requireRoles('admin'), handleExportSystemBackup);

app.post(
  '/api/sistema/backup/validar',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const candidate = req.body && typeof req.body === 'object' && 'backup' in req.body
      ? (req.body as { backup: unknown }).backup
      : req.body;
    const validation = validateSystemBackup(candidate);
    res.status(validation.valido ? 200 : 400).json(validation);
  },
);

app.post(
  '/api/sistema/backup/restaurar',
  requireAuth,
  requireRoles('admin'),
  (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as { backup?: unknown; modo?: string };
    const modo = body.modo === 'substituir' ? 'substituir' : 'mesclar';
    const outcome = restoreSystemBackup(body.backup, modo, extractAuditContext(req));
    if (outcome.error || !outcome.result) {
      res.status(outcome.status ?? 400).json({ error: outcome.error ?? 'Falha ao restaurar backup.' });
      return;
    }
    res.json(outcome.result);
  },
);

// ---------- AUDIT LOGS ROUTE (SOMENTE LEITURA / IMUTÁVEL) ----------

app.get('/api/audit', requireAuth, requireRoles('admin', 'operador'), (req: AuthenticatedRequest, res: Response) => {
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

// ---------- HARDWARE DA MÁQUINA (TELEMETRIA PROFUNDA EM TEMPO REAL) ----------

app.get('/api/hardware/maquina', requireAuth, requireRoles('admin', 'operador'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawAtivoId = req.query.ativo_id;
    const ativoId =
      typeof rawAtivoId === 'string' && rawAtivoId.trim() !== ''
        ? Number(rawAtivoId)
        : null;
    if (ativoId !== null && (!Number.isInteger(ativoId) || ativoId <= 0)) {
      res.status(400).json({ error: 'Parâmetro ativo_id inválido.' });
      return;
    }
    const snapshot = await getMachineHardwareSnapshot(ativoId);
    res.json(snapshot);
  } catch (err: unknown) {
    res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Erro ao coletar telemetria de hardware da máquina.',
    });
  }
});

// ---------- SYSTEM MONITOR (CONFIGURAÇÃO LOCAL DO AGENTE & ENVIO DE TELEMETRIA) ----------

app.get('/api/agent/config', requireAuth, requireRoles('admin', 'operador'), (_req: AuthenticatedRequest, res: Response) => {
  res.json(getAgentConfigAndStatus());
});

app.put('/api/agent/config', requireAuth, requireRoles('admin', 'operador'), (req: AuthenticatedRequest, res: Response) => {
  const body = req.body ?? {};
  const result = saveAgentConfig({
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
    protocol: body.protocol === 'https' ? 'https' : 'http',
    server_host: String(body.server_host ?? ''),
    server_port: Number(body.server_port ?? 3000),
    api_key: typeof body.api_key === 'string' ? body.api_key : undefined,
    clear_api_key: Boolean(body.clear_api_key),
    interval_sec: Number(body.interval_sec ?? 5),
    asset_id:
      body.asset_id !== undefined && body.asset_id !== null && body.asset_id !== ''
        ? Number(body.asset_id)
        : null,
    network_interface:
      typeof body.network_interface === 'string' && body.network_interface.trim()
        ? body.network_interface.trim()
        : null,
    source_ip:
      typeof body.source_ip === 'string' && body.source_ip.trim()
        ? body.source_ip.trim()
        : null,
  });
  if (result.error) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result.response);
});

app.post('/api/agent/test-connection', requireAuth, requireRoles('admin', 'operador'), async (req: AuthenticatedRequest, res: Response) => {
  const body = req.body && Object.keys(req.body).length > 0 ? req.body : undefined;
  const result = await testAgentServerConnection(
    body
      ? {
          protocol: body.protocol === 'https' ? 'https' : body.protocol === 'http' ? 'http' : undefined,
          server_host: typeof body.server_host === 'string' ? body.server_host : undefined,
          server_port: body.server_port !== undefined ? Number(body.server_port) : undefined,
          api_key: typeof body.api_key === 'string' ? body.api_key : undefined,
          clear_api_key: Boolean(body.clear_api_key),
          asset_id:
            body.asset_id !== undefined && body.asset_id !== null && body.asset_id !== ''
              ? Number(body.asset_id)
              : null,
          network_interface:
            body.network_interface !== undefined
              ? typeof body.network_interface === 'string' && body.network_interface.trim()
                ? body.network_interface.trim()
                : null
              : undefined,
          source_ip:
            body.source_ip !== undefined
              ? typeof body.source_ip === 'string' && body.source_ip.trim()
                ? body.source_ip.trim()
                : null
              : undefined,
        }
      : undefined,
  );
  res.status(result.ok ? 200 : 200).json(result);
});

// ---------- VITE / STATIC FRONTEND ----------

async function startServer(): Promise<void> {
  const PORT = Number(process.env.PORT || getDefaultPortForMode());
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
    const modeLabel = isAgentMode() ? 'System Monitor (Agente Cliente)' : 'NetPulse Local (Servidor)';
    console.log(`${modeLabel} rodando em http://0.0.0.0:${PORT}`);
    startMachineHardwareSampler();
    if (isAgentMode()) {
      startLhmWatchdog();
      startAgentTelemetryForwarder();
    }
  });
}

void startServer();
