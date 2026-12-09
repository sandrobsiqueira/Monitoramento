import crypto from 'crypto';
import type { LocalSyncHistoryItem } from '../../types/models';
import { redactSecretsInText } from '../cryptoSecrets';
import { db } from '../db';

export type SyncOutboxEventType =
  | 'heartbeat'
  | 'assets_snapshot'
  | 'telemetry_batch'
  | 'incident_event';

export interface SyncOutboxRow {
  id: number;
  event_uid: string;
  event_type: SyncOutboxEventType;
  payload_json: string;
  occurred_at_utc: string;
  status: 'pending' | 'sending' | 'acked' | 'dead_letter';
  attempts: number;
  next_retry_at: string | null;
  last_error: string;
  created_at: string;
  acked_at: string | null;
}

const MAX_PENDING_QUEUE_SIZE = 10_000;
const ACKED_RETENTION_DAYS = 7;
const MAX_RETRY_BACKOFF_SECONDS = [5, 15, 30, 60, 120, 300] as const;

export function computeNextRetryIso(attempts: number): string {
  const idx = Math.min(Math.max(0, attempts - 1), MAX_RETRY_BACKOFF_SECONDS.length - 1);
  const baseSec = MAX_RETRY_BACKOFF_SECONDS[idx];
  const jitterMs = Math.floor(Math.random() * 1500);
  return new Date(Date.now() + baseSec * 1000 + jitterMs).toISOString();
}

export function resetStuckSendingEvents(): number {
  const info = db
    .prepare("UPDATE sync_outbox SET status = 'pending' WHERE status = 'sending'")
    .run();
  return info.changes;
}

function enforceQueueCapacityAndRetention(): void {
  // 1. Remove eventos já confirmados mais antigos que 7 dias
  const cutoffIso = new Date(Date.now() - ACKED_RETENTION_DAYS * 86_400_000).toISOString();
  db.prepare("DELETE FROM sync_outbox WHERE status = 'acked' AND acked_at < ?").run(cutoffIso);

  // 2. Controla limite máximo de eventos pendentes sem descartar incidentes prioritários
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE status IN ('pending', 'sending')")
    .get() as { count: number };

  if (row.count < MAX_PENDING_QUEUE_SIZE) return;

  // Compacta snapshots antigos (mantém somente o mais recente) e telemetria mais antiga
  db.prepare(
    `DELETE FROM sync_outbox
     WHERE id IN (
       SELECT id FROM sync_outbox
       WHERE status = 'pending' AND event_type IN ('assets_snapshot', 'heartbeat', 'telemetry_batch')
       ORDER BY id ASC
       LIMIT ?
     )`,
  ).run(Math.max(200, row.count - MAX_PENDING_QUEUE_SIZE + 500));
}

