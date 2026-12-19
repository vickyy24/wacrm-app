import { NextResponse, type NextRequest } from 'next/server'
import { registerApplicationUser } from '@/lib/auth/application-registration'
import { sameOrigin } from '@/lib/auth/application-http'
import { consumeAuthAttempt } from '@/lib/auth/application-rate-limit'
import { getClientIp } from '@/lib/rate-limit'
import { normalizeLoginEmail } from '@/lib/auth/application-login'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const { email, password, fullName, invitationToken } = body as Record<string, unknown>
  if (typeof invitationToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(invitationToken)) {
    return NextResponse.json({ error: 'A valid workspace invitation is required' }, { status: 403 })
  }
  if (typeof email !== 'string' || typeof password !== 'string' || typeof fullName !== 'string') {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  if (!(await consumeAuthAttempt(`register-ip:${getClientIp(request)}`, 5, 60))) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429 })
  }
  const normalized = normalizeLoginEmail(email)
  if (normalized && !(await consumeAuthAttempt(`register-email:${normalized}`, 3, 60))) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429 })
  }
  try {
    await registerApplicationUser(email, password, fullName, invitationToken)
  } catch (error) {
    if (error instanceof Error && error.message === 'Invitation required or expired') {
      return NextResponse.json({ error: 'A valid workspace invitation is required' }, { status: 403 })
    }
    if (error instanceof Error && (error.message === 'Invalid registration fields' || error.message.startsWith('Password must'))) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    console.error('[app-auth/register] registration failed', error instanceof Error ? error.message : 'unknown error')
    return NextResponse.json({ error: 'Registration is unavailable' }, { status: 503 })
  }
  return NextResponse.json({ ok: true, message: 'Check your email to confirm your account' })
}
