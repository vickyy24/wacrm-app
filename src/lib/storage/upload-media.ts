import { fetchWithAppSession } from "@/lib/auth/application-fetch";
import { MEDIA_PART_BYTES, MEDIA_MAX_SIZE, supportedMediaType } from "./application-media-policy";
import { getT } from "@/lib/i18n/translate";
import { mediaProxyUrl, type MediaBucket } from "./media-ref";

const t = getT("LibErrors");

/**
 * Shared media-upload helper for Supabase Storage buckets that use the
 * account-scoped path convention introduced in migration 020
 * (`flow-media`) and reused by migration 023 (`chat-media`):
 *
 *   <bucket>/account-<account_id>/<timestamp>-<basename>.<ext>
 *
 * The first path segment (`account-<uuid>`) is what the bucket's RLS
 * write policies match on, so every caller MUST go through here rather
 * than hand-rolling a path — a mismatched segment is silently rejected
 * by RLS. Both the Flows builder (`node-config-form`) and the inbox
 * composer call this so the logic lives in exactly one place.
 */

/** 16 MB — matches the `file_size_limit` on both buckets (migrations 016/020/023). */
export const MEDIA_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Per-kind upload ceilings that mirror Meta's WhatsApp Cloud API caps so
 * a file that the bucket would accept (≤16 MB) but Meta would reject is
 * caught client-side BEFORE upload — otherwise it lands in storage as an
 * orphan and the send fails with a confusing 400. Images are Meta's
 * tightest cap at 5 MB; documents are held at the 16 MB bucket limit
 * (Meta allows 100 MB, but the bucket — and shared-hosting upload UX —
 * caps lower).
 */
export const MEDIA_MAX_BYTES_BY_KIND = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 16 * 1024 * 1024,
} as const;

/**
 * Build the account-scoped object path for an upload. Pure + exported so
 * it can be unit-tested without a Supabase client.
 *
 * - `basename` is stripped of its extension, lower-cased non-safe chars
 *   are collapsed to `_`, and it's capped at 40 chars (falls back to
 *   "file" when empty).
 * - The timestamp + the original name keep collisions between two
 *   concurrent uploads astronomically unlikely.
 *
 * `now = null` omits the timestamp prefix entirely. That's for callers
 * whose name is already unique AND who need the path to be *stable*
 * across repeated calls — the inbound mirror (`@/lib/whatsapp/
 * mirror-inbound-media`) keys on Meta's media id so a redelivered
 * webhook rewrites one object instead of orphaning a second copy.
 *
 * `subfolder` inserts one level below `account-<id>`. The bucket's RLS
 * write policies only match the FIRST path segment (migrations 020/023),
 * so nesting below it is free.
 */
export function buildMediaPath(
  accountId: string,
  fileName: string,
  now: number | null = Date.now(),
  subfolder?: string,
): string {
  // Only treat the trailing segment as an extension when there's a real
  // one — a bare name like "README" has no extension and falls back to
  // "bin" rather than becoming "readme".
  const hasExt = /\.[^.]+$/.test(fileName);
  const ext = hasExt ? fileName.split(".").pop()!.toLowerCase() : "bin";
  const safeBase =
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 40) || "file";
  const dir = subfolder
    ? `account-${accountId}/${subfolder}`
    : `account-${accountId}`;
  const stamp = now === null ? "" : `${now}-`;
  return `${dir}/${stamp}${safeBase}.${ext}`;
}

export interface UploadAccountMediaResult {
  mediaUrl: string;
  /** Storage object path (account-scoped). */
  path: string;
}

/**
 * Upload a file to an account-scoped Storage bucket. Throws with a
 * user-facing message on auth / account-resolution / upload failure —
 * callers surface it via a toast.
 *
 * Size validation is the caller's responsibility (limits can differ per
 * feature); `MEDIA_MAX_BYTES` is exported for the common case.
 */
export async function uploadAccountMedia(
  bucket: MediaBucket,
  file: File,
): Promise<UploadAccountMediaResult> {
  const context = await fetchWithAppSession("/api/app-auth/context", { cache: "no-store" });
  if (!context.ok) throw new Error(t("upload.notSignedIn"));
  const { profile } = await context.json();
  if (!profile?.account_id) throw new Error(t("upload.accountUnresolved"));
  if (file.size < 1 || file.size > MEDIA_MAX_SIZE || !supportedMediaType(file.type)) {
    throw new Error("Unsupported file type or size");
  }
  const path = buildMediaPath(profile.account_id as string, file.name, Date.now(), crypto.randomUUID());
  const uploadId = crypto.randomUUID();
  const url = "/api/app-data/media?bucket=" + encodeURIComponent(bucket) + "&path=" + encodeURIComponent(path);
  try {
    for (let start = 0, part = 0; start < file.size; start += MEDIA_PART_BYTES, part++) {
      const response = await fetchWithAppSession(url, {
        method: "POST",
        headers: { "x-upload-id": uploadId, "x-part-index": String(part), "x-file-size": String(file.size),
          "x-media-type": file.type, "content-type": "application/octet-stream" },
        body: file.slice(start, start + MEDIA_PART_BYTES),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? "Upload failed");
      }
    }
  } catch (error) {
    void fetchWithAppSession(url, { method: "DELETE" }).catch(() => {});
    throw error;
  }

  return { mediaUrl: mediaProxyUrl(bucket, path), path };
}

/**
 * Delete a previously-uploaded object. Used to GC media that was staged
 * (uploaded) but never sent — a cancelled draft or a failed Meta send —
 * so abandoned attachments don't accumulate in the bucket. The
 * DELETE is gated by the same account-scoped RLS policy as the upload,
 * so a caller can only remove objects under their own account folder.
 *
 * Best-effort: callers fire-and-forget and swallow errors (a missed
 * delete is a storage nit, not something to surface to the user).
 */
export async function deleteAccountMedia(
  bucket: string,
  path: string,
): Promise<void> {
  const url = "/api/app-data/media?bucket=" + encodeURIComponent(bucket) + "&path=" + encodeURIComponent(path);
  const response = await fetchWithAppSession(url, { method: "DELETE" });
  if (!response.ok) throw new Error("Could not delete media");
}
