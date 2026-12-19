import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { decrypt, encrypt, isLegacyFormat } from '../src/lib/whatsapp/encryption.ts'

const tables = [
  { name: 'whatsapp_config', columns: ['access_token', 'verify_token'] },
  { name: 'ai_configs', columns: ['api_key', 'embeddings_api_key'] },
  { name: 'webhook_endpoints', columns: ['secret'] },
] as const

function parseArgs(args: string[]) {
  let dryRun = false
  let batchSize = 200
  for (const arg of args) {
    if (arg === '--dry-run') dryRun = true
    else if (/^--batch-size=\d+$/.test(arg)) {
      batchSize = Number(arg.slice('--batch-size='.length))
      if (batchSize < 1 || batchSize > 1000) throw new Error('Batch size must be from 1 to 1000')
    } else throw new Error('Unknown argument: ' + arg)
  }
  return { dryRun, batchSize }
}

async function main() {
  const { dryRun, batchSize } = parseArgs(process.argv.slice(2))
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL is required')
  const url = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Invalid PostgreSQL URL')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const client = new pg.Client({
    connectionString,
    ssl: local ? false : { ca: readFileSync(join(process.cwd(), 'certs', 'supabase-ca.crt'), 'utf8'), rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
  })
  let failures = 0
  await client.connect()
  try {
    for (const table of tables) {
      let cursor: string | null = null
      let current = 0, rotated = 0, conflicts = 0
      for (;;) {
        const rows: Array<Record<string, string | null>> = (await client.query(
          'SELECT id, account_id, ' + table.columns.join(', ') + ' FROM public.' + table.name +
          ' WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2',
          [cursor, batchSize],
        )).rows
        for (const row of rows) {
          cursor = row.id
          for (const column of table.columns) {
            const value = row[column]
            if (!value) continue
            if (!isLegacyFormat(value)) { current++; continue }
            try {
              const replacement = encrypt(decrypt(value))
              if (dryRun) { rotated++; continue }
              const result = await client.query(
                'UPDATE public.' + table.name + ' SET ' + column + ' = $1 WHERE id = $2 AND account_id = $3 AND ' + column + ' = $4',
                [replacement, row.id, row.account_id, value],
              )
              if (result.rowCount) rotated++
              else conflicts++
            } catch {
              failures++
              console.error('Unable to rotate ' + table.name + ' row ' + row.id + ' column ' + column)
            }
          }
        }
        if (rows.length < batchSize) break
      }
      console.log(table.name + ': current ' + current + ', ' + (dryRun ? 'would rotate ' : 'rotated ') + rotated + ', conflicts ' + conflicts)
      if (conflicts) failures += conflicts
    }
  } finally {
    await client.end()
  }
  if (dryRun) console.log('Dry run completed. Nothing was written.')
  if (failures) process.exitCode = 1
}

main().catch(() => {
  console.error('Secret rotation failed. Check database connectivity and encryption configuration.')
  process.exitCode = 1
})
