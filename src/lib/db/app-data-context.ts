import 'server-only'
import type { PoolClient } from 'pg'
import type { AuthorizedAccount } from '@/lib/auth/application-session'
import { transaction } from './pool'

export async function withApplicationDataRole<T>(
  identity: AuthorizedAccount,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return transaction(async client => {
    await client.query('SET LOCAL ROLE app_runtime')
    await client.query(
      "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)",
      [identity.userId],
    )
    return work(client)
  })
}
