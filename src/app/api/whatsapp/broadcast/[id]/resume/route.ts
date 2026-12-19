import { after, NextRequest, NextResponse } from 'next/server'
import { requireWhatsappAccount, whatsappAccountError } from '@/lib/whatsapp/account-context'
import { claimApplicationBroadcast, deliverApplicationBroadcast } from '@/lib/whatsapp/application-broadcast'
import { BroadcastError } from '@/lib/whatsapp/broadcast-core'
import { RESUME_SCOPES, type ResumeScope } from '@/lib/whatsapp/broadcast-resume'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export const maxDuration = 300

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireWhatsappAccount(request, 'agent', true)
    const limit = checkRateLimit(`broadcast-resume:${userId}`, RATE_LIMITS.broadcast)
    if (!limit.success) return rateLimitResponse(limit)
    const { id } = await params
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid broadcast ID' }, { status: 400 })
    }
    const body = await request.json().catch(() => ({}))
    const scope: ResumeScope = RESUME_SCOPES.includes(body?.scope) ? body.scope : 'pending'
    const { plan, lockedAt, remaining, unsendable } = await claimApplicationBroadcast(accountId, id, scope)
    after(async () => {
      try { await deliverApplicationBroadcast(plan, lockedAt) }
      catch (error) { console.error('[broadcast-resume] delivery failed:', error instanceof Error ? error.message : 'unknown error') }
    })
    return NextResponse.json({ success: true, broadcast_id: id, scope, resuming: plan.planned.length, remaining, unsendable }, { status: 202 })
  } catch (error) {
    if (error instanceof BroadcastError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    return whatsappAccountError(error)
  }
}
