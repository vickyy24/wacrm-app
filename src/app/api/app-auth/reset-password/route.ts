import { NextResponse, type NextRequest } from 'next/server'
import { resetApplicationPassword } from '@/lib/auth/application-reset'
import { sameOrigin } from '@/lib/auth/application-http'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const { token, password } = body as { token?: unknown; password?: unknown }
  if (typeof token !== 'string' || typeof password !== 'string') {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  try {
    const changed = await resetApplicationPassword(token, password)
    if (!changed) return NextResponse.json({ error: 'Link expired or invalid' }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Password must')) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    throw error
  }
}
