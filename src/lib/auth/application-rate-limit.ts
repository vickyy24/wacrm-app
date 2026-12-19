import 'server-only'
import { createHash } from 'node:crypto'
import { query } from '@/lib/db/pool'

export async function consumeAuthAttempt(subject: string, limit: number, windowMinutes: number): Promise<boolean> {
  const subjectHash = createHash('sha256').update(subject).digest()
  const result = await query<{ blocked: boolean }>(
    `INSERT INTO app_private.login_attempts AS a (subject_hash, attempts, window_started_at, blocked_until)
     VALUES ($1, 1, now(), NULL)
     ON CONFLICT (subject_hash) DO UPDATE SET
       attempts = CASE WHEN a.window_started_at < now() - ($2 * interval '1 minute') THEN 1 ELSE a.attempts + 1 END,
       window_started_at = CASE WHEN a.window_started_at < now() - ($2 * interval '1 minute') THEN now() ELSE a.window_started_at END,
       blocked_until = CASE
         WHEN a.blocked_until > now() THEN a.blocked_until
         WHEN a.window_started_at >= now() - ($2 * interval '1 minute') AND a.attempts >= $3 - 1
           THEN now() + ($2 * interval '1 minute')
         ELSE NULL END
     RETURNING blocked_until > now() AS blocked`,
    [subjectHash, windowMinutes, limit]
  )
  return result.rows[0]?.blocked !== true
}
