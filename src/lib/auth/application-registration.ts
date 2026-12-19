import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { query, transaction } from '@/lib/db/pool'
import { assertEmailConfigured, sendAuthEmail } from '@/lib/email/smtp'
import { applicationOrigin } from './application-origin'
import { normalizeLoginEmail } from './application-login'
import { hashPassword } from './password'

function confirmationUrl(token: string): string {
  const issuer = applicationOrigin()
  return new URL(`/auth/confirm?token=${encodeURIComponent(token)}`, issuer).toString()
}

export async function registerApplicationUser(emailInput: string, password: string, nameInput: string) {
  assertEmailConfigured()
  const email = normalizeLoginEmail(emailInput)
  const fullName = nameInput.trim()
  if (!email || !fullName || fullName.length > 200) throw new Error('Invalid registration fields')
  const passwordHash = await hashPassword(password)
  const result = await query<{ id: string }>(
    `INSERT INTO app_private.users (email, full_name, password_hash)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`,
    [email, fullName, passwordHash]
  )
  const user = result.rows[0] ?? (await query<{ id: string }>(
    'SELECT id FROM app_private.users WHERE lower(email) = $1 AND email_verified_at IS NULL',
    [email]
  )).rows[0]
  if (!user) return
  const token = randomBytes(32).toString('base64url')
  await query(
    `INSERT INTO app_private.email_tokens (user_id, purpose, token_hash, expires_at)
     VALUES ($1, 'confirm', $2, now() + interval '24 hours')`,
    [user.id, createHash('sha256').update(token).digest()]
  )
  await sendAuthEmail({ to: email, kind: 'confirm', actionUrl: confirmationUrl(token) })
}

export async function confirmApplicationEmail(token: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false
  const tokenHash = createHash('sha256').update(token).digest()
  return transaction(async client => {
    const used = await client.query<{
      user_id: string
      purpose: 'confirm' | 'change_email'
      target_email: string | null
    }>(
      `UPDATE app_private.email_tokens
          SET consumed_at = now()
        WHERE token_hash = $1 AND purpose IN ('confirm', 'change_email')
          AND consumed_at IS NULL AND expires_at > now()
        RETURNING user_id, purpose, target_email`,
      [tokenHash],
    )
    const row = used.rows[0]
    if (!row) return false

    if (row.purpose === 'confirm') {
      const confirmed = await client.query(
        `UPDATE app_private.users
            SET email_verified_at = COALESCE(email_verified_at, now())
          WHERE id = $1`,
        [row.user_id],
      )
      return confirmed.rowCount === 1
    }

    if (!row.target_email) return false
    const changed = await client.query(
      `UPDATE app_private.users
          SET email = $1, updated_at = now()
        WHERE id = $2`,
      [row.target_email, row.user_id],
    )
    if (changed.rowCount !== 1) return false
    await client.query(
      'UPDATE public.profiles SET email = $1 WHERE user_id = $2',
      [row.target_email, row.user_id],
    )
    return true
  })
}
