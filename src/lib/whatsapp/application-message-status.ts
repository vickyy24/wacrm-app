import 'server-only'
import type { PoolClient } from 'pg'
import { allowedPredecessors, isRecipientStatus } from '@/lib/broadcast-status'
import { isMessageStatus, statusesAdvanceableTo } from './message-status'

type Failure = { code: number | null; title: string | null; details: string | null }
type Status = { status: string; at: string | null; failure: Failure | null }

export async function lockApplicationStatus(client: PoolClient, accountId: string, wamid: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`wa-status:${accountId}:${wamid}`])
}

export async function applyApplicationStatusToRows(client: PoolClient, accountId: string, wamid: string, event: Status) {
  const { status, at, failure } = event
  if (!isMessageStatus(status) || status === 'sending') return false
  const messages = await client.query(`UPDATE public.messages m SET status = $1,
    error_code = CASE WHEN $1 = 'failed' THEN $2 ELSE m.error_code END,
    error_title = CASE WHEN $1 = 'failed' THEN $3 ELSE m.error_title END,
    error_details = CASE WHEN $1 = 'failed' THEN $4 ELSE m.error_details END
    FROM public.conversations c WHERE m.conversation_id = c.id AND c.account_id = $5
      AND m.message_id = $6 AND m.status = ANY($7::text[])`,
  [status, failure?.code ?? null, failure?.title ?? null, failure?.details ?? null, accountId, wamid, statusesAdvanceableTo(status)])
  let recipients = 0
  if (isRecipientStatus(status)) {
    const error = failure ? `[${failure.code}] ${failure.title ?? ''}${failure.details ? `: ${failure.details}` : ''}` : null
    const result = await client.query(`UPDATE public.broadcast_recipients r SET status = $1,
      sent_at = CASE WHEN $1 = 'sent' THEN COALESCE($2::timestamptz, now()) ELSE r.sent_at END,
      delivered_at = CASE WHEN $1 = 'delivered' THEN COALESCE($2::timestamptz, now()) ELSE r.delivered_at END,
      read_at = CASE WHEN $1 = 'read' THEN COALESCE($2::timestamptz, now()) ELSE r.read_at END,
      error_message = COALESCE($3, r.error_message)
      FROM public.broadcasts b WHERE r.broadcast_id = b.id AND b.account_id = $4
        AND r.whatsapp_message_id = $5 AND r.status = ANY($6::text[])`,
    [status, at, error, accountId, wamid, allowedPredecessors(status)])
    recipients = result.rowCount ?? 0
  }
  if (messages.rowCount || recipients) return true
  const exists = await client.query(`SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id
    WHERE c.account_id = $1 AND m.message_id = $2 UNION ALL
    SELECT 1 FROM public.broadcast_recipients r JOIN public.broadcasts b ON b.id = r.broadcast_id
    WHERE b.account_id = $1 AND r.whatsapp_message_id = $2 LIMIT 1`, [accountId, wamid])
  return !!exists.rowCount
}

export async function replayApplicationStatuses(client: PoolClient, accountId: string, wamid: string) {
  const pending = (await client.query<{ status: string; status_at: Date | null; error_code: number | null;
    error_title: string | null; error_details: string | null }>(`SELECT status, status_at, error_code, error_title, error_details
    FROM public.pending_message_statuses WHERE account_id = $1 AND wamid = $2 ORDER BY status_at NULLS LAST, created_at`, [accountId, wamid])).rows
  for (const row of pending) {
    await applyApplicationStatusToRows(client, accountId, wamid, { status: row.status,
      at: row.status_at?.toISOString() ?? null, failure: row.error_code === null ? null : {
        code: row.error_code, title: row.error_title, details: row.error_details,
      } })
  }
  if (pending.length) await client.query('DELETE FROM public.pending_message_statuses WHERE account_id = $1 AND wamid = $2', [accountId, wamid])
}
