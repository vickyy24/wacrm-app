import 'server-only'
import { createHash } from 'node:crypto'
import { query } from '@/lib/db/pool'
import { createApplicationSession } from './application-session'
import { hashPassword, verifyPassword } from './password'
import { consumeAuthAttempt } from './application-rate-limit'

const WINDOW_MINUTES = 15
const MAX_ATTEMPTS = 10
let dummyHash: Promise<string> | undefined

export function normalizeLoginEmail(value: string): string | null {
  const email = value.trim().toLowerCase()
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return email
}

function attemptKey(email: string): Buffer {
  return createHash('sha256').update(`login:${email}`).digest()
}

export async function loginWithPassword(emailInput: string, password: string) {
  const email = normalizeLoginEmail(emailInput)
  if (!email || password.length > 1024) return null
  if (!(await consumeAuthAttempt(`login:${email}`, MAX_ATTEMPTS, WINDOW_MINUTES))) return null

  const result = await query<{
    id: string
    email: string
    full_name: string
    password_hash: string
    email_verified_at: Date | null
    session_version: number
  }>(
    `SELECT id, email, full_name, password_hash, email_verified_at, session_version
       FROM app_private.users WHERE lower(email) = $1`,
    [email]
  )
  const user = result.rows[0]
  dummyHash ??= hashPassword('dummy password for absent accounts')
  const valid = await verifyPassword(password, user?.password_hash ?? (await dummyHash))
  if (!user || !valid || !user.email_verified_at) return null
  await query('DELETE FROM app_private.login_attempts WHERE subject_hash = $1', [attemptKey(email)])
  return createApplicationSession(user)
}

export const LOGIN_WINDOW_MINUTES = WINDOW_MINUTES
export const LOGIN_MAX_ATTEMPTS = MAX_ATTEMPTS
