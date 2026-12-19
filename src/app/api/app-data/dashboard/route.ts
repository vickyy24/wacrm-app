import { NextResponse, type NextRequest } from 'next/server'
import { ACCESS_COOKIE } from '@/lib/auth/application-http'
import { requireApplicationRole } from '@/lib/auth/application-session'
import { withApplicationDataRole } from '@/lib/db/app-data-context'
import { formatActivity } from '@/lib/dashboard/queries'
import { isOverviewRange } from '@/lib/dashboard/overview'

export async function GET(request: NextRequest) {
  let identity
  try {
    identity = await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const days = Number(request.nextUrl.searchParams.get('days') ?? '7')
  const timeZone = request.nextUrl.searchParams.get('timeZone') ?? 'UTC'
  if (!isOverviewRange(days) || timeZone.length > 100 || !/^[A-Za-z0-9_+\-/]+$/.test(timeZone)) {
    return NextResponse.json({ error: 'Invalid dashboard range' }, { status: 400 })
  }

  try {
    const data = await withApplicationDataRole(identity, async client => {
      const overview = await client.query<{ dashboard_overview: unknown }>(
        'SELECT public.dashboard_overview($1, $2) AS dashboard_overview',
        [days, timeZone],
      )
      const msgs = await client.query(
        `SELECT m.id, m.created_at, m.conversation_id,
                jsonb_build_object('contact_id', c.contact_id,
                  'contacts', jsonb_build_object('name', ct.name, 'phone', ct.phone)) AS conversations
           FROM public.messages m
           JOIN public.conversations c ON c.id = m.conversation_id
           LEFT JOIN public.contacts ct ON ct.id = c.contact_id
          WHERE c.account_id = $1 AND m.sender_type = 'customer'
          ORDER BY m.created_at DESC LIMIT 40`, [identity.accountId],
      )
      const contacts = await client.query(
        `SELECT id, name, phone, created_at FROM public.contacts
          WHERE account_id = $1 ORDER BY created_at DESC LIMIT 10`, [identity.accountId],
      )
      const deals = await client.query(
        `SELECT d.id, d.title, d.updated_at,
                jsonb_build_object('name', s.name) AS stage
           FROM public.deals d
           LEFT JOIN public.pipeline_stages s ON s.id = d.stage_id
          WHERE d.account_id = $1 ORDER BY d.updated_at DESC LIMIT 10`, [identity.accountId],
      )
      const broadcasts = await client.query(
        `SELECT id, name, status, total_recipients, created_at
           FROM public.broadcasts WHERE account_id = $1
          ORDER BY created_at DESC LIMIT 5`, [identity.accountId],
      )
      const autoLogs = await client.query(
        `SELECT l.id, l.trigger_event, l.status, l.created_at,
                jsonb_build_object('name', a.name) AS automation,
                jsonb_build_object('name', ct.name, 'phone', ct.phone) AS contact
           FROM public.automation_logs l
           LEFT JOIN public.automations a ON a.id = l.automation_id
           LEFT JOIN public.contacts ct ON ct.id = l.contact_id
          WHERE l.account_id = $1 ORDER BY l.created_at DESC LIMIT 10`, [identity.accountId],
      )
      // Date values from pg become ISO strings, matching the existing
      // browser query results consumed by the activity formatter.
      const rows = JSON.parse(JSON.stringify({
        msgs: { data: msgs.rows }, contacts: { data: contacts.rows },
        deals: { data: deals.rows }, broadcasts: { data: broadcasts.rows },
        autoLogs: { data: autoLogs.rows },
      }))
      return { overview: overview.rows[0].dashboard_overview, activity: formatActivity(rows, 50) }
    })
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[app-data/dashboard] query failed', error)
    return NextResponse.json({ error: 'Dashboard is unavailable' }, { status: 503 })
  }
}
