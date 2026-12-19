import { NextResponse, type NextRequest } from "next/server";
import { ACCESS_COOKIE, sameOrigin } from "@/lib/auth/application-http";
import { requireApplicationRole } from "@/lib/auth/application-session";
import { withApplicationDataRole } from "@/lib/db/app-data-context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const { name, args } = body as { name?: unknown; args?: unknown };
  if (typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  let identity;
  try {
    identity = await requireApplicationRole(
      request.cookies.get(ACCESS_COOKIE)?.value,
      name === "touch_presence" ? "viewer" : "agent",
    );
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof Error && error.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    console.error("[app-data/rpc] authorization failed", error);
    return NextResponse.json({ error: "Authorization unavailable" }, { status: 500 });
  }
  const input = args as Record<string, unknown>;
  try {
    const data = await withApplicationDataRole(identity, async (client) => {
      if (name === "touch_presence") {
        const status = input.p_status ?? "online";
        if (status !== "online" && status !== "away") throw new Error("Invalid request");
        await client.query("SELECT public.touch_presence($1)", [status]);
        return null;
      }

      const broadcastId = input.p_broadcast_id;
      if (!["acquire_broadcast_delivery_lease", "renew_broadcast_delivery_lease", "broadcast_delivery_in_flight"].includes(name) ||
          typeof broadcastId !== "string" || !UUID.test(broadcastId)) {
        throw new Error("Invalid request");
      }
      const broadcast = await client.query(
        "SELECT 1 FROM public.broadcasts WHERE id = $1 AND account_id = $2",
        [broadcastId, identity.accountId],
      );
      if (!broadcast.rowCount) throw new Error("Not found");

      if (name === "acquire_broadcast_delivery_lease") {
        return (await client.query("SELECT public.acquire_broadcast_delivery_lease($1) AS value", [broadcastId])).rows[0].value;
      }
      if (name === "renew_broadcast_delivery_lease") {
        const held = input.p_held;
        if (typeof held !== "string" || !Number.isFinite(Date.parse(held))) throw new Error("Invalid request");
        return (await client.query("SELECT public.renew_broadcast_delivery_lease($1, $2::timestamptz) AS value", [broadcastId, held])).rows[0].value;
      }
      return (await client.query("SELECT public.broadcast_delivery_in_flight($1) AS value", [broadcastId])).rows[0].value;
    });
    return NextResponse.json({ data });
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid request") {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message === "Not found") {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error("[app-data/rpc] operation failed", error);
    return NextResponse.json({ error: "Operation failed" }, { status: 500 });
  }
}
