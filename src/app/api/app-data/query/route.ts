import { NextResponse, type NextRequest } from "next/server";
import { ACCESS_COOKIE, sameOrigin } from "@/lib/auth/application-http";
import { requireApplicationRole, type AuthorizedAccount } from "@/lib/auth/application-session";
import { withApplicationDataRole } from "@/lib/db/app-data-context";
import type { PoolClient } from "pg";
import { transaction } from "@/lib/db/pool";
import { lockApplicationStatus, replayApplicationStatuses } from "@/lib/whatsapp/application-message-status";

const TABLES = new Set([
  "accounts", "profiles", "contacts", "tags", "contact_tags", "custom_fields",
  "contact_custom_values", "contact_notes", "conversations", "messages",
  "message_reactions", "whatsapp_config", "message_templates", "pipelines",
  "pipeline_stages", "deals", "broadcasts", "broadcast_recipients",
  "automations", "automation_steps", "automation_logs", "notifications",
  "member_presence", "flows", "flow_nodes", "flow_runs", "flow_run_events",
]);
const IDENTIFIER = /^[a-z][a-z0-9_]*$/;
const MAX_LIMIT = 1000;

const MINIMUM_ROLE: Record<string, "viewer" | "agent" | "admin"> = {
  contacts: "agent", contact_tags: "agent", contact_custom_values: "agent",
  contact_notes: "agent", conversations: "agent", message_reactions: "agent",
  deals: "agent", broadcasts: "agent", broadcast_recipients: "agent",
  automations: "agent", automation_steps: "agent", automation_logs: "agent",
  tags: "admin", custom_fields: "admin", whatsapp_config: "admin",
  message_templates: "admin", pipelines: "admin", pipeline_stages: "admin",
  accounts: "admin", profiles: "viewer", messages: "viewer",
  notifications: "viewer", member_presence: "viewer", flows: "agent",
  flow_nodes: "agent", flow_runs: "viewer", flow_run_events: "viewer",
};

const RELATIONS: Record<string, Record<string, {
  table: string; source: string; target: string; many?: boolean;
}>> = {
  conversations: { contacts: { table: "contacts", source: "contact_id", target: "id" } },
  contacts: { contact_tags: { table: "contact_tags", source: "id", target: "contact_id", many: true } },
  messages: { conversations: { table: "conversations", source: "conversation_id", target: "id" } },
  deals: {
    contacts: { table: "contacts", source: "contact_id", target: "id" },
    contact: { table: "contacts", source: "contact_id", target: "id" },
    assignee: { table: "profiles", source: "assigned_to", target: "user_id" },
    stage: { table: "pipeline_stages", source: "stage_id", target: "id" },
  },
  broadcast_recipients: { contact: { table: "contacts", source: "contact_id", target: "id" } },
  contact_tags: { tags: { table: "tags", source: "tag_id", target: "id" } },
  contact_custom_values: { custom_fields: { table: "custom_fields", source: "custom_field_id", target: "id" } },
  contact_notes: { profiles: { table: "profiles", source: "user_id", target: "user_id" } },
  automation_logs: {
    automation: { table: "automations", source: "automation_id", target: "id" },
    contact: { table: "contacts", source: "contact_id", target: "id" },
  },
  notifications: { contact: { table: "contacts", source: "contact_id", target: "id" } },
  pipeline_stages: { pipelines: { table: "pipelines", source: "pipeline_id", target: "id" } },
};

const FILTER_OPERATORS: Record<string, string> = {
  eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=",
  like: "LIKE", ilike: "ILIKE",
};
type Filter = { column: string; operator: string; value: unknown };
type Metadata = { columns: Set<string>; rowSecurity: boolean };
const HIDDEN_COLUMNS = new Set(["password_hash", "access_token", "app_secret", "refresh_token", "token_hash", "access_token_encrypted", "verify_token", "app_secret_binding"]);

function splitSelection(selection: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selection.length; index++) {
    if (selection[index] === "(") depth++;
    else if (selection[index] === ")") depth--;
    else if (selection[index] === "," && depth === 0) {
      parts.push(selection.slice(start, index).trim());
      start = index + 1;
    }
    if (depth < 0) throw new Error("Invalid selection");
  }
  if (depth !== 0) throw new Error("Invalid selection");
  parts.push(selection.slice(start).trim());
  if (parts.some((part) => !part)) throw new Error("Invalid selection");
  return parts;
}

