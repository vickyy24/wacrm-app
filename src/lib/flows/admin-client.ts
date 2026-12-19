import 'server-only'
import { createApplicationPostgresClient } from '@/lib/db/application-postgres-client'

export function supabaseAdmin() {
  return createApplicationPostgresClient()
}
