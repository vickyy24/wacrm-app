import 'server-only'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { applicationOrigin } from '@/lib/auth/application-origin'
import { query, transaction } from '@/lib/db/pool'
import { MEDIA_MAX_SIZE, MEDIA_PART_BYTES, supportedMediaType } from './application-media-policy'
import type { MediaBucket } from './media-ref'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function signature(payload: string): Buffer {
  const key = Buffer.from(process.env.APP_AUTH_JWT_KEY ?? '', 'base64url')
  if (key.length < 32) throw new Error('Media signing key is unavailable')
  return createHmac('sha256', key).update('wacrm-media-v1:' + payload).digest()
}

export function signMediaObject(id: string, ttlSeconds: number): string {
  if (!UUID.test(id) || !Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86400) throw new Error('Invalid media token')
  const payload = Buffer.from(JSON.stringify({ id, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url')
  const issuer = new URL(applicationOrigin())
  if (issuer.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && issuer.hostname === 'localhost')) {
    throw new Error('Public media origin must use HTTPS')
  }
  return new URL(`/api/media/signed/${payload}.${signature(payload).toString('base64url')}`, issuer.origin).toString()
}

export function verifyMediaObject(token: string): string | null {
  const parts = token.split('.')
  if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part)) || token.length > 512) return null
  const expected = signature(parts[0])
  const actual = Buffer.from(parts[1], 'base64url')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null
  try {
    const { id, exp } = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    return UUID.test(id) && Number.isInteger(exp) && exp > Date.now() / 1000 ? id : null
  } catch { return null }
}

export async function findMediaObject(bucket: MediaBucket, path: string, accountId?: string) {
  const result = await query<{ id: string }>(
    `SELECT id FROM app_private.media_objects
      WHERE bucket = $1 AND path = $2 AND completed_at IS NOT NULL${accountId ? ' AND account_id = $3' : ''} LIMIT 1`,
    accountId ? [bucket, path, accountId] : [bucket, path],
  )
  return result.rows[0]?.id ?? null
}

export async function readMediaObject(id: string) {
  const object = (await query<{ content_type: string; byte_size: number }>(
    'SELECT content_type, byte_size FROM app_private.media_objects WHERE id = $1 AND completed_at IS NOT NULL', [id],
  )).rows[0]
  if (!object || !supportedMediaType(object.content_type)) return null
  const parts = (await query<{ data: Buffer }>(
    'SELECT data FROM app_private.media_parts WHERE object_id = $1 ORDER BY part', [id],
  )).rows
  const data = Buffer.concat(parts.map(part => part.data))
  return data.length === object.byte_size ? { data, contentType: object.content_type } : null
}

export async function storeApplicationMedia(
  accountId: string, bucket: MediaBucket, path: string, contentType: string, data: Buffer, replace = false,
) {
  if (!supportedMediaType(contentType) || !data.length || data.length > MEDIA_MAX_SIZE) throw new Error('Invalid media')
  const id = randomUUID()
  const count = Math.ceil(data.length / MEDIA_PART_BYTES)
  await transaction(async client => {
    if (replace) await client.query(
      'DELETE FROM app_private.media_objects WHERE account_id = $1 AND bucket = $2 AND path = $3',
      [accountId, bucket, path],
    )
    await client.query(`INSERT INTO app_private.media_objects
      (id, account_id, bucket, path, content_type, byte_size, part_count, completed_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, now())`, [id, accountId, bucket, path, contentType, data.length, count])
    for (let part = 0; part < count; part++) {
      await client.query('INSERT INTO app_private.media_parts (object_id, part, data) VALUES ($1, $2, $3)',
        [id, part, data.subarray(part * MEDIA_PART_BYTES, (part + 1) * MEDIA_PART_BYTES)])
    }
  })
  return id
}
