import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { query, transaction } from '@/lib/db/pool'
import { assertEmailConfigured, sendAuthEmail } from '@/lib/email/smtp'
import { applicationOrigin } from './application-origin'
import { normalizeLoginEmail } from './application-login'
import { hashPassword } from './password'

function resetHash(token: string): Buffer {
  return createHash('sha256').update(token).digest()
}

function resetUrl(token: string): string {
  const issuer = applicationOrigin()
  return new URL(`/reset-password?token=${encodeURIComponent(token)}`, issuer).toString()
}

export async function requestApplicationPasswordReset(emailInput: string) {
  assertEmailConfigured()
  const email = normalizeLoginEmail(emailInput)
  if (!email) return
  const user = await query<{ id: string }>(
    'SELECT id FROM app_private.users WHERE lower(email) = $1 AND email_verified_at IS NOT NULL',
    [email]
  )
  if (!user.rows[0]) return
  const token = randomBytes(32).toString('base64url')
  await query(
    `INSERT INTO app_private.email_tokens (user_id, purpose, token_hash, expires_at)
     VALUES ($1, 'reset', $2, now() + interval '30 minutes')`,
    [user.rows[0].id, resetHash(token)]
  )
  await sendAuthEmail({ to: email, kind: 'reset', actionUrl: resetUrl(token) })
}

export async function resetApplicationPassword(token: string, password: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false
  const passwordHash = await hashPassword(password)
  return transaction(async (client) => {
    const found = await client.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM app_private.email_tokens
        WHERE token_hash = $1 AND purpose = 'reset'
          AND consumed_at IS NULL AND expires_at > now()
        FOR UPDATE`,
      [resetHash(token)]
    )
    const row = found.rows[0]
    if (!row) return false
    await client.query(
      `UPDATE app_private.email_tokens SET consumed_at = now()
        WHERE user_id = $1 AND purpose = 'reset' AND consumed_at IS NULL`,
      [row.user_id],
    )
    await client.query(
      `UPDATE app_private.users
          SET password_hash = $1, session_version = session_version + 1, updated_at = now()
        WHERE id = $2`,
      [passwordHash, row.user_id]
    )
    await client.query('UPDATE app_private.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.user_id])
    return true
  })
}
