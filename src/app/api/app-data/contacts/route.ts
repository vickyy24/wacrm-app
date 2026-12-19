import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole, type AuthorizedAccount } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function authorize(request: NextRequest): Promise<AuthorizedAccount | null> {
  try { return await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, 'agent') }
  catch { return null }
}

function field(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('Invalid contact fields')
  const trimmed = value.trim()
  if (trimmed.length > max) throw new Error('Invalid contact fields')
  return trimmed || null
}

function inputFields(body: Record<string, unknown>) {
  const fields = {
    name: field(body.name, 200),
    phone: field(body.phone, 40),
    email: field(body.email, 320),
    company: field(body.company, 200),
  }
  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
    throw new Error('Invalid contact fields')
  }
  return fields
}

function failure(error: unknown) {
  if (error instanceof Error && error.message === 'Invalid contact fields') {
    return NextResponse.json({ error: error.message }, { status: 400 })
  }
  const code = error && typeof error === 'object' ? (error as { code?: string }).code : null
  if (code === '23505') return NextResponse.json({ error: 'Contact already exists', code }, { status: 409 })
  if (code === '42501') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  console.error('[app-data/contacts] mutation failed', error)
  return NextResponse.json({ error: 'Contact update failed' }, { status: 500 })
}

async function parseBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
  } catch { return null }
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const identity = await authorize(request)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await parseBody(request)
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  try {
    const fields = inputFields(body)
    if (!fields.phone || !parseInternationalPhone(fields.phone)) throw new Error('Invalid contact fields')
    const result = await withApplicationDataRole(identity, client => client.query<{ id: string }>(
      `INSERT INTO public.contacts (user_id, account_id, name, phone, email, company)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [identity.userId, identity.accountId, fields.name ?? null, fields.phone,
        fields.email ?? null, fields.company ?? null],
    ))
    return NextResponse.json({ id: result.rows[0].id }, { status: 201 })
  } catch (error) { return failure(error) }
}

export async function PATCH(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const identity = await authorize(request)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await parseBody(request)
  if (!body || typeof body.id !== 'string' || !UUID.test(body.id)) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  try {
    const fields = inputFields(body)
    const updates = Object.entries(fields).filter((entry): entry is [string, string | null] => entry[1] !== undefined)
    if (!updates.length) throw new Error('Invalid contact fields')
    const result = await withApplicationDataRole(identity, async client => {
      const current = await client.query<{ phone: string }>(
        'SELECT phone FROM public.contacts WHERE id = $1 AND account_id = $2',
        [body.id, identity.accountId],
      )
      if (!current.rows[0]) return null
      if (fields.phone !== undefined && fields.phone !== current.rows[0].phone &&
          (!fields.phone || !parseInternationalPhone(fields.phone))) throw new Error('Invalid contact fields')
      const values: unknown[] = [body.id, identity.accountId]
      // Column names come exclusively from inputFields' fixed allowlist.
      const assignments = updates.map(([column, value]) => {
        values.push(value)
        return column + ' = $' + values.length
      })
      return client.query<{ id: string }>(
        `UPDATE public.contacts SET ${assignments.join(', ')}, updated_at = now()
         WHERE id = $1 AND account_id = $2 RETURNING id`, values,
      )
    })
    if (!result?.rows[0]) return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    return NextResponse.json({ id: result.rows[0].id })
  } catch (error) { return failure(error) }
}

export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const identity = await authorize(request)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await parseBody(request)
  const ids = body?.ids
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      ids.some(id => typeof id !== 'string' || !UUID.test(id))) {
    return NextResponse.json({ error: 'Invalid contact ids' }, { status: 400 })
  }
  try {
    const result = await withApplicationDataRole(identity, client => client.query(
      'DELETE FROM public.contacts WHERE account_id = $1 AND id = ANY($2::uuid[])',
      [identity.accountId, ids],
    ))
    return NextResponse.json({ deleted: result.rowCount ?? 0 })
  } catch (error) { return failure(error) }
}
