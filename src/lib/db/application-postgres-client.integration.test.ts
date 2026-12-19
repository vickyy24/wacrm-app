import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createApplicationPostgresClient } from './application-postgres-client'

describe.skipIf(!process.env.WACRM_DATABASE_INTEGRATION)('application PostgreSQL client', () => {
  it('reads and projects related rows through PostgreSQL', async () => {
    const db = createApplicationPostgresClient()
    const { data, error } = await db.from('conversations').select('id, contacts(name, phone)').limit(1)
    expect(error).toBeNull()
    expect(Array.isArray(data)).toBe(true)
  })

  it('keeps an unlinked identity outside other accounts', async () => {
    const db = createApplicationPostgresClient({
      userId: randomUUID(), accountId: randomUUID(), sessionId: randomUUID(),
      email: 'test@example.invalid', fullName: 'Test', role: 'viewer',
    })
    const { data, error } = await db.from('contacts').select('id').limit(1)
    expect(error).toBeNull()
    expect(data).toEqual([])
  })

  it('rejects unauthenticated access and unknown tables', async () => {
    const noSession = createApplicationPostgresClient(null)
    expect((await noSession.from('contacts').select('id')).error).toBeTruthy()
    const db = createApplicationPostgresClient()
    expect((await db.from('users').select('*')).error).toBeTruthy()
  })

  it('parameterizes filters and validates mutation columns', async () => {
    const db = createApplicationPostgresClient()
    const missing = await db.from('contacts').update({ name: 'test' }).eq('id', randomUUID()).select('id')
    expect(missing.error).toBeNull()
    expect(missing.data).toEqual([])
    const invalid = await db.from('contacts').select('id').eq('id; drop table contacts', 'x')
    expect(invalid.error).toBeTruthy()
  })
})
