import { NextResponse, type NextRequest } from 'next/server'
import { revokeApplicationSession } from '@/lib/auth/application-session'
import { REFRESH_COOKIE, clearAuthCookies, sameOrigin } from '@/lib/auth/application-http'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  await revokeApplicationSession(request.cookies.get(REFRESH_COOKIE)?.value)
  const response = NextResponse.json({ ok: true })
  clearAuthCookies(response)
  return response
}
