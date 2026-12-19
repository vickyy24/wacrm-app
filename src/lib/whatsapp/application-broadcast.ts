import 'server-only'
import { query, transaction } from '@/lib/db/pool'
import { BroadcastError, type BroadcastPlan } from './broadcast-core'
import { RESUME_MAX_PER_REQUEST, type ResumeScope } from './broadcast-resume'
import { selectTemplateRow } from './template-body'
import { decrypt } from './encryption'
import { sendTemplateMessage } from './meta-api'
import { isRecipientNotAllowedError, isValidE164, phoneVariants, sanitizePhoneForMeta } from './phone-utils'
import { DELIVERY_LOCK_STALE_MS } from './broadcast-delivery-lease'
import { lockApplicationStatus, replayApplicationStatuses } from './application-message-status'

export async function claimApplicationBroadcast(accountId: string, id: string, scope: ResumeScope) {
  const lockedAt = new Date().toISOString()
  return transaction(async client => {
    const claim = await client.query(`UPDATE public.broadcasts SET delivery_locked_at = $1, delivery_lease_until = NULL
      WHERE id = $2 AND account_id = $3
        AND (delivery_locked_at IS NULL OR delivery_locked_at < $1::timestamptz - ($4 * interval '1 millisecond'))
        AND (delivery_lease_until IS NULL OR delivery_lease_until < now())
      RETURNING template_name, template_language`, [lockedAt, id, accountId, DELIVERY_LOCK_STALE_MS])
    if (!claim.rowCount) throw new BroadcastError('already_running', 'Broadcast is unavailable or already running', 409)
    const broadcast = claim.rows[0]
    const config = (await client.query(`SELECT phone_number_id, access_token FROM public.whatsapp_config
      WHERE account_id = $1 AND status = 'connected'`, [accountId])).rows[0]
    if (!config) throw new BroadcastError('whatsapp_not_configured', 'Connect WhatsApp in Settings first', 400)
    const templates = (await client.query('SELECT * FROM public.message_templates WHERE account_id = $1 AND name = $2',
      [accountId, broadcast.template_name])).rows
    const template = selectTemplateRow(templates, broadcast.template_language)
    if (template.malformed) throw new BroadcastError('template_malformed', 'Sync the template from Meta first', 500)
    const statuses = scope === 'all' ? ['pending', 'failed'] : [scope]
    const rows = (await client.query<{ id: string; phone: string | null; template_params: unknown }>(
      `SELECT r.id, c.phone, r.template_params FROM public.broadcast_recipients r
       JOIN public.contacts c ON c.id = r.contact_id AND c.account_id = $2
       WHERE r.broadcast_id = $1 AND r.status = ANY($3::text[])
       ORDER BY r.created_at, r.id LIMIT 25000`, [id, accountId, statuses],
    )).rows
    const invalid: string[] = []
    const planned: BroadcastPlan['planned'] = []
    for (const row of rows) {
      const phone = sanitizePhoneForMeta(row.phone ?? '')
      if (!isValidE164(phone)) { invalid.push(row.id); continue }
      if (planned.length >= RESUME_MAX_PER_REQUEST) continue
      planned.push({ recipientRowId: row.id, phone, params: Array.isArray(row.template_params)
        ? row.template_params.filter((value): value is string => typeof value === 'string') : [] })
    }
    if (invalid.length) await client.query(`UPDATE public.broadcast_recipients SET status = 'failed',
      error_message = 'No valid phone number on contact' WHERE broadcast_id = $1 AND id = ANY($2::uuid[])`, [id, invalid])
    const count = Number((await client.query(`SELECT count(*) FROM public.broadcast_recipients
      WHERE broadcast_id = $1 AND status = ANY($2::text[])`, [id, statuses])).rows[0].count)
    if (!planned.length && !invalid.length) throw new BroadcastError('nothing_to_resume', 'No recipients left to send', 400)
    await client.query("UPDATE public.broadcasts SET status = 'sending', updated_at = now() WHERE id = $1 AND account_id = $2", [id, accountId])
    const plan: BroadcastPlan = { broadcastId: id, accountId, templateName: broadcast.template_name,
      templateLanguage: template.language, phoneNumberId: config.phone_number_id, accessToken: decrypt(config.access_token),
      templateRow: template.row, planned, rejected: 0 }
    const alreadyCountedInvalid = scope === 'pending' ? 0 : invalid.length
    return { plan, lockedAt, remaining: Math.max(0, count - planned.length - alreadyCountedInvalid), unsendable: invalid.length }
  })
}

export async function deliverApplicationBroadcast(plan: BroadcastPlan, lockedAt: string) {
  try {
    for (const recipient of plan.planned) {
      let sentId: string | null = null
      let failure = 'Unknown error'
      for (const phone of phoneVariants(recipient.phone)) {
        try {
          const result = await sendTemplateMessage({ phoneNumberId: plan.phoneNumberId, accessToken: plan.accessToken,
            to: phone, accountId: plan.accountId, templateName: plan.templateName, language: plan.templateLanguage,
            template: plan.templateRow ?? undefined, params: recipient.params })
          sentId = result.messageId
          break
        } catch (error) {
          failure = error instanceof Error ? error.message : 'Unknown error'
          if (!isRecipientNotAllowedError(failure)) break
        }
      }
      await transaction(async client => {
        if (sentId) await lockApplicationStatus(client, plan.accountId, sentId)
        await client.query(`UPDATE public.broadcast_recipients r SET status = $1,
        sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE r.sent_at END,
        whatsapp_message_id = $2, error_message = $3
        FROM public.broadcasts b WHERE r.id = $4 AND r.broadcast_id = b.id AND b.id = $5
          AND b.account_id = $6 AND b.delivery_locked_at = $7::timestamptz`,
        [sentId ? 'sent' : 'failed', sentId, sentId ? null : failure, recipient.recipientRowId,
          plan.broadcastId, plan.accountId, lockedAt])
        if (sentId) await replayApplicationStatuses(client, plan.accountId, sentId)
      })
    }
    await query(`UPDATE public.broadcasts b SET status = CASE WHEN EXISTS
      (SELECT 1 FROM public.broadcast_recipients r WHERE r.broadcast_id = b.id AND r.status <> 'failed')
      THEN 'sent' ELSE 'failed' END, updated_at = now()
      WHERE b.id = $1 AND b.account_id = $2 AND b.delivery_locked_at = $3::timestamptz
        AND NOT EXISTS (SELECT 1 FROM public.broadcast_recipients r WHERE r.broadcast_id = b.id AND r.status = 'pending')`,
    [plan.broadcastId, plan.accountId, lockedAt])
  } finally {
    await query(`UPDATE public.broadcasts SET delivery_locked_at = NULL
      WHERE id = $1 AND account_id = $2 AND delivery_locked_at = $3::timestamptz`, [plan.broadcastId, plan.accountId, lockedAt])
  }
}
