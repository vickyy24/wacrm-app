import { NextResponse, type NextRequest } from 'next/server'
import { loginWithPassword } from '@/lib/auth/application-login'
import { sameOrigin, setAuthCookies } from '@/lib/auth/application-http'
import { consumeAuthAttempt } from '@/lib/auth/application-rate-limit'
import { getClientIp } from '@/lib/rate-limit'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const { email, password } = body as { email?: unknown; password?: unknown }
  if (typeof email !== 'string' || typeof password !== 'string') {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  if (!(await consumeAuthAttempt(`login-ip:${getClientIp(request)}`, 50, 15))) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429 })
  }
  const tokens = await loginWithPassword(email, password)
  if (!tokens) return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
  const response = NextResponse.json({ ok: true })
  setAuthCookies(response, tokens.accessToken, tokens.refreshToken)
  return response
}
