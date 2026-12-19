import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

const connectionString = process.env.DEPLOY_DATABASE_URL
if (!connectionString) throw new Error('DEPLOY_DATABASE_URL is required')

const client = new pg.Client({
  connectionString,
  ssl: {
    ca: readFileSync(join(process.cwd(), 'certs', 'supabase-ca.crt'), 'utf8'),
    rejectUnauthorized: true,
  },
  connectionTimeoutMillis: 10000,
})

let began = false
try {
  await client.connect()
  const preflight = await client.query("SELECT to_regclass('public.contacts') AS contacts")
  if (preflight.rows[0].contacts) {
    throw new Error('Rollback validation is limited to a fresh, empty project')
  }
  await client.query('BEGIN')
  began = true
  await client.query("SET LOCAL lock_timeout = '5s'")
  await client.query("SET LOCAL statement_timeout = '60s'")

  const migrations = readdirSync(join(process.cwd(), 'supabase', 'migrations'))
    .filter(name => /^\d+_.*\.sql$/.test(name)).sort()
  for (const name of migrations) {
    const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', name), 'utf8')
    await client.query(sql)
    console.log(`Validated ${name}`)
  }
  await client.query(readFileSync(join(process.cwd(), 'supabase', 'ci', 'verify-schema.sql'), 'utf8'))
  console.log('Schema assertions passed')

  const users = await client.query(
    `INSERT INTO app_private.users (email, full_name, password_hash)
     VALUES ('rls-one@example.invalid', 'One', 'test-only'),
            ('rls-two@example.invalid', 'Two', 'test-only')
     RETURNING id`,
  )
  const [firstUser, secondUser] = users.rows.map(row => row.id)
  const profiles = await client.query(
    'SELECT user_id, account_id FROM public.profiles WHERE user_id = ANY($1::uuid[])',
    [[firstUser, secondUser]],
  )
  if (profiles.rowCount !== 2) throw new Error('Application signup did not bootstrap both profiles')
  const firstAccount = profiles.rows.find(row => row.user_id === firstUser)?.account_id
  const secondAccount = profiles.rows.find(row => row.user_id === secondUser)?.account_id
  if (!firstAccount || !secondAccount || firstAccount === secondAccount) {
    throw new Error('Application signup did not isolate accounts')
  }
  await client.query(
    `INSERT INTO public.contacts (user_id, account_id, name, phone)
     VALUES ($1, $2, 'First', '+15550001111'), ($3, $4, 'Second', '+15550002222')`,
    [firstUser, firstAccount, secondUser, secondAccount],
  )
  await client.query('SET LOCAL ROLE app_runtime')
  await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [firstUser])
  await client.query("SELECT set_config('request.jwt.claim.role', 'authenticated', true)")
  const visible = await client.query('SELECT account_id FROM public.contacts')
  if (visible.rowCount !== 1 || visible.rows[0].account_id !== firstAccount) {
    throw new Error('Application RLS exposed another account or hid the caller account')
  }
  const dashboard = await client.query(
    "SELECT public.dashboard_overview(7, 'UTC') AS overview",
  )
  if (dashboard.rows[0]?.overview?.setup?.memberCount !== 1 ||
      dashboard.rows[0]?.overview?.setup?.hasContacts !== true) {
    throw new Error('Application dashboard did not return caller-scoped data')
  }
  await client.query('SAVEPOINT denied_insert')
  try {
    await client.query(
      `INSERT INTO public.contacts (user_id, account_id, name, phone)
       VALUES ($1, $2, 'Forbidden', '+15550003333')`,
      [firstUser, secondAccount],
    )
    throw new Error('Application RLS allowed a cross-account insert')
  } catch (error) {
    if (error?.code !== '42501') throw error
    await client.query('ROLLBACK TO SAVEPOINT denied_insert')
  }
  console.log('Application bootstrap, contact RLS, and dashboard RPC passed')
} finally {
  let rollbackError
  if (began) {
    try {
      await client.query('ROLLBACK')
      const state = await client.query("SELECT to_regclass('public.contacts') AS contacts")
      if (state.rows[0].contacts) throw new Error('Validation rollback left CRM tables behind')
      console.log('Rolled back validation transaction; public schema remains empty')
    } catch (error) {
      rollbackError = error
    }
  }
  await client.end().catch(() => {})
  if (rollbackError) throw rollbackError
}
