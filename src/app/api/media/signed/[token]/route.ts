import { NextResponse } from 'next/server'
import { readMediaObject, verifyMediaObject } from '@/lib/storage/application-media'
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const id = verifyMediaObject((await params).token)
    if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const object = await readMediaObject(id)
    if (!object) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const headers = new Headers(mediaProxyHeaders(id, object.contentType))
    headers.set('Cache-Control', 'private, no-store')
    headers.set('Referrer-Policy', 'no-referrer')
    return new Response(new Uint8Array(object.data), { headers })
  } catch {
    return NextResponse.json({ error: 'Media unavailable' }, { status: 503 })
  }
}
