import { NextResponse, type NextRequest } from 'next/server'
import { requireWhatsappAccount, whatsappAccountError } from '@/lib/whatsapp/account-context'
import { query, transaction } from '@/lib/db/pool'
import { sendReactionMessage } from '@/lib/whatsapp/meta-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { resolveContactSendTarget } from '@/lib/whatsapp/wa-identity'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest) {
  try {
    const { accountId, userId } = await requireWhatsappAccount(request, 'agent', true)
    const limit = checkRateLimit(`react:${userId}`, RATE_LIMITS.react)
    if (!limit.success) return rateLimitResponse(limit)
    const body = await request.json().catch(() => null)
    if (!body || typeof body.message_id !== 'string' || !UUID.test(body.message_id) ||
        typeof body.emoji !== 'string' || body.emoji.length > 64) {
      return NextResponse.json({ error: 'A message ID and emoji are required' }, { status: 400 })
    }
    const target = (await query<{
      id: string; conversation_id: string; message_id: string | null; phone: string | null; wa_user_id: string | null
    }>(`SELECT m.id, m.conversation_id, m.message_id, p.phone, p.wa_user_id
       FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id
       JOIN public.contacts p ON p.id = c.contact_id AND p.account_id = c.account_id
       WHERE m.id = $1 AND c.account_id = $2`, [body.message_id, accountId])).rows[0]
    if (!target) return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    const recipient = resolveContactSendTarget(target)
    if (!target.message_id || !recipient) return NextResponse.json({ error: 'Message cannot be reacted to' }, { status: 400 })
    const config = (await query<{ phone_number_id: string; access_token: string }>(
      "SELECT phone_number_id, access_token FROM public.whatsapp_config WHERE account_id = $1 AND status = 'connected'", [accountId],
    )).rows[0]
    if (!config) return NextResponse.json({ error: 'Connect WhatsApp in Settings first' }, { status: 400 })
    try {
      await sendReactionMessage({ phoneNumberId: config.phone_number_id, accessToken: decrypt(config.access_token),
        to: recipient.target, targetMessageId: target.message_id, emoji: body.emoji })
    } catch (error) {
      console.error('[whatsapp/react] Meta request failed:', error instanceof Error ? error.message : 'unknown error')
      return NextResponse.json({ error: 'WhatsApp could not apply the reaction' }, { status: 502 })
    }
    try {
      await transaction(async client => {
        await client.query('SELECT id FROM public.messages WHERE id = $1 FOR UPDATE', [target.id])
        await client.query("DELETE FROM public.message_reactions WHERE message_id = $1 AND actor_type = 'agent'", [target.id])
        if (body.emoji) await client.query(
          `INSERT INTO public.message_reactions (message_id, conversation_id, actor_type, actor_id, emoji)
           VALUES ($1, $2, 'agent', $3, $4)`, [target.id, target.conversation_id, userId, body.emoji],
        )
      })
    } catch {
      return NextResponse.json({ error: 'WhatsApp applied the reaction, but saving it failed' }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (error) {
    return whatsappAccountError(error)
  }
}
