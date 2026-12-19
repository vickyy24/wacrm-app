import { NextRequest, NextResponse } from 'next/server'
import { ACCESS_COOKIE } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { requireApiKey } from '@/lib/auth/api-context'
import { toApiErrorResponse } from '@/lib/api/v1/respond'
import { getT } from '@/lib/i18n/translate'
import { parseMediaObject } from '@/lib/storage/media-ref'
import {
  accountOwnsMedia,
  adminMediaAccessDeps,
  UI_MEDIA_URL_TTL_SECONDS,
} from '@/lib/storage/media-access'

const t = getT('Api')

const REDIRECT_CACHE_SECONDS = Math.floor(UI_MEDIA_URL_TTL_SECONDS / 3)

function notFound(): NextResponse {
  return NextResponse.json({ error: t('media.notFound') }, { status: 404 })
}

async function callerAccountId(
  request: Request,
): Promise<{ accountId: string } | { response: NextResponse }> {
  if (request.headers.get('authorization')) {
    try {
      const ctx = await requireApiKey(request, 'messages:read')
      return { accountId: ctx.accountId }
    } catch (err) {
      return { response: toApiErrorResponse(err) }
    }
  }
  try {
    const nextRequest = new NextRequest(request.url, { headers: request.headers })
    const ctx = await requireApplicationRole(nextRequest.cookies.get(ACCESS_COOKIE)?.value)
    return { accountId: ctx.accountId }
  } catch (err) {
    const status = err instanceof Error && err.message === 'Forbidden' ? 403 : 401
    return { response: NextResponse.json({ error: status === 403 ? 'Forbidden' : 'Unauthorized' }, { status }) }
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ bucket: string; path: string[] }> },
) {
  const { bucket, path } = await params

  const caller = await callerAccountId(request)
  if ('response' in caller) return caller.response

  const ref = parseMediaObject(bucket, path ?? [])
  if (!ref) return notFound()

  if (!(await accountOwnsMedia(ref.owner, caller.accountId, adminMediaAccessDeps))) {
    return notFound()
  }

  const signed = await adminMediaAccessDeps.signObject(
    ref.bucket,
    ref.path,
    UI_MEDIA_URL_TTL_SECONDS,
  )
  if (!signed) return notFound()

  const response = NextResponse.redirect(signed, 302)
  response.headers.set('Cache-Control', `private, max-age=${REDIRECT_CACHE_SECONDS}`)
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}
