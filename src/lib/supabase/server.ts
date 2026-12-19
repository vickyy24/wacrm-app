import 'server-only'
import { cookies } from 'next/headers'
import { ACCESS_COOKIE } from '@/lib/auth/application-http'
import { requireApplicationRole, resolveApplicationSession, type AuthorizedAccount } from '@/lib/auth/application-session'
import { createApplicationPostgresClient } from '@/lib/db/application-postgres-client'

export async function createClient() {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value
  const session = await resolveApplicationSession(token)
  let identity: AuthorizedAccount | null = null
  if (session) {
    try {
      identity = await requireApplicationRole(token)
    } catch (error) {
      if (!(error instanceof Error) || !['Unauthorized', 'Forbidden'].includes(error.message)) throw error
    }
  }
  const client = createApplicationPostgresClient(identity)
  const user = session ? {
    id: session.userId, email: session.email, aud: 'authenticated', role: 'authenticated',
    user_metadata: { full_name: session.fullName }, app_metadata: {},
    created_at: '',
  } : null
  return Object.assign(client, {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
  })
}
