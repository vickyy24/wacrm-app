import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { query, transaction } from '@/lib/db/pool'
import { signAccessToken, verifyAccessToken } from './jwt'
import { hasMinRole, isAccountRole, type AccountRole } from './roles'

const REFRESH_DAYS = 30

type UserRow = {
  id: string
  email: string
  full_name: string
  session_version: number
  email_verified_at: Date | null
}

export type ApplicationIdentity = {
  userId: string
  email: string
  fullName: string
  sessionId: string
}

export type AuthorizedAccount = ApplicationIdentity & {
  accountId: string
  role: AccountRole
}

function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest()
}

export async function createApplicationSession(user: UserRow) {
  if (!user.email_verified_at) throw new Error('Email is not verified')
  const refreshToken = randomBytes(32).toString('base64url')
  const result = await query<{ id: string }>(
    `INSERT INTO app_private.sessions (user_id, refresh_hash, expires_at)
     VALUES ($1, $2, now() + interval '30 days') RETURNING id`,
    [user.id, tokenHash(refreshToken)]
  )
  const sessionId = result.rows[0].id
  return {
    accessToken: signAccessToken(user.id, sessionId, user.session_version),
    refreshToken,
  }
}

export async function resolveApplicationSession(accessToken: string | undefined): Promise<ApplicationIdentity | null> {
  if (!accessToken) return null
  const claims = verifyAccessToken(accessToken)
  if (!claims) return null
  const result = await query<UserRow & { session_id: string }>(
    `SELECT u.id, u.email, u.full_name, u.session_version, u.email_verified_at,
            s.id AS session_id
       FROM app_private.sessions s
       JOIN app_private.users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL
        AND s.expires_at > now()`,
    [claims.sid, claims.sub]
  )
  const row = result.rows[0]
  if (!row || !row.email_verified_at || row.session_version !== claims.sv) return null
  return { userId: row.id, email: row.email, fullName: row.full_name, sessionId: row.session_id }
}

export async function requireApplicationRole(
  accessToken: string | undefined,
  minimum: AccountRole = 'viewer'
): Promise<AuthorizedAccount> {
  const claims = accessToken ? verifyAccessToken(accessToken) : null
  if (!claims) throw new Error('Unauthorized')
  const result = await query<UserRow & {
    session_id: string
    account_id: string | null
    account_role: string | null
  }>(
    `SELECT u.id, u.email, u.full_name, u.session_version, u.email_verified_at,
            s.id AS session_id, p.account_id, p.account_role
       FROM app_private.sessions s
       JOIN app_private.users u ON u.id = s.user_id
       LEFT JOIN public.profiles p ON p.user_id = u.id
      WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL
        AND s.expires_at > now()`,
    [claims.sid, claims.sub]
  )
  const profile = result.rows[0]
  if (!profile || !profile.email_verified_at || profile.session_version !== claims.sv) {
    throw new Error('Unauthorized')
  }
  if (!profile.account_id || !isAccountRole(profile.account_role) || !hasMinRole(profile.account_role, minimum)) {
    throw new Error('Forbidden')
  }
  return {
    userId: profile.id, email: profile.email, fullName: profile.full_name,
    sessionId: profile.session_id, accountId: profile.account_id, role: profile.account_role,
  }
}

export async function rotateApplicationSession(refreshToken: string | undefined) {
  if (!refreshToken || !/^[A-Za-z0-9_-]{43}$/.test(refreshToken)) return null
  const nextRefresh = randomBytes(32).toString('base64url')
  const result = await transaction(async (client) => {
    const found = await client.query<UserRow & { session_id: string }>(
      `SELECT u.id, u.email, u.full_name, u.session_version, u.email_verified_at,
              s.id AS session_id
         FROM app_private.sessions s
         JOIN app_private.users u ON u.id = s.user_id
        WHERE s.refresh_hash = $1 AND s.revoked_at IS NULL
          AND s.expires_at > now()
        FOR UPDATE OF s`,
      [tokenHash(refreshToken)]
    )
    const row = found.rows[0]
    if (!row || !row.email_verified_at) return null
    await client.query(
      `UPDATE app_private.sessions
          SET refresh_hash = $1, expires_at = now() + interval '30 days'
        WHERE id = $2`,
      [tokenHash(nextRefresh), row.session_id]
    )
    return row
  })
  if (!result) return null
  return {
    accessToken: signAccessToken(result.id, result.session_id, result.session_version),
    refreshToken: nextRefresh,
    maxAge: REFRESH_DAYS * 24 * 60 * 60,
  }
}

export async function revokeApplicationSession(refreshToken: string | undefined) {
  if (!refreshToken || !/^[A-Za-z0-9_-]{43}$/.test(refreshToken)) return
  await query(
    'UPDATE app_private.sessions SET revoked_at = now() WHERE refresh_hash = $1 AND revoked_at IS NULL',
    [tokenHash(refreshToken)]
  )
}
