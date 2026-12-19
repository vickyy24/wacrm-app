import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { checkMigrationManifest } from './migration-manifest.mjs'
import { migrationTarget } from './migration-target.mjs'

const production = process.env.VERCEL_ENV === 'production' || process.env.WACRM_DEPLOY_MIGRATIONS === '1'
const apply = production || process.argv.includes('--apply')
const check = process.argv.includes('--check')

if (apply || check) {
  const manifest = checkMigrationManifest()
  const url = migrationTarget(process.env.DEPLOY_DATABASE_URL, process.env.DATABASE_URL, production)
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname)
  const client = new pg.Client({
    connectionString: url,
    ssl: local ? false : { ca: readFileSync(join(process.cwd(), 'certs', 'supabase-ca.crt'), 'utf8'), rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
  })
  let connectionLost = false
  client.on('error', () => { connectionLost = true })
  let locked = false
  try {
    await client.connect()
    const deadline = Date.now() + 120000
    while (!locked && Date.now() < deadline) {
      locked = (await client.query('SELECT pg_try_advisory_lock(6102841741092261::bigint) AS locked')).rows[0].locked
      if (!locked) await new Promise(resolve => setTimeout(resolve, 2000))
    }
    if (!locked) throw new Error('Timed out waiting for the migration lock')
    const history = (await client.query("SELECT to_regclass('supabase_migrations.schema_migrations') AS history")).rows[0].history
    const applied = history
      ? (await client.query('SELECT version FROM supabase_migrations.schema_migrations')).rows.map(row => row.version)
      : []
    const versions = Object.keys(manifest)
    const unknown = applied.filter(version => !Object.hasOwn(manifest, version))
    if (unknown.length) throw new Error('Database has migrations absent from this release. Review before deploying')
    const pending = versions.filter(version => !applied.includes(version))
    if (pending.length && check) throw new Error('Pending migrations: ' + pending.join(', '))
    const env = { ...process.env, DEPLOY_DATABASE_URL: url }
    const run = args => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, { env, stdio: 'inherit' })
      const heartbeat = setInterval(() => {
        client.query('SELECT 1').catch(() => { connectionLost = true; child.kill() })
      }, 15000)
      child.once('error', error => { clearInterval(heartbeat); reject(error) })
      child.once('exit', code => {
        clearInterval(heartbeat)
        if (connectionLost || code !== 0) reject(new Error('Migration command failed'))
        else resolve()
      })
    })
    if (pending.length) {
      console.log('Applying ' + pending.length + ' pending migration(s)')
      await run(['scripts/deploy-migrations.mjs', '--apply'])
    } else {
      console.log('Database migrations are up to date')
      await run(['scripts/validate-identity-transition.mjs', '--verify'])
    }
    if (connectionLost) throw new Error('Migration lock connection was lost')
  } finally {
    if (locked && !connectionLost) await client.query('SELECT pg_advisory_unlock(6102841741092261::bigint)').catch(() => {})
    await client.end().catch(() => {})
  }
} else {
  console.log('Production database preparation skipped outside production')
}
