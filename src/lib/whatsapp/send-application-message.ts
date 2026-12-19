import { query, transaction } from '@/lib/db/pool'
import { decrypt } from './encryption'
import {
  sendTextMessage, sendTemplateMessage, sendMediaMessage, sendInteractiveButtons, sendInteractiveList,
  type MediaKind,
} from './meta-api'
import { resolveContactSendTarget } from './wa-identity'
import { phoneVariants, isRecipientNotAllowedError } from './phone-utils'
import { MEDIA_KINDS, SendMessageError, validateSendMessageParams, type SendMessageParams } from './send-message'
import { templateBodyParams, templateContentText, templateHeaderMediaUrl } from './template-body'
import { isMessageTemplate } from './template-row-guard'
import type { MessageTemplate } from '@/types'
import type { SendTimeParams } from './template-send-builder'
import { lockApplicationStatus, replayApplicationStatuses } from './application-message-status'

export async function sendApplicationMessage(accountId: string, userId: string, params: SendMessageParams) {
  const { conversationId, messageType, contentText, mediaUrl, filename, templateName,
    templateLanguage, templateParams, templateMessageParams, interactivePayload, replyToMessageId } = params
  validateSendMessageParams(params)
  const found = await query<{ contact_id: string; phone: string | null; wa_user_id: string | null }>(
    `SELECT c.contact_id, p.phone, p.wa_user_id FROM public.conversations c
      JOIN public.contacts p ON p.id = c.contact_id AND p.account_id = c.account_id
      WHERE c.id = $1 AND c.account_id = $2`, [conversationId, accountId],
  )
  const contact = found.rows[0]
  if (!contact) throw new SendMessageError('not_found', 'Conversation not found', 404)
  const target = resolveContactSendTarget(contact)
  if (!target) throw new SendMessageError('bad_request', 'Contact has no valid WhatsApp address', 400)
  const config = (await query<{ phone_number_id: string; access_token: string }>(
    'SELECT phone_number_id, access_token FROM public.whatsapp_config WHERE account_id = $1 AND status = $2',
    [accountId, 'connected'],
  )).rows[0]
  if (!config) throw new SendMessageError('whatsapp_not_configured', 'Connect WhatsApp in Settings first', 400)
  const accessToken = decrypt(config.access_token)
  let contextMessageId: string | undefined
  if (replyToMessageId) {
    const parent = (await query<{ message_id: string | null }>(
      'SELECT message_id FROM public.messages WHERE id = $1 AND conversation_id = $2',
      [replyToMessageId, conversationId],
    )).rows[0]
    if (!parent) throw new SendMessageError('bad_request', 'Reply target not found in this conversation', 400)
    contextMessageId = parent.message_id ?? undefined
  }
  let template: MessageTemplate | null = null
  let language = templateLanguage || 'en_US'
  if (messageType === 'template' && templateName) {
    const rows = (await query('SELECT * FROM public.message_templates WHERE account_id = $1 AND name = $2 ORDER BY language',
      [accountId, templateName])).rows
    const selected = rows.find(row => row.language === language) ??
      rows.find(row => row.language?.split(/[_-]/)[0] === language.split(/[_-]/)[0]) ??
      (!templateLanguage ? rows[0] : undefined)
    if (selected) {
      if (!isMessageTemplate(selected)) throw new SendMessageError('template_malformed', 'Sync the template from Meta first', 500)
      template = selected
      language = templateLanguage || selected.language || 'en_US'
    }
  }
  const common = { phoneNumberId: config.phone_number_id, accessToken, contextMessageId }
  async function deliver(to: string) {
    if (messageType === 'template') return sendTemplateMessage({
      ...common, to, accountId, templateName: templateName!, language, template: template ?? undefined,
      params: templateParams || [], messageParams: templateMessageParams as SendTimeParams | undefined,
    })
    if ((MEDIA_KINDS as readonly string[]).includes(messageType)) return sendMediaMessage({
      ...common, to, accountId, kind: messageType as MediaKind, link: mediaUrl!,
      caption: contentText || undefined, filename: filename || undefined,
    })
    if (messageType === 'interactive' && interactivePayload) {
      const base = { ...common, to, bodyText: interactivePayload.body,
        headerText: interactivePayload.header, footerText: interactivePayload.footer }
      return interactivePayload.kind === 'buttons'
        ? sendInteractiveButtons({ ...base, buttons: interactivePayload.buttons })
        : sendInteractiveList({ ...base, buttonLabel: interactivePayload.button_label, sections: interactivePayload.sections })
    }
    return sendTextMessage({ ...common, to, text: contentText! })
  }
  const variants = target.isPhone ? phoneVariants(target.target) : [target.target]
  let sent: { messageId: string } | undefined
  let used = target.target
  for (const variant of variants) {
    try {
      sent = await deliver(variant)
      used = variant
      break
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Meta request failed'
      if (!isRecipientNotAllowedError(message) || variant === variants[variants.length - 1]) {
        throw new SendMessageError('meta_error', `Meta API error: ${message}`, 502)
      }
    }
  }
  if (!sent) throw new SendMessageError('meta_error', 'Meta did not return a message ID', 502)
  const text = messageType === 'interactive' ? interactivePayload!.body : messageType === 'template'
    ? templateContentText(template, templateBodyParams(templateParams, templateMessageParams), contentText)
    : contentText ?? null
  try {
    const result = await transaction(async client => {
      await lockApplicationStatus(client, accountId, sent!.messageId)
      const record = await client.query<{ id: string }>(
        `INSERT INTO public.messages (conversation_id, sender_type, sender_id, content_type, content_text,
          media_url, template_name, interactive_payload, message_id, status, reply_to_message_id)
          VALUES ($1, 'agent', $2, $3, $4, $5, $6, $7, $8, 'sent', $9) RETURNING id`,
        [conversationId, userId, messageType, text,
          messageType === 'template' ? templateHeaderMediaUrl(template, templateMessageParams) : mediaUrl || null,
          templateName || null, messageType === 'interactive' ? interactivePayload : null, sent!.messageId, replyToMessageId || null],
      )
      await replayApplicationStatuses(client, accountId, sent!.messageId)
      await client.query(
        'UPDATE public.conversations SET last_message_text = $1, last_message_at = now(), updated_at = now() WHERE id = $2 AND account_id = $3',
        [text || `[${messageType}]`, conversationId, accountId],
      )
      if (target.isPhone && used !== target.target) {
        await client.query('UPDATE public.contacts SET phone = $1 WHERE id = $2 AND account_id = $3', [used, contact.contact_id, accountId])
      }
      return { messageId: record.rows[0].id, whatsappMessageId: sent!.messageId }
    })
    try {
      await query(`UPDATE public.flow_runs SET status = 'paused_by_agent', ended_at = now(), end_reason = 'agent_replied'
        WHERE account_id = $1 AND contact_id = $2 AND status = 'active'`, [accountId, contact.contact_id])
    } catch (error) {
      console.error('[whatsapp] could not pause active flow:', error instanceof Error ? error.message : 'database error')
    }
    return result
  } catch {
    throw new SendMessageError('db_error', 'Meta accepted the message, but saving failed. Check the thread before retrying.', 500)
  }
}
