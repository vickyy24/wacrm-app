import { NextResponse, type NextRequest } from 'next/server'
import { resolveApplicationSession } from '@/lib/auth/application-session'
import { ACCESS_COOKIE } from '@/lib/auth/application-http'

export async function GET(request: NextRequest) {
  const identity = await resolveApplicationSession(request.cookies.get(ACCESS_COOKIE)?.value)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json({ user: { id: identity.userId, email: identity.email, fullName: identity.fullName } })
}
