import { NextResponse } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type Context = { params: Promise<{ id: string }> }

async function run(request: Request, context: Context, operation: 'add' | 'remove') {
  const req = request as import('next/server').NextRequest
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let user
  try { user = await requireApplicationRole(req.cookies.get(ACCESS_COOKIE)?.value, 'agent') }
  catch { return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const { id: contactId } = await context.params
  const body: unknown = await req.json().catch(() => null)
  const tagId = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).tag_id : null
  if (!UUID.test(contactId) || typeof tagId !== 'string' || !UUID.test(tagId)) {
    return NextResponse.json({ error: 'Invalid contact or tag' }, { status: 400 })
  }
  try {
    const result = await withApplicationDataRole(user, async client => {
      const ownership = await client.query(
        `SELECT c.id FROM public.contacts c CROSS JOIN public.tags t
          WHERE c.id = $1 AND c.account_id = $3 AND t.id = $2 AND t.account_id = $3`,
        [contactId, tagId, user.accountId],
      )
      if (!ownership.rowCount) return null
      if (operation === 'add') {
        const inserted = await client.query(
          `INSERT INTO public.contact_tags (contact_id, tag_id) VALUES ($1, $2)
           ON CONFLICT (contact_id, tag_id) DO NOTHING RETURNING id`, [contactId, tagId],
        )
        return { added: Boolean(inserted.rowCount) }
      }
      await client.query('DELETE FROM public.contact_tags WHERE contact_id = $1 AND tag_id = $2', [contactId, tagId])
      return { removed: true }
    })
    if (!result) return NextResponse.json({ error: 'Contact or tag not found' }, { status: 404 })
    return NextResponse.json({ ok: true, ...result, dispatched: false, ...(operation === 'add' && !result.added ? { reason: 'duplicate' } : {}) })
  } catch (error) {
    console.error('[contacts/tags] mutation failed', error)
    return NextResponse.json({ error: 'Tag update failed' }, { status: 500 })
  }
}

export async function POST(request: Request, context: Context) { return run(request, context, 'add') }
export async function DELETE(request: Request, context: Context) { return run(request, context, 'remove') }
