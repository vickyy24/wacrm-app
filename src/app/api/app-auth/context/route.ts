import { NextResponse, type NextRequest } from 'next/server'
import { resolveApplicationSession } from '@/lib/auth/application-session'
import { ACCESS_COOKIE } from '@/lib/auth/application-http'
import { query } from '@/lib/db/pool'

export async function GET(request: NextRequest) {
  const identity = await resolveApplicationSession(request.cookies.get(ACCESS_COOKIE)?.value)
  if (!identity) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const profile = await query<{
    id: string
    full_name: string | null
    email: string
    avatar_url: string | null
    role: string | null
    beta_features: string[] | null
    account_id: string | null
    account_role: string | null
    account_name: string | null
    default_currency: string | null
  }>(
    `SELECT p.id, p.full_name, p.email, p.avatar_url, p.role,
            p.beta_features, p.account_id, p.account_role,
            a.name AS account_name, a.default_currency
       FROM public.profiles p
       LEFT JOIN public.accounts a ON a.id = p.account_id
      WHERE p.user_id = $1`,
    [identity.userId]
  )
  return NextResponse.json({
    user: { id: identity.userId, email: identity.email, fullName: identity.fullName },
    profile: profile.rows[0] ?? null,
  })
}
