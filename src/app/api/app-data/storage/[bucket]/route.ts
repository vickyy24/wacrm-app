import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { findMediaObject, readMediaObject, storeApplicationMedia } from '@/lib/storage/application-media'
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'

const MAX_FILE_SIZE = 4 * 1024 * 1024
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
function safePath(value: string, userId: string) {
  const parts = value.split('/')
  return parts.length >= 2 && parts[0] === userId && value.length <= 240 &&
    parts.every(part => part && part !== '.' && part !== '..' && /^[A-Za-z0-9._-]+$/.test(part))
}
async function identity(request: NextRequest, mutation = false) {
  if (mutation && !sameOrigin(request)) throw new Error('Forbidden')
  return requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value)
}
function failure(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const status = message === 'Unauthorized' ? 401 : message === 'Forbidden' ? 403 :
    (error as { code?: string })?.code === '23505' ? 409 : 500
  return NextResponse.json({ error: status === 500 ? 'Storage unavailable' : 'Request rejected' }, { status })
}
type Context = { params: Promise<{ bucket: string }> }
export async function POST(request: NextRequest, { params }: Context) {
  try {
    const user = await identity(request, true)
    if ((await params).bucket !== 'avatars') return NextResponse.json({ error: 'Bucket is unavailable' }, { status: 404 })
    const form = await request.formData().catch(() => null)
    const file = form?.get('file')
    const path = form?.get('path')
    if (!(file instanceof File) || typeof path !== 'string' || !safePath(path, user.userId) ||
        file.size < 1 || file.size > MAX_FILE_SIZE || !TYPES.has(file.type)) {
      return NextResponse.json({ error: 'Invalid upload' }, { status: 400 })
    }
    await storeApplicationMedia(user.accountId, 'avatars', path, file.type, Buffer.from(await file.arrayBuffer()),
      form?.get('upsert') === 'true')
    return NextResponse.json({ path })
  } catch (error) { return failure(error) }
}
export async function GET(request: NextRequest, { params }: Context) {
  try {
    const user = await identity(request)
    const path = request.nextUrl.searchParams.get('path') ?? ''
    if ((await params).bucket !== 'avatars' || !safePath(path, user.userId)) return new Response(null, { status: 404 })
    const id = await findMediaObject('avatars', path, user.accountId)
    const object = id ? await readMediaObject(id) : null
    if (!object) return new Response(null, { status: 404 })
    const headers = new Headers(mediaProxyHeaders(id!, object.contentType))
    headers.set('Cache-Control', 'private, max-age=60')
    return new Response(new Uint8Array(object.data), { headers })
  } catch (error) { return failure(error) }
}
