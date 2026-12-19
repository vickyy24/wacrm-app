/**
 * Recover an expired application access cookie before retrying a protected
 * same-origin request. Refresh tokens remain in HttpOnly cookies.
 */
export type SessionRecovery = "ready" | "expired" | "unavailable";

let recovery: Promise<SessionRecovery> | null = null;
let notified = false;

async function recoverUnderLock(): Promise<SessionRecovery> {
  try {
    // Another request or tab may already have refreshed the shared cookie.
    const context = await fetch("/api/app-auth/context", { cache: "no-store", credentials: "same-origin" });
    if (context.ok) return "ready";
    if (context.status !== 401) return "unavailable";

    const refreshed = await fetch("/api/app-auth/refresh", {
      method: "POST", credentials: "same-origin",
    });
    if (refreshed.ok) return "ready";
    if (refreshed.status !== 401) return "unavailable";

    // A concurrent tab can rotate the refresh token first.
    const recheck = await fetch("/api/app-auth/context", { cache: "no-store", credentials: "same-origin" });
    return recheck.ok ? "ready" : recheck.status === 401 ? "expired" : "unavailable";
  } catch {
    return "unavailable";
  }
}

export function recoverApplicationSession(): Promise<SessionRecovery> {
  if (!recovery) {
    const work = typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request("wacrm-session-refresh", recoverUnderLock).catch(() => recoverUnderLock())
      : recoverUnderLock();
    recovery = work.then((result) => {
      if (result === "ready") notified = false;
      return result;
    }).finally(() => { recovery = null; });
  }
  return recovery;
}

export async function fetchWithAppSession(
  input: string | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status !== 401 || typeof window === "undefined") return response;
  const url = new URL(input, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return response;

  // Only retry application authentication failures. A third-party API may
  // also return 401, and replaying its mutation could have side effects.
  const body = await response.clone().json().catch(() => null);
  if (body?.error !== "Unauthorized") return response;
  const result = await recoverApplicationSession();
  if (result === "ready") return fetch(input, init);
  if (result === "expired" && !notified) {
    notified = true;
    window.dispatchEvent(new Event("wacrm:session-expired"));
  }
  return response;
}
