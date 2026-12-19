import { MEDIA_HEADER_SPECS } from '@/lib/whatsapp/media-header-types'

export const MEDIA_PART_BYTES = 2 * 1024 * 1024
export const MEDIA_MAX_SIZE = 16 * 1024 * 1024
const MIME_TYPES = new Set([
  ...Object.values(MEDIA_HEADER_SPECS).flatMap(spec => [...spec.mimeTypes]),
  'image/jpg', 'image/webp', 'image/gif', 'audio/aac', 'audio/amr', 'audio/mp4',
  'audio/mpeg', 'audio/ogg', 'audio/opus',
])

export function supportedMediaType(value: string): boolean {
  return MIME_TYPES.has(value.toLowerCase())
}
