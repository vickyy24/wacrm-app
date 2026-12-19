import { NextResponse, type NextRequest } from 'next/server'
import { rotateApplicationSession } from '@/lib/auth/application-session'
import { REFRESH_COOKIE, sameOrigin, setAuthCookies } from '@/lib/auth/application-http'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const tokens = await rotateApplicationSession(request.cookies.get(REFRESH_COOKIE)?.value)
  if (!tokens) {
    // Another tab may have rotated the shared cookie already. Do not send
    // Set-Cookie deletions that could overwrite its successful response.
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const response = NextResponse.json({ ok: true })
  setAuthCookies(response, tokens.accessToken, tokens.refreshToken)
  return response
}
