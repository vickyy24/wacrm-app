import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function identity(request: NextRequest) {
  if (!sameOrigin(request)) return null
  try { return await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, 'agent') }
  catch { return null }
}

async function body(request: NextRequest): Promise<Record<string, unknown> | null> {
  const value: unknown = await request.json().catch(() => null)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export async function POST(request: NextRequest) {
  const user = await identity(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const input = await body(request)
  const contactId = input?.contact_id
  const note = input?.note_text
  if (typeof contactId !== 'string' || !UUID.test(contactId) || typeof note !== 'string' || !note.trim() || note.length > 10000) {
    return NextResponse.json({ error: 'Invalid note' }, { status: 400 })
  }
  try {
    const result = await withApplicationDataRole(user, client => client.query(
      `INSERT INTO public.contact_notes (contact_id, account_id, user_id, note_text)
       SELECT c.id, $2, $3, $4 FROM public.contacts c WHERE c.id = $1 AND c.account_id = $2
       RETURNING id`, [contactId, user.accountId, user.userId, note.trim()],
    ))
    if (!result.rowCount) return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    return NextResponse.json({ id: result.rows[0].id }, { status: 201 })
  } catch (error) {
    console.error('[app-data/contact-notes] insert failed', error)
    return NextResponse.json({ error: 'Note could not be added' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const user = await identity(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const input = await body(request)
  if (typeof input?.id !== 'string' || !UUID.test(input.id)) return NextResponse.json({ error: 'Invalid note' }, { status: 400 })
  try {
    const result = await withApplicationDataRole(user, client => client.query(
      'DELETE FROM public.contact_notes WHERE id = $1 AND account_id = $2 RETURNING id', [input.id, user.accountId],
    ))
    if (!result.rowCount) return NextResponse.json({ error: 'Note not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('[app-data/contact-notes] delete failed', error)
    return NextResponse.json({ error: 'Note could not be deleted' }, { status: 500 })
  }
}
