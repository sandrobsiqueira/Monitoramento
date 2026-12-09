import express, { type NextFunction, type Request, type Response } from 'express';
import type { UserRecord, UserRole } from '../../types/models';
import { extractAuditContext } from '../auditService';
import { createRateLimiter, extractClientIp } from '../rateLimiter';
import {
  activateRemoteAgent,
  authenticateAgentToken,
  createActivationCode,
  createCloudClient,
  deleteCloudClient,
  deleteCloudClientAssets,
  deleteCloudInstallation,
  deleteCloudRemoteAsset,
  getCloudClientById,
  getCloudInstallationHardware,
  getCloudOverview,
  getCloudRemoteAssetTelemetry,
  getUserAuthorizedClientIds,
  listActivationCodes,
  listCloudClients,
  listCloudInstallations,
  listCloudRemoteAssets,
  listCloudRemoteIncidents,
  processAgentHeartbeat,
  processAgentSyncBatch,
  resolveTenantScope,
  revokeActivationCode,
  revokeCloudInstallation,
  rotateAgentCredential,
  setUserAuthorizedClients,
  updateCloudClient,
  updateCloudInstallationName,
  type AuthenticatedAgentContext,
  type SyncEventEnvelope,
} from './cloudService';

interface AuthenticatedUserRequest extends Request {
  authUser?: UserRecord;
}

interface AuthenticatedAgentRequest extends Request {
  agentContext?: AuthenticatedAgentContext;
}

export interface CloudRouterDeps {
  requireAuth: (req: AuthenticatedUserRequest, res: Response, next: NextFunction) => void;
  requireRoles: (
    ...roles: UserRole[]
  ) => (req: AuthenticatedUserRequest, res: Response, next: NextFunction) => void;
}

