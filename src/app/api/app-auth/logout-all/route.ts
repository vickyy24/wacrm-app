import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, clearAuthCookies, sameOrigin } from '@/lib/auth/application-http'
import { resolveApplicationSession } from '@/lib/auth/application-session'
import { revokeAllApplicationSessions } from '@/lib/auth/application-credentials'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const identity = await resolveApplicationSession(request.cookies.get(ACCESS_COOKIE)?.value)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  await revokeAllApplicationSessions(identity)
  const response = NextResponse.json({ ok: true })
  clearAuthCookies(response)
  return response
}
