import { randomBytes, scrypt as scryptCallback } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'

const { Pool } = pg
const scrypt = promisify(scryptCallback)
const email = (process.env.WACRM_OWNER_EMAIL ?? '').trim().toLowerCase()
const fullName = (process.env.WACRM_OWNER_NAME ?? '').trim()
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
  throw new Error('Set WACRM_OWNER_EMAIL to a valid email address')
}
if (!fullName || fullName.length > 200) {
  throw new Error('Set WACRM_OWNER_NAME to a name up to 200 characters')
}

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL is required')
const connection = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(connection.protocol)) {
  throw new Error('DATABASE_URL must be a PostgreSQL URL')
}
const local = ['localhost', '127.0.0.1', '::1'].includes(connection.hostname)
const pool = new Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 5000,
  ssl: local ? false : {
    ca: readFileSync(join(process.cwd(), 'certs', 'supabase-ca.crt'), 'utf8'),
    rejectUnauthorized: true,
  },
})

const password = `WACRM-${randomBytes(32).toString('base64url')}`
const salt = randomBytes(16)
const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 })
const passwordHash = `scrypt:16384:8:1:${salt.toString('base64url')}:${Buffer.from(key).toString('base64url')}`
const client = await pool.connect()
let committed = false
try {
  await client.query('BEGIN')
  const schema = await client.query(`
    SELECT to_regclass('app_private.users') AS users,
           to_regclass('public.profiles') AS profiles,
           to_regclass('public.accounts') AS accounts,
           EXISTS (
             SELECT 1 FROM pg_trigger
              WHERE tgname = 'on_app_user_created' AND NOT tgisinternal
           ) AS bootstrap_ready
  `)
  const ready = schema.rows[0]
  if (!ready.users || !ready.profiles || !ready.accounts || !ready.bootstrap_ready) {
    throw new Error('Application identity migrations are not fully applied; no account was created')
  }

  const existing = await client.query(
    'SELECT id FROM app_private.users WHERE lower(email) = $1', [email],
  )
  if (existing.rowCount) throw new Error('An application account already exists for this email; refusing to replace its password')

  const created = await client.query(
    `INSERT INTO app_private.users (email, full_name, password_hash, email_verified_at)
     VALUES ($1, $2, $3, now()) RETURNING id`,
    [email, fullName, passwordHash],
  )
  const owner = await client.query(
    `SELECT p.account_role, a.owner_user_id
       FROM public.profiles p
       JOIN public.accounts a ON a.id = p.account_id
      WHERE p.user_id = $1`,
    [created.rows[0].id],
  )
  if (owner.rowCount !== 1 || owner.rows[0].account_role !== 'owner' || owner.rows[0].owner_user_id !== created.rows[0].id) {
    throw new Error('Owner account bootstrap check failed; transaction rolled back')
  }
  await client.query('COMMIT')
  committed = true
  console.log(`Owner account created for ${email} (${fullName}).`)
  console.log('Sign in with this password (shown once):')
  console.log(password)
  console.log('No email was sent. Save the password securely; it is not stored in a file.')
  if (process.argv.includes('--check-local-login')) {
    const origin = 'http://localhost:3001'
    try {
      const response = await fetch(`${origin}/api/app-auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(30000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]).join('; ')
      const logout = await fetch(`${origin}/api/app-auth/logout`, {
        method: 'POST', headers: { origin, cookie: cookies }, signal: AbortSignal.timeout(30000),
      })
      console.log(`Local login verified. Test session logout returned HTTP ${logout.status}.`)
    } catch (error) {
      console.log(`Account created, but local login check failed: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
  }
} finally {
  if (!committed) await client.query('ROLLBACK').catch(() => {})
  client.release()
  await pool.end()
}
