import 'server-only'
import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import type { AccountRole } from '@/lib/auth/roles'

export async function requireWhatsappAccount(request: NextRequest, minimum: AccountRole = 'viewer', mutation = false) {
  if (mutation && !sameOrigin(request)) throw new Error('Invalid origin')
  return requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, minimum)
}

export function whatsappAccountError(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const status = message === 'Unauthorized' ? 401 : message === 'Forbidden' || message === 'Invalid origin' ? 403 : 500
  if (status === 500) console.error('[whatsapp] request failed:', message || 'unknown error')
  return NextResponse.json({ error: status === 500 ? 'WhatsApp request unavailable' : message }, { status })
}