export function enqueueSyncEvent(
  eventType: SyncOutboxEventType,
  payload: Record<string, unknown>,
  occurredAtUtc: string = new Date().toISOString(),
  customEventUid?: string,
): string {
  enforceQueueCapacityAndRetention();

  // Para assets_snapshot e heartbeat, substitui pendentes antigos ainda não enviados para evitar acúmulo redundante
  if (eventType === 'assets_snapshot' || eventType === 'heartbeat') {
    db.prepare(
      "DELETE FROM sync_outbox WHERE event_type = ? AND status = 'pending'",
    ).run(eventType);
  }

  const eventUid = customEventUid?.trim() || crypto.randomUUID();
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO sync_outbox (
       event_uid, event_type, payload_json, occurred_at_utc, status, attempts, created_at
     ) VALUES (?, ?, ?, ?, 'pending', 0, ?)`,
  ).run(eventUid, eventType, JSON.stringify(payload), occurredAtUtc, nowIso);

  return eventUid;
}

export function claimPendingSyncBatch(limit = 50, ignoreRetryDelay = false): SyncOutboxRow[] {
  const nowIso = new Date().toISOString();
  const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));

  const tx = db.transaction(() => {
    const query = ignoreRetryDelay
      ? `SELECT * FROM sync_outbox
         WHERE status = 'pending'
         ORDER BY CASE event_type
           WHEN 'heartbeat' THEN 0
           WHEN 'assets_snapshot' THEN 1
           WHEN 'incident_event' THEN 2
           ELSE 3
         END, id ASC
         LIMIT ?`
      : `SELECT * FROM sync_outbox
         WHERE status = 'pending'
           AND (next_retry_at IS NULL OR next_retry_at <= ?)
         ORDER BY CASE event_type
           WHEN 'heartbeat' THEN 0
           WHEN 'assets_snapshot' THEN 1
           WHEN 'incident_event' THEN 2
           ELSE 3
         END, id ASC
         LIMIT ?`;

    const rows = (
      ignoreRetryDelay
        ? db.prepare(query).all(safeLimit)
        : db.prepare(query).all(nowIso, safeLimit)
    ) as SyncOutboxRow[];

    if (rows.length > 0) {
      const markSending = db.prepare("UPDATE sync_outbox SET status = 'sending' WHERE id = ?");
      for (const row of rows) {
        markSending.run(row.id);
      }
    }
    return rows;
  });

  return tx();
}

export function markOutboxEventsAcked(eventUids: string[]): number {
  if (eventUids.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    "UPDATE sync_outbox SET status = 'acked', acked_at = ?, last_error = '' WHERE event_uid = ?",
  );
  const tx = db.transaction(() => {
    let total = 0;
    for (const uid of eventUids) {
      total += stmt.run(nowIso, uid).changes;
    }
    return total;
  });
  return tx();
}

export function markOutboxEventsRetry(
  eventUids: string[],
  errorMessage: string,
  moveToDeadLetterAfter = 100,
): void {
  if (eventUids.length === 0) return;
  const safeError = redactSecretsInText(errorMessage).slice(0, 300);
  const getAttempts = db.prepare('SELECT attempts FROM sync_outbox WHERE event_uid = ?');
  const updateRow = db.prepare(
    `UPDATE sync_outbox
     SET status = ?, attempts = ?, next_retry_at = ?, last_error = ?
     WHERE event_uid = ?`,
  );

  const tx = db.transaction(() => {
    for (const uid of eventUids) {
      const current = getAttempts.get(uid) as { attempts: number } | undefined;
      const nextAttempts = Number(current?.attempts ?? 0) + 1;
      const status = nextAttempts >= moveToDeadLetterAfter ? 'dead_letter' : 'pending';
      const nextRetry = status === 'pending' ? computeNextRetryIso(nextAttempts) : null;
      updateRow.run(status, nextAttempts, nextRetry, safeError, uid);
    }
  });
  tx();
}

export function clearPendingSyncOutbox(): void {
  db.prepare("DELETE FROM sync_outbox WHERE status IN ('pending', 'sending')").run();
}

export function getOutboxStats(): { pending: number; deadLetter: number } {
  const row = db
    .prepare(
      `SELECT SUM(CASE WHEN status IN ('pending', 'sending') THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN status = 'dead_letter' THEN 1 ELSE 0 END) AS dead_letter
       FROM sync_outbox`,
    )
    .get() as { pending: number | null; dead_letter: number | null };

  return {
    pending: Number(row.pending ?? 0),
    deadLetter: Number(row.dead_letter ?? 0),
  };
}

export function recordSyncHistory(entry: {
  startedAt: string;
  finishedAt: string;
  eventsSent: number;
  eventsAcked: number;
  status: string;
  errorMessage?: string;
  durationMs: number;
}): void {
  db.prepare(
    `INSERT INTO sync_history (
       started_at, finished_at, events_sent, events_acked, status, error_message, duration_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.startedAt,
    entry.finishedAt,
    entry.eventsSent,
    entry.eventsAcked,
    entry.status,
    redactSecretsInText(entry.errorMessage ?? '').slice(0, 300),
    Math.max(0, Math.round(entry.durationMs)),
  );

  // Retém apenas os últimos 50 registros de histórico operacional
  db.prepare(
    `DELETE FROM sync_history
     WHERE id NOT IN (SELECT id FROM sync_history ORDER BY id DESC LIMIT 50)`,
  ).run();
}

export function listRecentSyncHistory(limit = 15): LocalSyncHistoryItem[] {
  const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
  return db
    .prepare('SELECT * FROM sync_history ORDER BY id DESC LIMIT ?')
    .all(safeLimit) as LocalSyncHistoryItem[];
}
