import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { transaction } from '@/lib/db/pool'
import { signAccessToken } from './jwt'
import { hashPassword, verifyPassword } from './password'
import { consumeAuthAttempt } from './application-rate-limit'
import type { ApplicationIdentity } from './application-session'

export async function changeApplicationPassword(
  identity: ApplicationIdentity,
  currentPassword: string,
  nextPassword: string,
): Promise<{ accessToken: string; refreshToken: string } | null> {
  if (currentPassword.length > 1024) return null
  if (!(await consumeAuthAttempt(`password-change:${identity.userId}`, 10, 15))) return null
  const nextHash = await hashPassword(nextPassword)
  const refreshToken = randomBytes(32).toString('base64url')
  const refreshHash = createHash('sha256').update(refreshToken).digest()
  const result = await transaction(async client => {
    const found = await client.query<{ password_hash: string; session_version: number }>(
      'SELECT password_hash, session_version FROM app_private.users WHERE id = $1 FOR UPDATE',
      [identity.userId],
    )
    const user = found.rows[0]
    if (!user || !(await verifyPassword(currentPassword, user.password_hash))) return null
    const version = user.session_version + 1
    await client.query(
      `UPDATE app_private.users
          SET password_hash = $1, session_version = $2, updated_at = now()
        WHERE id = $3`,
      [nextHash, version, identity.userId],
    )
    await client.query(
      'UPDATE app_private.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [identity.userId],
    )
    const session = await client.query<{ id: string }>(
      `INSERT INTO app_private.sessions (user_id, refresh_hash, expires_at)
       VALUES ($1, $2, now() + interval '30 days') RETURNING id`,
      [identity.userId, refreshHash],
    )
    await client.query('DELETE FROM app_private.login_attempts WHERE subject_hash = $1', [
      createHash('sha256').update(`password-change:${identity.userId}`).digest(),
    ])
    return { sessionId: session.rows[0].id, version }
  })
  if (!result) return null
  return {
    accessToken: signAccessToken(identity.userId, result.sessionId, result.version),
    refreshToken,
  }
}

export async function revokeAllApplicationSessions(identity: ApplicationIdentity) {
  await transaction(async client => {
    await client.query(
      'UPDATE app_private.users SET session_version = session_version + 1 WHERE id = $1',
      [identity.userId],
    )
    await client.query(
      'UPDATE app_private.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [identity.userId],
    )
  })
}
