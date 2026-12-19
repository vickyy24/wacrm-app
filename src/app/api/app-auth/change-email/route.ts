import { NextResponse, type NextRequest } from 'next/server'
import { requestApplicationEmailChange } from '@/lib/auth/application-email-change'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { resolveApplicationSession } from '@/lib/auth/application-session'
import { consumeAuthAttempt } from '@/lib/auth/application-rate-limit'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const identity = await resolveApplicationSession(request.cookies.get(ACCESS_COOKIE)?.value)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const email = (body as { email?: unknown }).email
  if (typeof email !== 'string') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  if (!(await consumeAuthAttempt(`email-change:${identity.userId}`, 5, 60))) {
    return NextResponse.json({ error: 'Too many attempts' }, { status: 429 })
  }

  try {
    await requestApplicationEmailChange(identity, email)
    return NextResponse.json({ ok: true })
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid email address') {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error instanceof Error && error.message === 'Email is already in use') {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    console.error('[app-auth/change-email] request failed', error)
    return NextResponse.json({ error: 'Email service is unavailable' }, { status: 503 })
  }
}
