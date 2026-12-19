import { NextResponse, type NextRequest } from 'next/server'
import { requestApplicationPasswordReset } from '@/lib/auth/application-reset'
import { sameOrigin } from '@/lib/auth/application-http'
import { consumeAuthAttempt } from '@/lib/auth/application-rate-limit'
import { getClientIp } from '@/lib/rate-limit'
import { normalizeLoginEmail } from '@/lib/auth/application-login'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const email = body && typeof body === 'object' ? (body as { email?: unknown }).email : null
  if (typeof email !== 'string') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  if (!(await consumeAuthAttempt(`reset-ip:${getClientIp(request)}`, 5, 60))) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429 })
  }
  const normalized = normalizeLoginEmail(email)
  if (normalized && !(await consumeAuthAttempt(`reset-email:${normalized}`, 3, 60))) {
    return NextResponse.json({ ok: true })
  }
  try {
    await requestApplicationPasswordReset(email)
  } catch (error) {
    console.error('[app-auth/request-reset] failed', error)
    return NextResponse.json({ error: 'Email service is unavailable' }, { status: 503 })
  }
  return NextResponse.json({ ok: true })
}