export function createCloudRouter(deps: CloudRouterDeps): express.Router {
  const router = express.Router();

  const activateLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    maxRequests: 25,
    message: 'Muitas tentativas de ativação de agente. Aguarde alguns minutos e tente novamente.',
  });

  const agentSyncLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyGenerator: (req) => {
      const auth = req.headers.authorization ?? '';
      return auth ? `agt:${auth.slice(0, 28)}` : extractClientIp(req);
    },
    message: 'Limite de sincronização por minuto excedido para este agente.',
  });

  function requireAgentAuth(
    req: AuthenticatedAgentRequest,
    res: Response,
    next: NextFunction,
  ): void {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Credencial do agente ausente.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const agent = authenticateAgentToken(token);
    if (!agent) {
      res.status(401).json({
        error: 'Credencial do agente inválida, expirada ou instalação revogada.',
      });
      return;
    }
    req.agentContext = agent;
    next();
  }

  // ============================================================
  // 1. API DE INGESTÃO DOS AGENTES (HTTPS SAÍDA / CGNAT SAFE)
  // ============================================================

  router.post('/v1/activate', activateLimiter, (req: Request, res: Response) => {
    const body = req.body ?? {};
    const result = activateRemoteAgent({
      activationCode: String(body.activation_code ?? body.code ?? ''),
      installationName:
        typeof body.installation_name === 'string' ? body.installation_name : undefined,
      hostname: typeof body.hostname === 'string' ? body.hostname : undefined,
      osInfo: typeof body.os_info === 'string' ? body.os_info : undefined,
      agentVersion: typeof body.agent_version === 'string' ? body.agent_version : undefined,
      sourceIp: extractClientIp(req),
    });

    if (result.error) {
      res.status(result.status ?? 400).json({ error: result.error });
      return;
    }

    res.status(201).json(result.data);
  });

  router.post(
    '/v1/heartbeat',
    agentSyncLimiter,
    requireAgentAuth,
    (req: AuthenticatedAgentRequest, res: Response) => {
      const result = processAgentHeartbeat(
        req.agentContext!,
        (req.body ?? {}) as Record<string, unknown>,
        extractClientIp(req),
      );
      res.json(result);
    },
  );

  router.post(
    '/v1/sync/batch',
    agentSyncLimiter,
    requireAgentAuth,
    (req: AuthenticatedAgentRequest, res: Response) => {
      const body = req.body ?? {};
      const events = Array.isArray(body.events) ? (body.events as SyncEventEnvelope[]) : null;
      if (!events) {
        res.status(400).json({ error: 'Campo "events" deve ser um array de eventos.' });
        return;
      }
      if (events.length > 200) {
        res.status(400).json({ error: 'Máximo de 200 eventos por lote de sincronização.' });
        return;
      }

      const result = processAgentSyncBatch(req.agentContext!, events, extractClientIp(req));
      res.json(result);
    },
  );

  router.post(
    '/v1/credentials/rotate',
    agentSyncLimiter,
    requireAgentAuth,
    (req: AuthenticatedAgentRequest, res: Response) => {
      const rotated = rotateAgentCredential(req.agentContext!, extractClientIp(req));
      res.json(rotated);
    },
  );

  // ============================================================
  // 2. API DO DASHBOARD CENTRAL (MULTI-TENANT ISOLADO NO BACKEND)
  // ============================================================

  router.get('/overview', deps.requireAuth, (req: AuthenticatedUserRequest, res: Response) => {
    const scope = resolveTenantScope(req.authUser!);
    res.json(getCloudOverview(scope));
  });

  router.get('/clients', deps.requireAuth, (req: AuthenticatedUserRequest, res: Response) => {
    const scope = resolveTenantScope(req.authUser!);
    res.json({ clients: listCloudClients(scope) });
  });

  router.get('/clients/:id', deps.requireAuth, (req: AuthenticatedUserRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID do cliente inválido.' });
      return;
    }
    const scope = resolveTenantScope(req.authUser!);
    const client = getCloudClientById(id, scope);
    if (!client) {
      res.status(404).json({ error: 'Cliente não encontrado ou sem permissão de acesso.' });
      return;
    }
    res.json({ client });
  });

  router.post(
    '/clients',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const body = req.body ?? {};
      const result = createCloudClient(
        {
          nome: String(body.nome ?? ''),
          documento_ref: body.documento_ref !== undefined ? String(body.documento_ref) : '',
          status: body.status,
          observacoes: body.observacoes !== undefined ? String(body.observacoes) : '',
        },
        extractAuditContext(req),
      );
      if (result.error) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.status(201).json({ client: result.client });
    },
  );

  router.put(
    '/clients/:id',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID do cliente inválido.' });
        return;
      }
      const body = req.body ?? {};
      const result = updateCloudClient(
        id,
        {
          nome: body.nome !== undefined ? String(body.nome) : undefined,
          documento_ref:
            body.documento_ref !== undefined ? String(body.documento_ref) : undefined,
          status: body.status,
          observacoes: body.observacoes !== undefined ? String(body.observacoes) : undefined,
        },
        extractAuditContext(req),
      );
      if (result.error) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ client: result.client });
    },
  );

  router.delete(
    '/clients/:id/assets',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID do cliente inválido.' });
        return;
      }
      const result = deleteCloudClientAssets(id, extractAuditContext(req));
      if (result.error) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ deleted_count: result.deleted_count, client: result.client });
    },
  );

  router.delete(
    '/clients/:id',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID do cliente inválido.' });
        return;
      }
      const result = deleteCloudClient(id, extractAuditContext(req));
      if (!result.deleted) {
        res.status(result.status ?? 400).json({
          error: result.error,
          assets_count: result.assets_count,
        });
        return;
      }
      res.json({ deleted: true });
    },
  );

  // Escopo de clientes por usuário (multi-tenant)
  router.get(
    '/users/:userId/clients',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const userId = Number(req.params.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        res.status(400).json({ error: 'ID de usuário inválido.' });
        return;
      }
      res.json({ client_ids: getUserAuthorizedClientIds(userId) });
    },
  );

  router.put(
    '/users/:userId/clients',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const userId = Number(req.params.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        res.status(400).json({ error: 'ID de usuário inválido.' });
        return;
      }
      const rawIds = Array.isArray(req.body?.client_ids) ? req.body.client_ids : [];
      const result = setUserAuthorizedClients(
        userId,
        rawIds.map(Number),
        extractAuditContext(req),
      );
      if (result.error) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ client_ids: result.client_ids });
    },
  );

  // Códigos de ativação
  router.get(
    '/activation-codes',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const scope = resolveTenantScope(req.authUser!);
      const clientId = req.query.client_id ? Number(req.query.client_id) : undefined;
      res.json({ codes: listActivationCodes(scope, clientId) });
    },
  );

  router.post(
    '/clients/:id/activation-codes',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const clientId = Number(req.params.id);
      if (!Number.isInteger(clientId) || clientId <= 0) {
        res.status(400).json({ error: 'ID do cliente inválido.' });
        return;
      }
      const body = req.body ?? {};
      const result = createActivationCode({
        clientId,
        installationName:
          typeof body.installation_name === 'string' ? body.installation_name : undefined,
        expiresInHours: body.expires_in_hours ? Number(body.expires_in_hours) : 24,
        createdByUserId: req.authUser?.id ?? null,
        auditContext: extractAuditContext(req),
      });
      if (result.error) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.status(201).json(result.result);
    },
  );

  router.delete(
    '/activation-codes/:codeId',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const codeId = Number(req.params.codeId);
      if (!Number.isInteger(codeId) || codeId <= 0) {
        res.status(400).json({ error: 'ID do código inválido.' });
        return;
      }
      const result = revokeActivationCode(codeId, extractAuditContext(req));
      if (!result.revoked) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ revoked: true });
    },
  );

  // Instalações / Agentes
  router.get(
    '/installations',
    deps.requireAuth,
    (req: AuthenticatedUserRequest, res: Response) => {
      const scope = resolveTenantScope(req.authUser!);
      const clientId = req.query.client_id ? Number(req.query.client_id) : undefined;
      res.json({ installations: listCloudInstallations(scope, clientId) });
    },
  );

  router.put(
    '/installations/:id',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID da instalação inválido.' });
        return;
      }
      const result = updateCloudInstallationName(
        id,
        String(req.body?.nome ?? ''),
        extractAuditContext(req),
      );
      if (result.error) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ installation: result.installation });
    },
  );

  router.get(
    '/installations/:id/hardware',
    deps.requireAuth,
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID da instalação inválido.' });
        return;
      }
      const scope = resolveTenantScope(req.authUser!);
      const data = getCloudInstallationHardware(id, scope);
      if (!data) {
        res.status(404).json({ error: 'Instalação não encontrada ou sem permissão.' });
        return;
      }
      res.json(data);
    },
  );

  router.post(
    '/installations/:id/revoke',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID da instalação inválido.' });
        return;
      }
      const result = revokeCloudInstallation(id, extractAuditContext(req));
      if (!result.revoked) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ revoked: true });
    },
  );

  router.delete(
    '/installations/:id',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID da instalação inválido.' });
        return;
      }
      const result = deleteCloudInstallation(id, extractAuditContext(req));
      if (!result.deleted) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ deleted: true });
    },
  );

  // Equipamentos Remotos e Telemetria
  router.get('/assets', deps.requireAuth, (req: AuthenticatedUserRequest, res: Response) => {
    const scope = resolveTenantScope(req.authUser!);
    const assets = listCloudRemoteAssets(scope, {
      clientId: req.query.client_id ? Number(req.query.client_id) : undefined,
      installationId: req.query.installation_id ? Number(req.query.installation_id) : undefined,
      grupo: typeof req.query.grupo === 'string' ? req.query.grupo : undefined,
      assetType: typeof req.query.asset_type === 'string' ? req.query.asset_type : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    res.json({ assets });
  });

  router.get(
    '/assets/:id/telemetry',
    deps.requireAuth,
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID do equipamento remoto inválido.' });
        return;
      }
      const scope = resolveTenantScope(req.authUser!);
      const limit = req.query.limit ? Number(req.query.limit) : 60;
      const result = getCloudRemoteAssetTelemetry(id, scope, limit);
      if (!result) {
        res.status(404).json({ error: 'Equipamento remoto não encontrado ou sem permissão.' });
        return;
      }
      res.json(result);
    },
  );

  router.delete(
    '/assets/:id',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedUserRequest, res: Response) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID do equipamento remoto inválido.' });
        return;
      }
      const result = deleteCloudRemoteAsset(id, extractAuditContext(req));
      if (!result.deleted) {
        res.status(result.status ?? 400).json({ error: result.error });
        return;
      }
      res.json({ deleted: true });
    },
  );

  // Incidentes Remotos
  router.get('/incidents', deps.requireAuth, (req: AuthenticatedUserRequest, res: Response) => {
    const scope = resolveTenantScope(req.authUser!);
    const incidents = listCloudRemoteIncidents(scope, {
      clientId: req.query.client_id ? Number(req.query.client_id) : undefined,
      installationId: req.query.installation_id ? Number(req.query.installation_id) : undefined,
      severity: typeof req.query.severity === 'string' ? req.query.severity : undefined,
      eventType: typeof req.query.event_type === 'string' ? req.query.event_type : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 150,
    });
    res.json({ incidents });
  });

  return router;
}
