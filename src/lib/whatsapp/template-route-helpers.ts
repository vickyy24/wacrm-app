import { NextRequest, NextResponse } from 'next/server';
import { requireWhatsappAccount, whatsappAccountError } from './account-context';
import { createTemplateStore, type TemplateStore } from './template-store';
import type { AuthorizedAccount } from '@/lib/auth/application-session';
import { decrypt } from '@/lib/whatsapp/encryption';
import type { TemplatePayload } from '@/lib/whatsapp/template-validators';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';

/**
 * Helpers for the /api/whatsapp/templates/* routes. Each returns its value
 * or a `response` the handler returns as-is; auth errors from `requireRole`
 * propagate to the handler's catch.
 */

const t = getT('Api');

type Failure = { ok: false; response: NextResponse };

/** WHATSAPP_TEMPLATES_DRY_RUN=true|1 skips every Meta call. */
export function isTemplatesDryRun(): boolean {
  return (
    process.env.WHATSAPP_TEMPLATES_DRY_RUN === 'true' ||
    process.env.WHATSAPP_TEMPLATES_DRY_RUN === '1'
  );
}

/** Require an admin caller and apply the whatsapp-admin rate limit. */
export async function requireTemplateAdmin(request: Request): Promise<
  { ok: true; ctx: AuthorizedAccount & { supabase: TemplateStore } } | Failure
> {
  let identity: AuthorizedAccount;
  try {
    identity = await requireWhatsappAccount(new NextRequest(request.url, {
      method: request.method, headers: request.headers,
    }), 'admin', true);
  } catch (error) {
    return { ok: false, response: whatsappAccountError(error) };
  }
  const ctx = { ...identity, supabase: createTemplateStore(identity.accountId) };

  const limit = checkRateLimit(
    `whatsapp-admin:${ctx.userId}`,
    RATE_LIMITS.whatsappAdmin
  );
  if (!limit.success) return { ok: false, response: rateLimitResponse(limit) };

  return { ok: true, ctx };
}

/** Parse the JSON request body as a TemplatePayload (400 on bad JSON). */
export async function readTemplatePayload(
  request: Request
): Promise<{ ok: true; payload: TemplatePayload } | Failure> {
  try {
    return { ok: true, payload: (await request.json()) as TemplatePayload };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('templates.invalidJsonBody') },
        { status: 400 }
      ),
    };
  }
}

/** message_templates columns copied verbatim from a TemplatePayload. */
export function templatePayloadColumns(payload: TemplatePayload) {
  return {
    header_type: payload.header_type ?? null,
    header_content: payload.header_content ?? null,
    header_media_url: payload.header_media_url ?? null,
    header_handle: payload.header_handle ?? null,
    body_text: payload.body_text,
    footer_text: payload.footer_text ?? null,
    buttons: payload.buttons ?? null,
    sample_values: payload.sample_values ?? null,
  };
}

/** WABA id + decrypted token from whatsapp_config (400 if missing). */
export async function loadWabaCredentials(
  supabase: TemplateStore,
  accountId: string
): Promise<{ ok: true; wabaId: string; accessToken: string } | Failure> {
  const { data: config, error: configError } = await supabase
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .single();

  if (configError || !config) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('common.whatsappNotConfiguredConnect') },
        { status: 400 }
      ),
    };
  }

  if (!config.waba_id) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('common.wabaIdMissing') },
        { status: 400 }
      ),
    };
  }

  return {
    ok: true,
    wabaId: config.waba_id,
    accessToken: decrypt(config.access_token),
  };
}
