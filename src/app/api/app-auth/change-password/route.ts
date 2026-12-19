import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin, setAuthCookies } from '@/lib/auth/application-http'
import { resolveApplicationSession } from '@/lib/auth/application-session'
import { changeApplicationPassword } from '@/lib/auth/application-credentials'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const identity = await resolveApplicationSession(request.cookies.get(ACCESS_COOKIE)?.value)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const { currentPassword, nextPassword } = body as Record<string, unknown>
  if (typeof currentPassword !== 'string' || typeof nextPassword !== 'string') {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  try {
    const tokens = await changeApplicationPassword(identity, currentPassword, nextPassword)
    if (!tokens) return NextResponse.json({ error: 'Current password is incorrect or too many attempts' }, { status: 400 })
    const response = NextResponse.json({ ok: true })
    setAuthCookies(response, tokens.accessToken, tokens.refreshToken)
    return response
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Password must')) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    throw error
  }
}
