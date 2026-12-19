import { NextRequest, NextResponse } from 'next/server'
import { requireWhatsappAccount, whatsappAccountError } from '@/lib/whatsapp/account-context'
import { query } from '@/lib/db/pool'
import { getMediaUrl, openMediaStream } from '@/lib/whatsapp/meta-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'
import { isMetaMediaId } from '@/lib/whatsapp/meta-media-url'

const t = getT('Api')

export async function GET(
  request: Request,
  { params }: { params: Promise<{ mediaId: string }> }
) {
  try {
    const { mediaId } = await params

    if (!mediaId || !isMetaMediaId(mediaId)) {
      return NextResponse.json(
        { error: t('media.idRequired') },
        { status: 400 }
      )
    }

    const { accountId, userId } = await requireWhatsappAccount(new NextRequest(request.url, { headers: request.headers }))

    const limit = checkRateLimit(`whatsapp-media:${userId}`, RATE_LIMITS.whatsappMedia)
    if (!limit.success) return rateLimitResponse(limit)

    const linked = await query(
      `SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id
       WHERE c.account_id = $1 AND m.media_url = $2 LIMIT 1`,
      [accountId, `/api/whatsapp/media/${mediaId}`],
    )
    if (!linked.rowCount) return NextResponse.json({ error: t('media.fetchFailed') }, { status: 404 })
    const config = (await query<{ access_token: string }>(
      'SELECT access_token FROM public.whatsapp_config WHERE account_id = $1', [accountId],
    )).rows[0]
    if (!config) {
      return NextResponse.json(
        { error: t('common.whatsappNotConfigured') },
        { status: 400 }
      )
    }

    const accessToken = decrypt(config.access_token)

    // Get the download URL from Meta
    const mediaInfo = await getMediaUrl({ mediaId, accessToken })

    const { stream, contentType, contentLength } = await openMediaStream({
      downloadUrl: mediaInfo.url,
      accessToken,
    })

    const headers = new Headers(mediaProxyHeaders(mediaId, contentType || mediaInfo.mimeType))
    if (contentLength !== null) headers.set('Content-Length', String(contentLength))

    return new Response(stream, { status: 200, headers })
  } catch (error) {
    if (error instanceof Error && ['Unauthorized', 'Forbidden'].includes(error.message)) return whatsappAccountError(error)
    console.error('Error in WhatsApp media GET:', error)
    return NextResponse.json(
      { error: t('media.fetchFailed') },
      { status: 500 }
    )
  }
}
