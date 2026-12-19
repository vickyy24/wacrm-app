import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { query } from '@/lib/db/pool'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getPhoneNumberHealth } from '@/lib/whatsapp/meta-api'
import {
  parseMessagingLimit,
  parseQualityRating,
  type PhoneHealth,
} from '@/lib/whatsapp/phone-health'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=300' }

function reply(body: PhoneHealth) {
  return NextResponse.json(body, { headers: CACHE_HEADERS })
}

const EMPTY: Omit<PhoneHealth, 'state'> = {
  displayPhoneNumber: null,
  quality: 'UNKNOWN',
  limit: null,
}

export async function GET(request: NextRequest) {
  try {
    const { accountId, userId } = await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value)

    const limit = checkRateLimit(`whatsapp-health:${userId}`, RATE_LIMITS.whatsappHealth)
    if (!limit.success) return rateLimitResponse(limit)

    // Read the encrypted token only on the server, scoped to the verified account.
    const result = await query<{ phone_number_id: string | null; access_token: string; status: string }>(
      'SELECT phone_number_id, access_token, status FROM public.whatsapp_config WHERE account_id = $1 LIMIT 1',
      [accountId],
    )
    const config = result.rows[0]

    if (!config || config.status !== 'connected' || !config.phone_number_id) {
      return reply({ state: 'disconnected', ...EMPTY })
    }

    try {
      const info = await getPhoneNumberHealth({
        phoneNumberId: config.phone_number_id,
        accessToken: decrypt(config.access_token),
      })
      return reply({
        state: 'connected',
        displayPhoneNumber: info.display_phone_number ?? null,
        quality: parseQualityRating(info.quality_rating),
        limit: parseMessagingLimit(info.whatsapp_business_manager_messaging_limit),
      })
    } catch (err) {
      console.error('[whatsapp/health] lookup failed:', err instanceof Error ? err.message : err)
      return reply({ state: 'unavailable', ...EMPTY })
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (err instanceof Error && err.message === 'Forbidden') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    console.error('[whatsapp/health] request failed:', err instanceof Error ? err.message : 'unknown error')
    return NextResponse.json({ error: 'Health check unavailable' }, { status: 503 })
  }
}
