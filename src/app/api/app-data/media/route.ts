import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { query, transaction } from '@/lib/db/pool'
import { parseMediaObject } from '@/lib/storage/media-ref'
import { MEDIA_MAX_SIZE, MEDIA_PART_BYTES, supportedMediaType } from '@/lib/storage/application-media-policy'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function authorize(request: NextRequest) {
  if (!sameOrigin(request)) throw new Error('Forbidden')
  return requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, 'agent')
}
function location(request: NextRequest, accountId: string) {
  const bucket = request.nextUrl.searchParams.get('bucket') ?? ''
  const path = request.nextUrl.searchParams.get('path') ?? ''
  if (!['chat-media', 'flow-media'].includes(bucket) || path.length > 240 ||
      !path.split('/').every(part => /^[A-Za-z0-9._-]+$/.test(part) && part !== '.' && part !== '..')) return null
  const ref = parseMediaObject(bucket, path.split('/'))
  if (!ref || ref.owner.kind !== 'account' || ref.owner.id !== accountId.toLowerCase()) return null
  return { bucket, path }
}
async function readPart(request: Request, expected: number): Promise<Buffer | null> {
  if (!request.body) return null
  const reader = request.body.getReader()
  const chunks: Buffer[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > expected) { await reader.cancel(); return null }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
  return length === expected ? Buffer.concat(chunks) : null
}
function failure(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  const status = message === 'Unauthorized' ? 401 : message === 'Forbidden' ? 403 : 500
  if (status === 500) console.error('[media upload] request failed:', message)
  return NextResponse.json({ error: status === 500 ? 'Media request failed' : message }, { status })
}

export async function POST(request: NextRequest) {
  try {
    const { accountId } = await authorize(request)
    const loc = location(request, accountId)
    const id = request.headers.get('x-upload-id') ?? ''
    const part = Number(request.headers.get('x-part-index') ?? NaN)
    const size = Number(request.headers.get('x-file-size') ?? NaN)
    const count = Math.ceil(size / MEDIA_PART_BYTES)
    const type = (request.headers.get('x-media-type') ?? '').toLowerCase()
    if (!loc || !UUID.test(id) || !Number.isInteger(size) || size < 1 || size > MEDIA_MAX_SIZE ||
        !Number.isInteger(part) || part < 0 || part >= count || !supportedMediaType(type)) {
      return NextResponse.json({ error: 'Invalid upload' }, { status: 400 })
    }
    const data = await readPart(request, Math.min(MEDIA_PART_BYTES, size - part * MEDIA_PART_BYTES))
    if (!data) return NextResponse.json({ error: 'Invalid upload part' }, { status: 400 })
    await transaction(async client => {
      await client.query(`INSERT INTO app_private.media_objects
        (id, account_id, bucket, path, content_type, byte_size, part_count)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
      [id, accountId, loc.bucket, loc.path, type, size, count])
      const row = (await client.query<{
        account_id: string; bucket: string; path: string; content_type: string; byte_size: number; part_count: number; completed_at: Date | null
      }>('SELECT * FROM app_private.media_objects WHERE id = $1 FOR UPDATE', [id])).rows[0]
      if (!row || row.account_id !== accountId || row.bucket !== loc.bucket || row.path !== loc.path ||
          row.content_type !== type || row.byte_size !== size || row.part_count !== count) throw new Error('Forbidden')
      if (row.completed_at) return
      await client.query(`INSERT INTO app_private.media_parts (object_id, part, data) VALUES ($1, $2, $3)
        ON CONFLICT (object_id, part) DO UPDATE SET data = EXCLUDED.data`, [id, part, data])
      await client.query(`UPDATE app_private.media_objects SET completed_at = now()
        WHERE id = $1 AND (SELECT count(*) FROM app_private.media_parts WHERE object_id = $1) = part_count
        AND (SELECT sum(octet_length(data)) FROM app_private.media_parts WHERE object_id = $1) = byte_size`, [id])
      await client.query(`DELETE FROM app_private.media_objects
        WHERE completed_at IS NULL AND created_at < now() - interval '24 hours' AND account_id = $1`, [accountId])
    })
    return NextResponse.json({ success: true })
  } catch (error) { return failure(error) }
}

export async function DELETE(request: NextRequest) {
  try {
    const { accountId } = await authorize(request)
    const loc = location(request, accountId)
    if (!loc) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    await query('DELETE FROM app_private.media_objects WHERE account_id = $1 AND bucket = $2 AND path = $3',
      [accountId, loc.bucket, loc.path])
    return NextResponse.json({ success: true })
  } catch (error) { return failure(error) }
}
