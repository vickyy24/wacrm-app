import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { query } from '@/lib/db/pool'
import { assertEmailConfigured, sendAuthEmail } from '@/lib/email/smtp'
import type { ApplicationIdentity } from './application-session'
import { normalizeLoginEmail } from './application-login'
import { applicationOrigin } from './application-origin'

function confirmationUrl(token: string): string {
  return new URL(`/auth/confirm?token=${encodeURIComponent(token)}`, applicationOrigin()).toString()
}

export async function requestApplicationEmailChange(
  identity: ApplicationIdentity,
  emailInput: string,
) {
  assertEmailConfigured()
  const email = normalizeLoginEmail(emailInput)
  if (!email) throw new Error('Invalid email address')
  if (email === identity.email.toLowerCase()) return

  const existing = await query<{ id: string }>(
    'SELECT id FROM app_private.users WHERE lower(email) = $1 AND id <> $2',
    [email, identity.userId],
  )
  if (existing.rows.length) throw new Error('Email is already in use')

  const token = randomBytes(32).toString('base64url')
  await query(
    `INSERT INTO app_private.email_tokens
       (user_id, purpose, token_hash, target_email, expires_at)
     VALUES ($1, 'change_email', $2, $3, now() + interval '24 hours')`,
    [identity.userId, createHash('sha256').update(token).digest(), email],
  )
  await sendAuthEmail({
    to: email,
    kind: 'change',
    actionUrl: confirmationUrl(token),
  })
}