async function getMetadata(client: PoolClient, table: string): Promise<Metadata> {
  if (!TABLES.has(table)) throw new Error("Table is unavailable");
  const result = await client.query<{ columns: string[]; row_security: boolean }>(
    `SELECT c.relrowsecurity AS row_security,
            array_agg(a.attname::text ORDER BY a.attnum) AS columns
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r', 'p')
        AND a.attnum > 0 AND NOT a.attisdropped GROUP BY c.oid`,
    [table],
  );
  if (!result.rows[0] || !result.rows[0].row_security) throw new Error("Table is unavailable");
  return { columns: new Set(result.rows[0].columns), rowSecurity: result.rows[0].row_security };
}

function scope(table: string, alias: string, metadata: Metadata, accountId: string, userId: string): { sql: string; values: unknown[] } {
  if (metadata.columns.has("account_id")) return { sql: `${alias}."account_id" = $1`, values: [accountId] };
  if (table === "accounts" && metadata.columns.has("id")) return { sql: `${alias}."id" = $1`, values: [accountId] };
  const scopedRelations: Record<string, string> = {
    contact_tags: `EXISTS (SELECT 1 FROM public.contacts scope_contact WHERE scope_contact.id = ${alias}.contact_id AND scope_contact.account_id = $1)`,
    contact_custom_values: `EXISTS (SELECT 1 FROM public.contacts scope_contact WHERE scope_contact.id = ${alias}.contact_id AND scope_contact.account_id = $1)`,
    pipeline_stages: `EXISTS (SELECT 1 FROM public.pipelines scope_pipeline WHERE scope_pipeline.id = ${alias}.pipeline_id AND scope_pipeline.account_id = $1)`,
    broadcast_recipients: `EXISTS (SELECT 1 FROM public.broadcasts scope_broadcast WHERE scope_broadcast.id = ${alias}.broadcast_id AND scope_broadcast.account_id = $1)`,
    automation_steps: `EXISTS (SELECT 1 FROM public.automations scope_automation WHERE scope_automation.id = ${alias}.automation_id AND scope_automation.account_id = $1)`,
    messages: `EXISTS (SELECT 1 FROM public.conversations scope_conversation WHERE scope_conversation.id = ${alias}.conversation_id AND scope_conversation.account_id = $1)`,
    message_reactions: `EXISTS (SELECT 1 FROM public.conversations scope_conversation WHERE scope_conversation.id = ${alias}.conversation_id AND scope_conversation.account_id = $1)`,
    flow_nodes: `EXISTS (SELECT 1 FROM public.flows scope_flow WHERE scope_flow.id = ${alias}.flow_id AND scope_flow.account_id = $1)`,
    flow_run_events: `EXISTS (SELECT 1 FROM public.flow_runs scope_run WHERE scope_run.id = ${alias}.flow_run_id AND scope_run.account_id = $1)`,
  };
  if (table === "profiles" && metadata.columns.has("user_id")) return { sql: `${alias}.account_id = $1`, values: [accountId] };
  if (table === "notifications" && metadata.columns.has("user_id")) return { sql: `${alias}.user_id = $2`, values: [accountId, userId] };
  const sql = scopedRelations[table];
  if (!sql) throw new Error("Table is unavailable");
  return { sql, values: [accountId] };
}

function quoteColumn(column: string, metadata: Metadata): string {
  if (!IDENTIFIER.test(column) || !metadata.columns.has(column)) throw new Error("Invalid column");
  return `"${column}"`;
}

function quoteIdentifier(identifier: string): string {
  if (!IDENTIFIER.test(identifier)) throw new Error("Invalid identifier");
  return `"${identifier}"`;
}

