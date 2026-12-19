import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function authorize(request: NextRequest) {
  if (!sameOrigin(request)) return null
  try { return await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, 'admin') }
  catch { return null }
}

async function bodyOf(request: NextRequest): Promise<Record<string, unknown> | null> {
  const body: unknown = await request.json().catch(() => null)
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
}

function nameOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  return name.length > 0 && name.length <= 100 ? name : null
}

function failure(error: unknown) {
  const code = error && typeof error === 'object' ? (error as { code?: string }).code : null
  if (code === '23505') return NextResponse.json({ error: 'Field already exists' }, { status: 409 })
  if (code === '42501') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  console.error('[app-data/custom-fields] mutation failed', error)
  return NextResponse.json({ error: 'Field update failed' }, { status: 500 })
}

export async function POST(request: NextRequest) {
  const identity = await authorize(request)
  if (!identity) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await bodyOf(request)
  const name = nameOf(body?.field_name)
  if (!name) return NextResponse.json({ error: 'Invalid field name' }, { status: 400 })
  try {
    const result = await withApplicationDataRole(identity, client => client.query<{ id: string }>(
      `INSERT INTO public.custom_fields (field_name, field_type, user_id, account_id)
       VALUES ($1, 'text', $2, $3) RETURNING id`,
      [name, identity.userId, identity.accountId],
    ))
    return NextResponse.json({ id: result.rows[0].id }, { status: 201 })
  } catch (error) { return failure(error) }
}

export async function PATCH(request: NextRequest) {
  const identity = await authorize(request)
  if (!identity) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await bodyOf(request)
  const name = nameOf(body?.field_name)
  if (typeof body?.id !== 'string' || !UUID.test(body.id) || !name) {
    return NextResponse.json({ error: 'Invalid field' }, { status: 400 })
  }
  try {
    const result = await withApplicationDataRole(identity, client => client.query<{ id: string }>(
      `UPDATE public.custom_fields SET field_name = $1
        WHERE id = $2 AND account_id = $3 RETURNING id`,
      [name, body.id, identity.accountId],
    ))
    if (!result.rows[0]) return NextResponse.json({ error: 'Field not found' }, { status: 404 })
    return NextResponse.json({ id: result.rows[0].id })
  } catch (error) { return failure(error) }
}

export async function DELETE(request: NextRequest) {
  const identity = await authorize(request)
  if (!identity) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await bodyOf(request)
  if (typeof body?.id !== 'string' || !UUID.test(body.id)) {
    return NextResponse.json({ error: 'Invalid field' }, { status: 400 })
  }
  try {
    const result = await withApplicationDataRole(identity, client => client.query<{ id: string }>(
      'DELETE FROM public.custom_fields WHERE id = $1 AND account_id = $2 RETURNING id',
      [body.id, identity.accountId],
    ))
    if (!result.rows[0]) return NextResponse.json({ error: 'Field not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error) { return failure(error) }
}
