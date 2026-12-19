import { NextRequest, NextResponse } from "next/server";
import { POST as queryApplicationData } from "../query/route";

export async function POST(request: NextRequest) {
  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const body = input as Record<string, unknown>;
  if (typeof body.table !== "string" ||
      (body.columns !== undefined && !Array.isArray(body.columns)) ||
      ["insert", "update", "delete", "upsert"].includes(String(body.operation))) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const delegated = new NextRequest(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify({ ...body, operation: "select" }),
  });
  return queryApplicationData(delegated);
}
