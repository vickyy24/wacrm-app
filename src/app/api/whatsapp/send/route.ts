import { NextResponse, type NextRequest } from 'next/server'
import { query } from '@/lib/db/pool'
import { requireWhatsappAccount, whatsappAccountError } from '@/lib/whatsapp/account-context'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { SendMessageError, validateSendMessageParams } from '@/lib/whatsapp/send-message'
import { sendApplicationMessage } from '@/lib/whatsapp/send-application-message'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest) {
  try {
    const { accountId, userId } = await requireWhatsappAccount(request, 'agent', true)
    const limit = checkRateLimit(`send:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    }
    const { conversation_id, contact_id, message_type, content_text, media_url, filename,
      template_name, template_language, template_params, template_message_params,
      interactive_payload, reply_to_message_id } = body
    if ((!conversation_id && !contact_id) || typeof message_type !== 'string' ||
        (conversation_id && (typeof conversation_id !== 'string' || !UUID.test(conversation_id))) ||
        (contact_id && (typeof contact_id !== 'string' || !UUID.test(contact_id))) ||
        (reply_to_message_id && (typeof reply_to_message_id !== 'string' || !UUID.test(reply_to_message_id))) ||
        [content_text, media_url, filename, template_name, template_language].some(v => v != null && typeof v !== 'string') ||
        (template_params != null && (!Array.isArray(template_params) || template_params.some(v => typeof v !== 'string')))) {
      return NextResponse.json({ error: 'Invalid message parameters' }, { status: 400 })
    }
    const interactivePayload = interactive_payload as InteractiveMessagePayload | undefined
    validateSendMessageParams({ messageType: message_type, contentText: content_text, mediaUrl: media_url,
      templateName: template_name, interactivePayload })
    let conversationId = conversation_id as string | undefined
    if (!conversationId) {
      const contact = (await query('SELECT id FROM public.contacts WHERE id = $1 AND account_id = $2', [contact_id, accountId])).rows[0]
      if (!contact) return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
      const find = () => query<{ id: string }>(
        'SELECT id FROM public.conversations WHERE account_id = $1 AND contact_id = $2 LIMIT 1', [accountId, contact_id],
      )
      conversationId = (await find()).rows[0]?.id
      if (!conversationId) {
        try {
          conversationId = (await query<{ id: string }>(
            'INSERT INTO public.conversations (account_id, user_id, contact_id) VALUES ($1, $2, $3) RETURNING id',
            [accountId, userId, contact_id],
          )).rows[0].id
        } catch (error) {
          if ((error as { code?: string }).code !== '23505') throw error
          conversationId = (await find()).rows[0]?.id
          if (!conversationId) throw error
        }
      }
    }
    const result = await sendApplicationMessage(accountId, userId, {
      conversationId, messageType: message_type, contentText: content_text, mediaUrl: media_url, filename,
      templateName: template_name, templateLanguage: template_language, templateParams: template_params,
      templateMessageParams: template_message_params, interactivePayload, replyToMessageId: reply_to_message_id,
    })
    return NextResponse.json({ success: true, conversation_id: conversationId,
      message_id: result.messageId, whatsapp_message_id: result.whatsappMessageId })
  } catch (error) {
    if (error instanceof SendMessageError) return NextResponse.json({ error: error.message }, { status: error.status })
    return whatsappAccountError(error)
  }
}
