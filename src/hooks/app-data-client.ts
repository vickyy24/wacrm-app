"use client";

import { fetchWithAppSession } from "@/lib/auth/application-fetch";

type Filter = { column: string; operator: string; value: unknown };
type Result<T = any> = {
  data: T | null;
  error: any;
  count: number | null;
};

class AppDataQuery implements PromiseLike<any> {
  private readonly query: Record<string, unknown>;

  constructor(table: string) {
    this.query = { table, operation: "select", filters: [], order: [] };
  }

  select(columns = "*", options?: { count?: string; head?: boolean }) {
    this.query.columns = columns;
    this.query.returning = this.query.operation !== "select";
    if (options?.count) this.query.count = true;
    if (options?.head) this.query.head = true;
    return this;
  }

  insert(values: unknown) {
    this.query.operation = "insert";
    this.query.values = values;
    return this;
  }

  update(values: unknown) {
    this.query.operation = "update";
    this.query.values = values;
    return this;
  }

  delete() {
    this.query.operation = "delete";
    return this;
  }

  upsert(values: unknown, options?: { onConflict?: string }) {
    this.query.operation = "upsert";
    this.query.values = values;
    if (options?.onConflict) this.query.onConflict = options.onConflict;
    return this;
  }

  eq(column: string, value: unknown) {
    return this.filter(column, "eq", value);
  }

  neq(column: string, value: unknown) {
    return this.filter(column, "neq", value);
  }

  gt(column: string, value: unknown) {
    return this.filter(column, "gt", value);
  }

  gte(column: string, value: unknown) {
    return this.filter(column, "gte", value);
  }

  lt(column: string, value: unknown) {
    return this.filter(column, "lt", value);
  }

  lte(column: string, value: unknown) {
    return this.filter(column, "lte", value);
  }

  like(column: string, value: unknown) {
    return this.filter(column, "like", value);
  }

  ilike(column: string, value: unknown) {
    return this.filter(column, "ilike", value);
  }

  is(column: string, value: null | boolean) {
    return this.filter(column, "is", value);
  }

  in(column: string, values: readonly unknown[]) {
    return this.filter(column, "in", values);
  }

  match(values: Record<string, unknown>) {
    for (const [column, value] of Object.entries(values)) this.eq(column, value);
    return this;
  }

  or(expression: string) {
    const any: Filter[] = [];
    for (const part of expression.split(",")) {
      const match = /^([a-z][a-z0-9_]*)\.(eq|neq|gt|gte|lt|lte|like|ilike)\.(.*)$/i.exec(part);
      if (!match) throw new Error("Unsupported filter");
      any.push({ column: match[1], operator: match[2], value: match[3] });
    }
    this.query.any = any;
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    (this.query.order as Array<{ column: string; ascending?: boolean }>).push({
      column,
      ascending: options?.ascending,
    });
    return this;
  }

  range(from: number, to: number) {
    this.query.offset = from;
    this.query.limit = Math.max(0, to - from + 1);
    return this;
  }

  limit(limit: number) {
    this.query.limit = limit;
    return this;
  }

  single() {
    this.query.single = true;
    this.query.limit = 1;
    return this;
  }

  maybeSingle() {
    return this.single();
  }

  private filter(column: string, operator: string, value: unknown) {
    (this.query.filters as Filter[]).push({ column, operator, value });
    return this;
  }

  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return fetchWithAppSession("/api/app-data/query", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(this.query),
    })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          return {
            data: null,
            error: { message: body.error ?? "Data request failed" },
            count: null,
          } satisfies Result;
        }
        return body as Result;
      })
      .then(onfulfilled ?? undefined, onrejected ?? undefined);
  }
}

export function createAppDataClient(): any {
  const table = (name: string) => new AppDataQuery(name);
  return {
    table,
    // Kept only for scoped helpers that accept a SupabaseClient-shaped object;
    // this adapter sends requests exclusively to application-owned routes.
    from: table,
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      const response = await fetchWithAppSession("/api/app-data/rpc", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, args }),
      });
      const body = await response.json().catch(() => ({}));
      return response.ok
        ? { data: body.data ?? null, error: null }
        : { data: null, error: { message: body.error ?? "Data request failed" } };
    },
    runAppDataAction: async (name: string, args: Record<string, unknown> = {}) => {
      const response = await fetchWithAppSession("/api/app-data/rpc", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, args }),
      });
      const body = await response.json().catch(() => ({}));
      return response.ok
        ? { data: body.data ?? null, error: null }
        : { data: null, error: { message: body.error ?? "Data request failed" } };
    },
    uploadFile: async (
      bucket: string,
      path: string,
      file: Blob,
      options?: { contentType?: string; upsert?: boolean },
    ) => {
      const form = new FormData();
      form.set("file", file);
      form.set("path", path);
      form.set("upsert", options?.upsert ? "true" : "false");
      form.set("contentType", options?.contentType ?? file.type);
      const response = await fetchWithAppSession(`/api/app-data/storage/${encodeURIComponent(bucket)}`, {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      const body = await response.json().catch(() => ({}));
      return response.ok
        ? { data: body, error: null }
        : { data: null, error: { message: body.error ?? "Upload failed" } };
    },
    getFileUrl: (bucket: string, path: string) =>
      `/api/app-data/storage/${encodeURIComponent(bucket)}?path=${encodeURIComponent(path)}`,
  };
}
