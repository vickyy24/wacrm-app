import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type ValueInput = { custom_field_id: string; contact_id: string; value: string | null }

export async function PUT(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  let user
  try { user = await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, 'agent') }
  catch { return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const input: unknown = await request.json().catch(() => null)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const body = input as Record<string, unknown>
  const contactId = body.contact_id
  const upserts = body.upserts
  const cleared = body.cleared_field_ids
  if (typeof contactId !== 'string' || !UUID.test(contactId) || !Array.isArray(upserts) || upserts.length > 100 ||
      !Array.isArray(cleared) || cleared.length > 100 ||
      cleared.some(id => typeof id !== 'string' || !UUID.test(id))) {
    return NextResponse.json({ error: 'Invalid custom values' }, { status: 400 })
  }
  const values: ValueInput[] = []
  for (const row of upserts) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return NextResponse.json({ error: 'Invalid custom values' }, { status: 400 })
    const value = row as Record<string, unknown>
    if (value.contact_id !== contactId || typeof value.custom_field_id !== 'string' || !UUID.test(value.custom_field_id) ||
        (value.value !== null && typeof value.value !== 'string') || (typeof value.value === 'string' && value.value.length > 10000)) {
      return NextResponse.json({ error: 'Invalid custom values' }, { status: 400 })
    }
    values.push({ contact_id: contactId, custom_field_id: value.custom_field_id, value: value.value as string | null })
  }
  try {
    await withApplicationDataRole(user, async client => {
      const contact = await client.query('SELECT 1 FROM public.contacts WHERE id = $1 AND account_id = $2', [contactId, user.accountId])
      if (!contact.rowCount) throw new Error('contact_not_found')
      for (const row of values) {
        const result = await client.query(
          `INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value)
           SELECT $1, f.id, $3 FROM public.custom_fields f WHERE f.id = $2 AND f.account_id = $4
           ON CONFLICT (contact_id, custom_field_id) DO UPDATE SET value = EXCLUDED.value RETURNING id`,
          [contactId, row.custom_field_id, row.value, user.accountId],
        )
        if (!result.rowCount) throw new Error('field_not_found')
      }
      if (cleared.length) await client.query(
        'DELETE FROM public.contact_custom_values WHERE contact_id = $1 AND custom_field_id = ANY($2::uuid[])',
        [contactId, cleared],
      )
    })
    return NextResponse.json({ ok: true })
  } catch (error) {
    if (error instanceof Error && error.message === 'contact_not_found') return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    if (error instanceof Error && error.message === 'field_not_found') return NextResponse.json({ error: 'Custom field not found' }, { status: 404 })
    console.error('[app-data/contact-custom-values] update failed', error)
    return NextResponse.json({ error: 'Custom values could not be saved' }, { status: 500 })
  }
}