async function jsonProjection(
  selection: string,
  table: string,
  alias: string,
  metadata: Metadata,
  client: PoolClient,
  identity: AuthorizedAccount,
  depth = 0,
): Promise<string> {
  if (depth > 4) throw new Error("Invalid selection");
  const parts = splitSelection(selection || "*");
  const properties: string[] = [];
  for (const part of parts) {
    if (part === "*") {
      for (const column of metadata.columns) {
        if (table === "whatsapp_config" && column === "verify_token") {
          properties.push(`'verify_token', (${alias}."verify_token" IS NOT NULL)`);
          continue;
        }
        if (!HIDDEN_COLUMNS.has(column)) {
          properties.push(`'${column}', ${alias}.${quoteColumn(column, metadata)}`);
        }
      }
      continue;
    }
    const relationMatch = /^([a-z][a-z0-9_]*)(?::([a-z][a-z0-9_]*))?(?:![a-z][a-z0-9_]*)?\((.*)\)$/i.exec(part);
    if (relationMatch) {
      const first = relationMatch[1];
      const target = relationMatch[2] || first;
      const outputAlias = first;
      const relation = RELATIONS[table]?.[outputAlias] ?? RELATIONS[table]?.[target];
      if (!relation || relation.table !== target) throw new Error("Invalid relation");
      const relatedMetadata = await getMetadata(client, target);
      const relatedAlias = `rel${depth}`;
      const relatedScope = scope(target, relatedAlias, relatedMetadata, identity.accountId, identity.userId);
      const relatedProjection = await jsonProjection(
        relationMatch[3], target, relatedAlias, relatedMetadata, client, identity, depth + 1,
      );
      const value = relation.many ? `jsonb_agg(${relatedProjection})` : relatedProjection;
      const expression = `(SELECT ${value}
                            FROM public.${quoteIdentifier(target)} ${relatedAlias}
                           WHERE ${relatedAlias}.${quoteColumn(relation.target, relatedMetadata)} = ${alias}.${quoteColumn(relation.source, metadata)}
                             AND ${relatedScope.sql}
                           ${relation.many ? "" : "LIMIT 1"})`;
      properties.push(`'${outputAlias}', ${relation.many ? `COALESCE(${expression}, '[]'::jsonb)` : expression}`);
      continue;
    }
    const aliasMatch = /^([a-z][a-z0-9_]*):([a-z][a-z0-9_]*)$/i.exec(part);
    const column = aliasMatch ? aliasMatch[2] : part;
    const outputAlias = aliasMatch ? aliasMatch[1] : column;
    if (HIDDEN_COLUMNS.has(column)) throw new Error("Invalid column");
    properties.push(`'${outputAlias}', ${alias}.${quoteColumn(column, metadata)}`);
  }
  return `jsonb_build_object(${properties.join(", ")})`;
}

function compileFilters(
  filters: Filter[],
  any: Filter[],
  metadata: Metadata,
  alias: string,
  values: unknown[],
): string[] {
  if (!Array.isArray(filters) || !Array.isArray(any) || filters.length + any.length > 30) {
    throw new Error("Invalid filters");
  }
  const compile = (filter: Filter) => {
    if (!filter || !IDENTIFIER.test(filter.column) || !metadata.columns.has(filter.column) || HIDDEN_COLUMNS.has(filter.column)) throw new Error("Invalid filter");
    const column = `${alias}.${quoteColumn(filter.column, metadata)}`;
    if (filter.operator === "is") {
      if (filter.value !== null) throw new Error("Invalid filter");
      return `${column} IS NULL`;
    }
    if (filter.operator === "in") {
      if (!Array.isArray(filter.value) || filter.value.length > 1000) throw new Error("Invalid filter");
      values.push(filter.value);
      return `${column} = ANY($${values.length})`;
    }
    const operator = FILTER_OPERATORS[filter.operator];
    if (!operator || filter.value === null || typeof filter.value === "object") throw new Error("Invalid filter");
    values.push(filter.value);
    return `${column} ${operator} $${values.length}`;
  };
  const predicates = filters.map(compile);
  if (any.length) predicates.push(`(${any.map(compile).join(" OR ")})`);
  return predicates;
}

