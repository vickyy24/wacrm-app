import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE, sameOrigin } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COLOR = /^#[0-9a-f]{6}$/i
async function input(request: NextRequest) {
  if (!sameOrigin(request)) return { response: NextResponse.json({ error: 'Invalid origin' }, { status: 403 }) }
  try { return { user: await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, 'admin') } }
  catch { return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } }
}
async function body(request: NextRequest) {
  const value: unknown = await request.json().catch(() => null)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
export async function POST(request: NextRequest) {
  const auth = await input(request)
  if (auth.response) return auth.response
  const value = await body(request)
  const name = typeof value?.name === 'string' ? value.name.trim() : ''
  const color = value?.color
  if (!name || name.length > 40 || typeof color !== 'string' || !COLOR.test(color)) return NextResponse.json({ error: 'Invalid tag' }, { status: 400 })
  try {
    const result = await withApplicationDataRole(auth.user!, client => client.query(
      'INSERT INTO public.tags (user_id, account_id, name, color) VALUES ($1,$2,$3,$4) RETURNING id',
      [auth.user!.userId, auth.user!.accountId, name, color],
    ))
    return NextResponse.json({ id: result.rows[0].id }, { status: 201 })
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as {code?:string}).code : ''
    return NextResponse.json({ error: code === '23505' ? 'Tag already exists' : 'Tag could not be created' }, { status: code === '23505' ? 409 : 500 })
  }
}
export async function DELETE(request: NextRequest) {
  const auth = await input(request)
  if (auth.response) return auth.response
  const value = await body(request)
  if (typeof value?.id !== 'string' || !UUID.test(value.id)) return NextResponse.json({ error: 'Invalid tag' }, { status: 400 })
  try {
    const result = await withApplicationDataRole(auth.user!, client => client.query(
      'DELETE FROM public.tags WHERE id = $1 AND account_id = $2 RETURNING id', [value.id, auth.user!.accountId],
    ))
    if (!result.rowCount) return NextResponse.json({ error: 'Tag not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch { return NextResponse.json({ error: 'Tag could not be deleted' }, { status: 500 }) }
}
