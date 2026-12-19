import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The reviewed transition keeps legacy grants and signup working. A change
// to this migration requires another review before it can be deployed.
if (process.argv.includes('--apply')) {
  const path = fileURLToPath(new URL('../supabase/migrations/071_application_identity.sql', import.meta.url))
  const hash = createHash('sha256').update(readFileSync(path, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
  if (hash !== '62f5c1d1af48b125c05f66a6aac06d32ded3ef4f1daee56e25e57dfe2db29dfd') {
    throw new Error('Identity migration changed. Review and validate it before deploying')
  }
}

const databaseUrl = process.env.DEPLOY_DATABASE_URL
if (!databaseUrl) {
  console.error('DEPLOY_DATABASE_URL is required')
  process.exit(1)
}

const parsed = new URL(databaseUrl)
if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
  throw new Error('DEPLOY_DATABASE_URL must be a PostgreSQL URL')
}

const supabase = fileURLToPath(new URL('../node_modules/supabase/dist/supabase.js', import.meta.url))
const run = (args) => {
  const result = spawnSync(process.execPath, [supabase, ...args], { stdio: 'inherit', shell: false })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run(['db', 'push', '--db-url', databaseUrl, '--dry-run'])
if (process.argv.includes('--apply')) {
  const validator = fileURLToPath(new URL('./validate-identity-transition.mjs', import.meta.url))
  const check = spawnSync(process.execPath, [validator, '--preflight'], { stdio: 'inherit', shell: false })
  if (check.error) throw check.error
  if (check.status !== 0) process.exit(check.status ?? 1)
  run(['db', 'push', '--db-url', databaseUrl, '--yes'])
  const verify = spawnSync(process.execPath, [validator, '--verify'], { stdio: 'inherit', shell: false })
  if (verify.error) throw verify.error
  if (verify.status !== 0) process.exit(verify.status ?? 1)
} else {
  console.log('Dry run complete. Pass --apply to apply and verify migrations.')
}
