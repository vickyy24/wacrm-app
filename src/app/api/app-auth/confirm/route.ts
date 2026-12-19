import { NextResponse, type NextRequest } from 'next/server'
import { confirmApplicationEmail } from '@/lib/auth/application-registration'
import { sameOrigin } from '@/lib/auth/application-http'

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const token = body && typeof body === 'object' ? (body as { token?: unknown }).token : null
  if (typeof token !== 'string') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const confirmed = await confirmApplicationEmail(token)
  if (!confirmed) return NextResponse.json({ error: 'Link expired or invalid' }, { status: 400 })
  return NextResponse.json({ ok: true })
}
