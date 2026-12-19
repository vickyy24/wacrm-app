import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

if (!process.env.DEPLOY_DATABASE_URL) throw new Error('DEPLOY_DATABASE_URL is required')
const client = new pg.Client({
  connectionString: process.env.DEPLOY_DATABASE_URL,
  ssl: { ca: readFileSync(join(process.cwd(), 'certs', 'supabase-ca.crt'), 'utf8'), rejectUnauthorized: true },
  connectionTimeoutMillis: 10000,
})

let began = false
try {
  await client.connect()
  const state = await client.query(`SELECT to_regclass('public.profiles') AS profiles,
    to_regclass('app_private.users') AS users,
    to_regclass('supabase_migrations.schema_migrations') AS history`)
  if (state.rows[0].users) {
    if ((!process.argv.includes('--preflight') && !process.argv.includes('--verify')) || !state.rows[0].history) {
      throw new Error('Application identity already exists; verify migration history before proceeding')
    }
    const applied = await client.query("SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '071'")
    if (!applied.rowCount) throw new Error('Identity exists without its migration history entry')
    if (process.argv.includes('--verify')) {
      await client.query(readFileSync(join(process.cwd(), 'supabase', 'ci', 'verify-schema.sql'), 'utf8'))
      console.log('Deployed schema verification passed')
    } else {
      console.log('Identity migration already applied')
    }
  } else if (!state.rows[0].profiles) {
    if (!process.argv.includes('--preflight')) throw new Error('Apply migrations 001 through 070 first')
    const check = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'validate-migrations-rollback.mjs')], {
      stdio: 'inherit', shell: false,
    })
    if (check.error) throw check.error
    if (check.status !== 0) throw new Error('Fresh database validation failed')
  } else {
  await client.query('BEGIN')
  began = true
  await client.query("SET LOCAL lock_timeout = '5s'")
  await client.query("SET LOCAL statement_timeout = '30s'")
  await client.query(readFileSync(join(process.cwd(), 'supabase', 'migrations', '071_application_identity.sql'), 'utf8'))
  await client.query(readFileSync(join(process.cwd(), 'supabase', 'ci', 'verify-schema.sql'), 'utf8'))

  const suffix = randomUUID()
  const legacyId = randomUUID()
  await client.query(
    'INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)',
    [legacyId, `legacy-${suffix}@example.invalid`, { full_name: 'Legacy test' }],
  )
  const app = await client.query(
    `INSERT INTO app_private.users (email, full_name, password_hash, email_verified_at)
     VALUES ($1, 'App test', 'test-only', now()) RETURNING id`,
    [`app-${suffix}@example.invalid`],
  )
  const appId = app.rows[0].id
  const profiles = await client.query(
    'SELECT user_id, account_id, account_role FROM public.profiles WHERE user_id = ANY($1::uuid[])',
    [[legacyId, appId]],
  )
  const legacy = profiles.rows.find(row => row.user_id === legacyId)
  const current = profiles.rows.find(row => row.user_id === appId)
  if (!legacy?.account_id || !current?.account_id || legacy.account_id === current.account_id ||
      legacy.account_role !== 'owner' || current.account_role !== 'owner') {
    throw new Error('Legacy or application account bootstrap failed')
  }
  const before = await client.query('SELECT count(*)::int AS n FROM app_private.identities')
  await client.query(
    `INSERT INTO app_private.users (email, full_name, password_hash) VALUES ($1, 'Duplicate', 'test-only')
     ON CONFLICT DO NOTHING`, [`app-${suffix}@example.invalid`],
  )
  const after = await client.query('SELECT count(*)::int AS n FROM app_private.identities')
  if (before.rows[0].n !== after.rows[0].n) throw new Error('Duplicate signup left an orphan identity')

  await client.query(
    `INSERT INTO public.contacts (user_id, account_id, name, phone)
     VALUES ($1, $2, 'Legacy test', '+15550001111'), ($3, $4, 'App test', '+15550002222')`,
    [legacyId, legacy.account_id, appId, current.account_id],
  )
  await client.query('SET CONSTRAINTS ALL IMMEDIATE')
  for (const [role, userId, accountId] of [
    ['authenticated', legacyId, legacy.account_id], ['app_runtime', appId, current.account_id],
  ]) {
    await client.query(`SET LOCAL ROLE ${role}`)
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [userId])
    await client.query("SELECT set_config('request.jwt.claim.role', 'authenticated', true)")
    const visible = await client.query(
      'SELECT account_id FROM public.contacts WHERE account_id = ANY($1::uuid[])',
      [[legacy.account_id, current.account_id]],
    )
    if (visible.rowCount !== 1 || visible.rows[0].account_id !== accountId) {
      throw new Error(`Account isolation failed for ${role}`)
    }
    await client.query('RESET ROLE')
  }
  console.log('Application and legacy signup, duplicate handling, and RLS validated')
  }
} finally {
  if (began) await client.query('ROLLBACK')
  await client.end().catch(() => {})
}