async function relatedRowsBelongToAccount(
  client: PoolClient,
  identity: AuthorizedAccount,
  table: string,
  row: Record<string, unknown>,
): Promise<boolean> {
  const checks: Record<string, { table: string; key: string }[]> = {
    contact_tags: [{ table: "contacts", key: "contact_id" }, { table: "tags", key: "tag_id" }],
    contact_custom_values: [{ table: "contacts", key: "contact_id" }, { table: "custom_fields", key: "custom_field_id" }],
    pipeline_stages: [{ table: "pipelines", key: "pipeline_id" }],
    broadcast_recipients: [{ table: "broadcasts", key: "broadcast_id" }, { table: "contacts", key: "contact_id" }],
    automation_steps: [{ table: "automations", key: "automation_id" }],
  };
  for (const check of checks[table] ?? []) {
    const id = row[check.key];
    if (id === undefined) continue;
    const result = await client.query(
      `SELECT 1 FROM public.${quoteIdentifier(check.table)} WHERE id = $1 AND account_id = $2`,
      [id, identity.accountId],
    );
    if (!result.rowCount) return false;
  }
  return true;
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const body = input as Record<string, unknown>;
  const table = body.table;
  const operation = body.operation ?? "select";
  if (typeof table !== "string" || !TABLES.has(table) ||
      !["select", "insert", "update", "delete", "upsert"].includes(String(operation))) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const minimum = operation === "select" && table === "message_templates"
    ? "viewer" : (MINIMUM_ROLE[table] ?? "viewer");
  let identity: AuthorizedAccount;
  try {
    identity = await requireApplicationRole(request.cookies.get(ACCESS_COOKIE)?.value, minimum);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof Error && error.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    console.error("[app-data/query] authorization failed", error);
    return NextResponse.json({ error: "Authorization unavailable" }, { status: 500 });
  }

  try {
    const result = await withApplicationDataRole(identity, async (client) => {
      const metadata = await getMetadata(client, table);
      const alias = "t";
      const accountScope = scope(table, alias, metadata, identity.accountId, identity.userId);
      const values = [...accountScope.values];
      const filters = compileFilters(
        (body.filters ?? []) as Filter[],
        (body.any ?? []) as Filter[],
        metadata,
        alias,
        values,
      );
      const extraFilters: string[] = [];
      if (body.tagIds !== undefined) {
        const tagIds = body.tagIds;
        if (table !== "contacts" || !Array.isArray(tagIds) || tagIds.length > 20 ||
            tagIds.some((id) => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id))) {
          throw new Error("Invalid tag filter");
        }
        if (tagIds.length) {
          values.push(tagIds);
          extraFilters.push(`EXISTS (SELECT 1 FROM public.contact_tags scoped_tag WHERE scoped_tag.contact_id = ${alias}.id AND scoped_tag.tag_id = ANY($${values.length}::uuid[]))`);
        }
      }
      const where = [accountScope.sql, ...filters, ...extraFilters].join(" AND ");

      if (operation === "select") {
        const selection = typeof body.columns === "string"
          ? body.columns
          : Array.isArray(body.columns) && body.columns.every((column) => typeof column === "string")
            ? body.columns.join(",")
            : "*";
        const projection = await jsonProjection(selection, table, alias, metadata, client, identity);
        const limit = body.limit ?? 100;
        const offset = body.offset ?? 0;
        if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_LIMIT ||
            !Number.isInteger(offset) || (offset as number) < 0 || (offset as number) > 1_000_000) {
          throw new Error("Invalid pagination");
        }
        const orders = Array.isArray(body.order)
          ? body.order as Array<{ column: string; ascending?: boolean }>
          : body.order && typeof body.order === "object"
            ? [body.order as { column: string; ascending?: boolean }]
            : [];
        if (orders.length > 5) throw new Error("Invalid order");
        const ordering = orders.map((order) => {
          if (HIDDEN_COLUMNS.has(order.column)) throw new Error("Invalid order");
          return `${alias}.${quoteColumn(order.column, metadata)} ${order.ascending === false ? "DESC" : "ASC"}`;
        }).join(", ");
        const pageValues = [...values, limit, offset];
        const rows = body.head ? { rows: [] as Array<{ row_data: unknown }> } : await client.query(
          `SELECT ${projection} AS row_data FROM public.${quoteIdentifier(table)} ${alias}
            WHERE ${where}${ordering ? ` ORDER BY ${ordering}` : ""}
            LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
          pageValues,
        );
        const data = rows.rows.map((row) => row.row_data);
        const count = body.count
          ? Number((await client.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM public.${quoteIdentifier(table)} ${alias} WHERE ${where}`,
              values,
            )).rows[0].count)
          : null;
        return { data: body.head ? null : body.single ? data[0] ?? null : data, count };
      }

      const role = identity.role;
      if (table === "whatsapp_config" && (operation !== "update" ||
          !body.values || typeof body.values !== "object" || Array.isArray(body.values) ||
          Object.keys(body.values).length !== 1 || typeof (body.values as Record<string, unknown>).mirror_inbound_media !== "boolean" ||
          body.returning)) throw new Error("Forbidden");
      const adminOnly = ["tags", "custom_fields", "whatsapp_config", "message_templates", "pipelines", "pipeline_stages", "automations", "automation_steps"].includes(table);
      if (adminOnly && role !== "owner" && role !== "admin") throw new Error("Forbidden");
      if (!adminOnly && ["contacts", "contact_tags", "contact_custom_values", "contact_notes", "conversations", "message_reactions", "deals", "broadcasts", "broadcast_recipients", "automation_logs"].includes(table) &&
          !["owner", "admin", "agent"].includes(role)) throw new Error("Forbidden");

      const rawRows = Array.isArray(body.values) ? body.values : [body.values];
      if (operation === "insert" || operation === "upsert") {
        if (!rawRows.length || rawRows.length > 500 || rawRows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
          throw new Error("Invalid values");
        }
        const inserted: unknown[] = [];
        for (const raw of rawRows as Record<string, unknown>[]) {
          if (!await relatedRowsBelongToAccount(client, identity, table, raw)) throw new Error("Forbidden");
          const row = { ...raw };
          delete row.account_id;
          delete row.user_id;
          const fields = Object.keys(row);
          if (fields.some((field) => !metadata.columns.has(field) || !IDENTIFIER.test(field))) throw new Error("Invalid values");
          const columnNames = [...fields];
          const parameters: unknown[] = [];
          const placeholders = fields.map((field) => {
            parameters.push(row[field]);
            return `$${parameters.length}`;
          });
          if (metadata.columns.has("account_id")) {
            columnNames.push("account_id");
            parameters.push(identity.accountId);
            placeholders.push('$' + parameters.length);
          }
          if (metadata.columns.has("user_id")) {
            columnNames.push("user_id");
            parameters.push(identity.userId);
            placeholders.push('$' + parameters.length);
          }
          if (!columnNames.length) throw new Error("Invalid values");
          let sql = `INSERT INTO public.${quoteIdentifier(table)} (${columnNames.map(quoteIdentifier).join(", ")})
                     VALUES (${placeholders.join(", ")})`;
          if (operation === "upsert") {
            const conflict = typeof body.onConflict === "string" ? body.onConflict.split(",").map((part) => part.trim()) : ["id"];
            if (!conflict.length || conflict.some((column) => !metadata.columns.has(column) || !IDENTIFIER.test(column))) throw new Error("Invalid conflict target");
            const updates = fields.filter((field) => !conflict.includes(field));
            if (!updates.length) throw new Error("Invalid values");
            sql += ` ON CONFLICT (${conflict.map(quoteIdentifier).join(", ")}) DO UPDATE SET ${updates.map((field) => `${quoteIdentifier(field)} = EXCLUDED.${quoteIdentifier(field)}`).join(", ")}`;
          }
          sql += " RETURNING *";
          const insertedRow = await client.query(sql, parameters);
          if (insertedRow.rows[0]) inserted.push(insertedRow.rows[0]);
        }
        return { data: body.returning ? body.single ? inserted[0] ?? null : inserted : null, count: null };
      }

      if (operation === "update") {
        const row = body.values;
        if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid values");
        const updates = { ...(row as Record<string, unknown>) };
        delete updates.account_id;
        delete updates.user_id;
        const fields = Object.keys(updates);
        if (!fields.length || fields.some((field) => !metadata.columns.has(field) || !IDENTIFIER.test(field))) throw new Error("Invalid values");
        const assignments = fields.map((field) => {
          values.push(updates[field]);
          return `${quoteColumn(field, metadata)} = $${values.length}`;
        });
        const returning = body.returning ? " RETURNING *" : "";
        const updated = await client.query(
          `UPDATE public.${quoteIdentifier(table)} ${alias} SET ${assignments.join(", ")} WHERE ${where}${returning}`,
          values,
        );
        return { data: body.returning ? body.single ? updated.rows[0] ?? null : updated.rows : null, count: updated.rowCount ?? 0 };
      }

      const deleted = await client.query(
        `DELETE FROM public.${quoteIdentifier(table)} ${alias} WHERE ${where}`,
        values,
      );
      return { data: null, count: deleted.rowCount ?? 0 };
    });
    const updates = body.values as Record<string, unknown> | undefined;
    if (table === "broadcast_recipients" && operation === "update" && result.count && updates?.status === "sent" &&
        typeof updates.whatsapp_message_id === "string" && updates.whatsapp_message_id.length <= 256) {
      const wamid = updates.whatsapp_message_id;
      try {
        await transaction(async client => {
          await lockApplicationStatus(client, identity.accountId, wamid);
          await replayApplicationStatuses(client, identity.accountId, wamid);
        });
      } catch {
        console.error("[broadcast] could not replay early delivery receipts");
      }
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Error && /^(Invalid|Forbidden|Table is unavailable)/.test(error.message)) {
      return NextResponse.json({ error: error.message }, { status: error.message === "Forbidden" ? 403 : 400 });
    }
    console.error("[app-data/query] operation failed", error);
    return NextResponse.json({ error: "Data request failed" }, { status: 500 });
  }
}
