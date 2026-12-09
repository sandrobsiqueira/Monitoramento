import express, { type NextFunction, type Request, type Response } from 'express';
import type { UserRecord, UserRole } from '../../types/models';
import { extractAuditContext } from '../auditService';
import {
  activateLocalAgent,
  disconnectLocalAgent,
  flushSyncQueueNow,
  getLocalAgentStatus,
  updateLocalAgentSettings,
} from './cloudAgentService';

interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
}

export interface AgentRouterDeps {
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireRoles: (
    ...roles: UserRole[]
  ) => (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
}

export function createAgentRouter(deps: AgentRouterDeps): express.Router {
  const router = express.Router();

  router.get('/status', deps.requireAuth, (_req: AuthenticatedRequest, res: Response) => {
    res.json(getLocalAgentStatus());
  });

  router.post(
    '/activate',
    deps.requireAuth,
    deps.requireRoles('admin'),
    async (req: AuthenticatedRequest, res: Response) => {
      const body = req.body ?? {};
      const result = await activateLocalAgent(
        {
          cloud_url: String(body.cloud_url ?? ''),
          activation_code: String(body.activation_code ?? ''),
          installation_name:
            typeof body.installation_name === 'string' ? body.installation_name : undefined,
          allow_lan_http: Boolean(body.allow_lan_http),
        },
        extractAuditContext(req),
      );
      if (result.error) {
        res.status(result.httpStatus ?? 400).json({ error: result.error });
        return;
      }
      res.json({
        status: result.status,
        message: 'Agente ativado e conectado ao NetPulse Cloud com sucesso!',
      });
    },
  );

  router.post(
    '/sync-now',
    deps.requireAuth,
    deps.requireRoles('admin', 'operador'),
    async (_req: AuthenticatedRequest, res: Response) => {
      const status = await flushSyncQueueNow({ force: true });
      res.json({ status });
    },
  );

  router.put(
    '/settings',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedRequest, res: Response) => {
      const body = req.body ?? {};
      const result = updateLocalAgentSettings(
        {
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
          sync_interval_sec:
            body.sync_interval_sec !== undefined ? Number(body.sync_interval_sec) : undefined,
        },
        extractAuditContext(req),
      );
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json({ status: result.status });
    },
  );

  router.post(
    '/disconnect',
    deps.requireAuth,
    deps.requireRoles('admin'),
    (req: AuthenticatedRequest, res: Response) => {
      const status = disconnectLocalAgent(extractAuditContext(req));
      res.json({
        status,
        message: 'Agente desconectado do NetPulse Cloud. O monitoramento local continua ativo.',
      });
    },
  );

  return router;
}
