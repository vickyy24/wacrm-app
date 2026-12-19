import 'server-only'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'

let pool: Pool | undefined

function connectionPool(): Pool {
  if (pool) return pool
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL is required')
  const url = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must be a PostgreSQL URL')
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
  if (process.env.NODE_ENV === 'production' && local) {
    throw new Error('Production DATABASE_URL cannot point to localhost')
  }
  const configuredMax = Number(process.env.DATABASE_POOL_MAX ?? 5)
  if (!Number.isInteger(configuredMax) || configuredMax < 1 || configuredMax > 20) {
    throw new Error('DATABASE_POOL_MAX must be an integer between 1 and 20')
  }
  pool = new Pool({
    connectionString,
    max: configuredMax,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
    ssl: local ? false : {
      ca: readFileSync(join(process.cwd(), 'certs', 'supabase-ca.crt'), 'utf8'),
      rejectUnauthorized: true,
    },
  })
  pool.on('error', error => console.error('[database pool] idle connection failed:', error.message))
  return pool
}

export function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  values: readonly unknown[] = []
): Promise<QueryResult<T>> {
  return connectionPool().query<T>(sql, [...values])
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await connectionPool().connect()
  let discard: Error | undefined
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      discard = rollbackError instanceof Error ? rollbackError : new Error('Rollback failed')
    }
    throw error
  } finally {
    client.release(discard)
  }
}
