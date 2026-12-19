// ============================================================
// POST /api/invitations/[token]/redeem
//
// Authenticated. Caller atomically moves from their personal
// account (created at signup) to the inviter's account with the
// invite's role. Heavy lifting lives in the SECURITY DEFINER
// `redeem_invitation` RPC from migration 019.
//
// Refusal contract (from the RPC)
//   - SQLSTATE 42501 → 401 (caller not authenticated)
//   - SQLSTATE 22023 → 400 (invitation not_found / used / expired)
//   - SQLSTATE 23505 → 409 (caller's account already has data /
//     they're already in this or another shared account)
//
// Rate limit (per IP) is the same shape as peek but tighter —
// a successful redeem changes data, and the RPC's data-loss
// guard makes brute-force retries pointless past a few attempts.
// ============================================================

import { NextResponse, type NextRequest } from "next/server";

import { hashInviteToken } from "@/lib/auth/invitations";
import {
  requireApplicationRole,
  type AuthorizedAccount,
} from "@/lib/auth/application-session";
import { ACCESS_COOKIE, sameOrigin } from "@/lib/auth/application-http";
import { withApplicationDataRole } from "@/lib/db/app-data-context";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

function rpcErrorToResponse(err: unknown): NextResponse {
  const code = typeof err === 'object' && err !== null && 'code' in err
    ? String(err.code)
    : '';
  const message = err instanceof Error ? err.message : t('invitations.redeemFailed');
  if (code === "42501") {
    return NextResponse.json({ error: message }, { status: 401 });
  }
  if (code === "22023") {
    return NextResponse.json({ error: message }, { status: 400 });
  }
  if (code === "23505") {
    return NextResponse.json({ error: message }, { status: 409 });
  }
  console.error("[redeem] unexpected RPC error:", err);
  return NextResponse.json(
    { error: t('invitations.redeemFailed') },
    { status: 500 },
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  if (!sameOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  const ip = getClientIp(request);
  const limit = checkRateLimit(`redeem:${ip}`, RATE_LIMITS.invitationRedeem);
  if (!limit.success) return rateLimitResponse(limit);

  const { token } = await params;
  if (!token || typeof token !== "string") {
    return NextResponse.json(
      { error: t('invitations.missingToken') },
      { status: 400 },
    );
  }

  let identity: AuthorizedAccount;
  try {
    identity = await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value);
  } catch (error) {
    if (error instanceof Error && error.message === 'Unauthorized') {
      return NextResponse.json({ error: t('common.unauthorized') }, { status: 401 });
    }
    if (error instanceof Error && error.message === 'Forbidden') {
      return NextResponse.json({ error: t('common.forbidden') }, { status: 403 });
    }
    throw error;
  }

  let accountId: string;
  try {
    accountId = await withApplicationDataRole(identity, async client => {
      const result = await client.query<{ account_id: string }>(
        'SELECT public.redeem_invitation($1) AS account_id',
        [hashInviteToken(token)],
      );
      const accountId = result.rows[0]?.account_id;
      if (!accountId) throw new Error('Invitation redemption returned no account')
      return accountId;
    });
  } catch (error) {
    return rpcErrorToResponse(error);
  }

  return NextResponse.json({ ok: true, accountId });
}
