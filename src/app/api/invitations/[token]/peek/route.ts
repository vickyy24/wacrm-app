import { NextResponse } from 'next/server'
import { hashInviteToken } from '@/lib/auth/invitations'
import { query } from '@/lib/db/pool'
import { checkRateLimit, getClientIp, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const limit = checkRateLimit(`peek:${getClientIp(request)}`, RATE_LIMITS.invitationPeek)
  if (!limit.success) return rateLimitResponse(limit)
  const { token } = await params
  if (!/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) {
    return NextResponse.json({ ok: false, reason: 'not_found' }, { status: 404 })
  }

  try {
    const result = await query<{ invitation: unknown }>(
      'SELECT public.peek_invitation($1) AS invitation', [hashInviteToken(token)],
    )
    return NextResponse.json(result.rows[0]?.invitation ?? { ok: false, reason: 'not_found' }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[peek invitation] unavailable', error instanceof Error ? error.message : 'database error')
    return NextResponse.json({ ok: false, reason: 'server_error' }, { status: 500 })
  }
}
