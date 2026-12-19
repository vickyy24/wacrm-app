import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PoolClient } from 'pg'
import type { AuthorizedAccount } from '@/lib/auth/application-session'
import { query, transaction } from './pool'
import { withApplicationDataRole } from './app-data-context'
import { encodeApplicationRpcValue } from './rpc-values'

const TABLES = new Set([
  'account_invitations', 'accounts', 'ai_configs', 'ai_knowledge_chunks',
  'ai_knowledge_documents', 'ai_usage_log', 'api_keys', 'automation_logs',
  'automation_pending_executions', 'automation_steps', 'automations',
  'broadcast_recipients', 'broadcasts', 'contact_custom_values', 'contact_notes',
  'contact_tags', 'contacts', 'conversations', 'custom_fields', 'deals',
  'flow_nodes', 'flow_run_events', 'flow_runs', 'flows', 'member_presence',
  'message_reactions', 'message_templates', 'messages', 'notifications',
  'pending_message_statuses', 'pipeline_stages', 'pipelines', 'profiles',
  'quick_replies', 'tags', 'webhook_endpoints', 'whatsapp_config',
])
const FUNCTIONS = new Set([
  'claim_ai_reply_slot', 'match_ai_knowledge_semantic', 'match_ai_knowledge_fts',
  'increment_automation_execution_count', 'increment_flow_execution_count',
  'record_webhook_failure', 'create_broadcast_with_recipients',
  'broadcast_delivery_in_flight', 'leave_account', 'set_member_role',
  'remove_account_member', 'transfer_account_ownership', 'list_timed_out_flow_runs',
  'replace_flow_graph', 'peek_invitation', 'bump_conversation_on_inbound',
])
const identifier = /^[a-z][a-z0-9_]*$/
const operators: Record<string, string> = {
  eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=',
  like: 'LIKE', ilike: 'ILIKE',
}
type Columns = Map<string, string>
type Link = { src: string; dst: string; src_col: string; dst_col: string; name: string }
type Filter = { column: string; op: string; value: unknown }
type Result = { data: any; error: { message: string; code?: string } | null; count: number | null }

const columnsCache = new Map<string, Promise<Columns>>()
let linksCache: Promise<Link[]> | undefined

function ident(value: string): string {
  if (!identifier.test(value)) throw new Error('Invalid identifier')
  return '"' + value + '"'
}

function columns(table: string): Promise<Columns> {
  if (!TABLES.has(table)) throw new Error('Table is unavailable')
  let entry = columnsCache.get(table)
  if (!entry) {
    entry = query<{ column_name: string; data_type: string }>(
      "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    ).then(result => new Map(result.rows.map(row => [row.column_name, row.data_type])))
    columnsCache.set(table, entry)
    entry.catch(() => columnsCache.delete(table))
  }
  return entry
}

function links(): Promise<Link[]> {
  if (!linksCache) {
    linksCache = query<Link>(
      "SELECT s.relname AS src, d.relname AS dst, a.attname AS src_col, b.attname AS dst_col, c.conname AS name " +
      "FROM pg_constraint c JOIN pg_class s ON s.oid = c.conrelid " +
      "JOIN pg_class d ON d.oid = c.confrelid " +
      "JOIN pg_namespace sn ON sn.oid = s.relnamespace JOIN pg_namespace dn ON dn.oid = d.relnamespace " +
      "JOIN pg_attribute a ON a.attrelid = s.oid AND a.attnum = c.conkey[1] " +
      "JOIN pg_attribute b ON b.attrelid = d.oid AND b.attnum = c.confkey[1] " +
      "WHERE c.contype = 'f' AND sn.nspname = 'public' AND dn.nspname = 'public' " +
      "AND cardinality(c.conkey) = 1 AND cardinality(c.confkey) = 1",
    ).then(result => result.rows)
    linksCache.catch(() => { linksCache = undefined })
  }
  return linksCache
}

function splitParts(value: string): string[] {
  let depth = 0
  let start = 0
  const parts: string[] = []
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++
    if (value[i] === ')') depth--
    if (depth < 0) throw new Error('Invalid expression')
    if (value[i] === ',' && depth === 0) {
      parts.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  if (depth) throw new Error('Invalid expression')
  parts.push(value.slice(start).trim())
  if (parts.some(part => !part)) throw new Error('Invalid expression')
  return parts
}

async function relation(table: string, target: string, hint?: string) {
  if (!TABLES.has(target)) throw new Error('Relation is unavailable')
  const matches = (await links()).filter(link =>
    (link.src === table && link.dst === target) || (link.dst === table && link.src === target),
  ).filter(link => !hint || hint === 'inner' || hint === link.name || hint === link.src_col)
  if (matches.length !== 1) throw new Error('Ambiguous or missing relation')
  const link = matches[0]
  return link.src === table
    ? { source: link.src_col, target: link.dst_col, many: false }
    : { source: link.dst_col, target: link.src_col, many: true }
}

function columnSql(name: string, cols: Columns, alias: string): string {
  const match = /^([a-z][a-z0-9_]*)(?:->>([a-z][a-z0-9_]*))?$/.exec(name)
  if (!match || !cols.has(match[1])) throw new Error('Invalid column')
  return alias + '.' + ident(match[1]) + (match[2] ? "->>'" + match[2] + "'" : '')
}

async function projection(selection: string, table: string, alias: string, depth = 0): Promise<string> {
  if (depth > 4) throw new Error('Selection is too deep')
  const cols = await columns(table)
  const pieces: string[] = []
  let all = false
  for (const part of splitParts(selection || '*')) {
    if (part === '*') { all = true; continue }
    const nested = /^([a-z][a-z0-9_]*)(?::([a-z][a-z0-9_]*))?(?:!([a-z][a-z0-9_]*))?\((.*)\)$/i.exec(part)
    if (nested) {
      const output = nested[1], target = nested[2] || nested[1], hint = nested[3]
      const rel = await relation(table, target, hint)
      const child = 'r' + depth
      const value = await projection(nested[4], target, child, depth + 1)
      const expr = '(SELECT ' + (rel.many ? 'jsonb_agg(' + value + ')' : value) +
        ' FROM public.' + ident(target) + ' ' + child + ' WHERE ' +
        child + '.' + ident(rel.target) + ' = ' + alias + '.' + ident(rel.source) +
        (rel.many ? '' : ' LIMIT 1') + ')'
      pieces.push("'" + output + "', " + (rel.many ? "COALESCE(" + expr + ", '[]'::jsonb)" : expr))
      continue
    }
    const match = /^([a-z][a-z0-9_]*)(?::([a-z][a-z0-9_]*))?$/.exec(part)
    if (!match) throw new Error('Invalid selection')
    pieces.push("'" + match[1] + "', " + columnSql(match[2] || match[1], cols, alias))
  }
  const object = pieces.length ? 'jsonb_build_object(' + pieces.join(', ') + ')' : "'{}'::jsonb"
  return all ? '(to_jsonb(' + alias + ') || ' + object + ')' : object
}

function bind(values: unknown[], value: unknown): string {
  values.push(value)
  return '$' + values.length
}

function filterSql(filter: Filter, cols: Columns, values: unknown[], alias = 't'): string {
  const col = columnSql(filter.column, cols, alias)
  if (filter.op === 'is') {
    if (filter.value === null || filter.value === 'null') return col + ' IS NULL'
    if (filter.value === true || filter.value === 'true') return col + ' IS TRUE'
    if (filter.value === false || filter.value === 'false') return col + ' IS FALSE'
    throw new Error('Invalid filter')
  }
  if (filter.op === 'in') {
    if (!Array.isArray(filter.value) || filter.value.length > 1000) throw new Error('Invalid filter')
    return col + ' = ANY(' + bind(values, filter.value) + ')'
  }
  if (filter.op === 'contains') {
    const key = filter.column.split('->>')[0]
    const val = cols.get(key) === 'jsonb' || cols.get(key) === 'json'
      ? JSON.stringify(filter.value) : filter.value
    return col + ' @> ' + bind(values, val)
  }
  const op = operators[filter.op]
  if (!op) throw new Error('Invalid filter')
  return col + ' ' + op + ' ' + bind(values, filter.value)
}

function expressionSql(expr: string, cols: Columns, values: unknown[]): string {
  const group = /^(and|or)\((.*)\)$/.exec(expr)
  if (group) return '(' + splitParts(group[2]).map(part => expressionSql(part, cols, values))
    .join(group[1] === 'and' ? ' AND ' : ' OR ') + ')'
  const match = /^([a-z][a-z0-9_]*)\.(eq|neq|gt|gte|lt|lte|like|ilike|is)\.(.*)$/.exec(expr)
  if (!match) throw new Error('Invalid filter expression')
  return filterSql({ column: match[1], op: match[2], value: match[3] }, cols, values)
}

function dbValue(value: unknown, type?: string): unknown {
  return (type === 'json' || type === 'jsonb') && value !== null ? JSON.stringify(value) : value
}

function normalize(value: unknown): any {
  return value === undefined ? null : JSON.parse(JSON.stringify(value))
}

function errorResult(error: unknown): Result {
  const e = error as { message?: string; code?: string }
  return { data: null, count: null, error: { message: e.message || 'Database request failed', code: e.code } }
}

type Run = <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>

class PostgresQuery implements PromiseLike<Result> {
  private operation = 'select'
  private selection = '*'
  private filters: Filter[] = []
  private expressions: string[] = []
  private orders: { column: string; ascending: boolean; nullsFirst?: boolean }[] = []
  private maximum = 1000
  private offset = 0
  private cardinality: 'many' | 'single' | 'maybe' = 'many'
  private values: any
  private conflict?: string
  private ignoreDuplicates = false
  private returning = false
  private count = false
  private head = false
  private signal?: AbortSignal

  constructor(private table: string, private run: Run) {}

  select(selection = '*', options?: { count?: string; head?: boolean }) {
    this.selection = selection
    this.returning = true
    this.count = !!options?.count
    this.head = !!options?.head
    return this
  }
  insert(value: unknown) { this.operation = 'insert'; this.values = value; return this }
  update(value: unknown) { this.operation = 'update'; this.values = value; return this }
  upsert(value: unknown, options?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.operation = 'upsert'; this.values = value; this.conflict = options?.onConflict
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false; return this
  }
  delete() { this.operation = 'delete'; return this }
  filter(column: string, op: string, value: unknown) { this.filters.push({ column, op, value }); return this }
  eq(c: string, v: unknown) { return this.filter(c, 'eq', v) }
  neq(c: string, v: unknown) { return this.filter(c, 'neq', v) }
  gt(c: string, v: unknown) { return this.filter(c, 'gt', v) }
  gte(c: string, v: unknown) { return this.filter(c, 'gte', v) }
  lt(c: string, v: unknown) { return this.filter(c, 'lt', v) }
  lte(c: string, v: unknown) { return this.filter(c, 'lte', v) }
  like(c: string, v: unknown) { return this.filter(c, 'like', v) }
  ilike(c: string, v: unknown) { return this.filter(c, 'ilike', v) }
  is(c: string, v: unknown) { return this.filter(c, 'is', v) }
  in(c: string, v: unknown[]) { return this.filter(c, 'in', v) }
  contains(c: string, v: unknown) { return this.filter(c, 'contains', v) }
  match(values: Record<string, unknown>) {
    for (const [c, v] of Object.entries(values)) this.eq(c, v)
    return this
  }
  or(value: string) { this.expressions.push(value); return this }
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }) {
    this.orders.push({ column, ascending: options?.ascending !== false, nullsFirst: options?.nullsFirst })
    return this
  }
  abortSignal(signal: AbortSignal) { this.signal = signal; return this }
  limit(value: number) { this.maximum = value; return this }
  range(from: number, to: number) { this.offset = from; this.maximum = to - from + 1; return this }
  single() { this.cardinality = 'single'; return this }
  maybeSingle() { this.cardinality = 'maybe'; return this }

  private async execute(): Promise<Result> {
    try {
      const cols = await columns(this.table)
      const table = 'public.' + ident(this.table)
      const values: unknown[] = []
      const predicates: string[] = []
      const selectedRelations = new Map<string, string>()
      for (const part of splitParts(this.selection || '*')) {
        const nested = /^([a-z][a-z0-9_]*)(?::([a-z][a-z0-9_]*))?(?:!([a-z][a-z0-9_]*))?\(/i.exec(part)
        if (!nested) continue
        const target = nested[2] || nested[1]
        selectedRelations.set(nested[1], target)
        selectedRelations.set(target, target)
        if (nested[3] === 'inner') {
          const rel = await relation(this.table, target, 'inner')
          predicates.push('EXISTS (SELECT 1 FROM public.' + ident(target) + ' r WHERE r.' +
            ident(rel.target) + ' = t.' + ident(rel.source) + ')')
        }
      }
      for (const filter of this.filters) {
        const path = filter.column.split('.')
        if (path.length === 1) {
          predicates.push(filterSql(filter, cols, values))
        } else if (path.length === 2) {
          const target = selectedRelations.get(path[0]) || path[0]
          const rel = await relation(this.table, target)
          const childCols = await columns(target)
          const predicate = filterSql({ ...filter, column: path[1] }, childCols, values, 'r')
          predicates.push('EXISTS (SELECT 1 FROM public.' + ident(target) + ' r WHERE r.' +
            ident(rel.target) + ' = t.' + ident(rel.source) + ' AND ' + predicate + ')')
        } else throw new Error('Invalid filter')
      }
      for (const expr of this.expressions) {
        predicates.push('(' + splitParts(expr).map(part => expressionSql(part, cols, values)).join(' OR ') + ')')
      }
      const where = predicates.length ? ' WHERE ' + predicates.join(' AND ') : ''
      const project = this.operation === 'select' || this.returning
        ? await projection(this.selection, this.table, 't') : null
      return await this.run(async client => {
        let rows: any[] = []
        let count: number | null = null
        if (this.operation === 'select') {
          if (!Number.isInteger(this.maximum) || this.maximum < 0 || this.maximum > 10000 ||
              !Number.isInteger(this.offset) || this.offset < 0) throw new Error('Invalid pagination')
          const order = this.orders.map(o => columnSql(o.column, cols, 't') +
            (o.ascending ? ' ASC' : ' DESC') +
            (o.nullsFirst === undefined ? '' : o.nullsFirst ? ' NULLS FIRST' : ' NULLS LAST'))
          if (this.count) {
            const total = await client.query<{ count: string }>('SELECT count(*) AS count FROM ' + table + ' t' + where, values)
            count = Number(total.rows[0].count)
          }
          if (this.head) {
            await client.query('SELECT 1 FROM ' + table + ' t' + where + ' LIMIT 1', values)
          } else {
            const args = [...values]
            const sql = 'SELECT ' + project + ' AS data FROM ' + table + ' t' + where +
              (order.length ? ' ORDER BY ' + order.join(', ') : '') +
              ' LIMIT ' + bind(args, this.maximum) + ' OFFSET ' + bind(args, this.offset)
            rows = (await client.query<{ data: unknown }>(sql, args)).rows.map(row => row.data)
          }
        } else if (this.operation === 'insert' || this.operation === 'upsert') {
          const items = Array.isArray(this.values) ? this.values : [this.values]
          for (const item of items) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid values')
            const entries = Object.entries(item).filter(([, v]) => v !== undefined)
            if (!entries.length || entries.some(([c]) => !cols.has(c))) throw new Error('Invalid columns')
            const args: unknown[] = []
            const names = entries.map(([c]) => ident(c))
            const params = entries.map(([c, v]) => bind(args, dbValue(v, cols.get(c))))
            let conflict = ''
            if (this.operation === 'upsert') {
              if (!this.conflict) throw new Error('Upsert requires a conflict target')
              const keys = this.conflict.split(',').map(c => c.trim())
              if (keys.some(c => !cols.has(c))) throw new Error('Invalid conflict target')
              const updates = entries.filter(([c]) => !keys.includes(c) && c !== 'id')
                .map(([c]) => ident(c) + ' = EXCLUDED.' + ident(c))
              conflict = ' ON CONFLICT (' + keys.map(ident).join(', ') + ') ' +
                (!this.ignoreDuplicates && updates.length ? 'DO UPDATE SET ' + updates.join(', ') : 'DO NOTHING')
            }
            const sql = 'INSERT INTO ' + table + ' AS t (' + names.join(', ') + ') VALUES (' +
              params.join(', ') + ')' + conflict + (project ? ' RETURNING ' + project + ' AS data' : '')
            const result = await client.query<{ data: unknown }>(sql, args)
            rows.push(...result.rows.map(row => row.data))
          }
        } else {
          if (!where) throw new Error('Unscoped mutation is unavailable')
          let sql: string
          if (this.operation === 'update') {
            if (!this.values || typeof this.values !== 'object' || Array.isArray(this.values)) throw new Error('Invalid values')
            const entries = Object.entries(this.values).filter(([, v]) => v !== undefined)
            if (!entries.length || entries.some(([c]) => !cols.has(c))) throw new Error('Invalid columns')
            const sets = entries.map(([c, v]) => ident(c) + ' = ' + bind(values, dbValue(v, cols.get(c))))
            sql = 'UPDATE ' + table + ' t SET ' + sets.join(', ') + where
          } else {
            sql = 'DELETE FROM ' + table + ' t' + where
          }
          if (project) sql += ' RETURNING ' + project + ' AS data'
          rows = (await client.query<{ data: unknown }>(sql, values)).rows.map(row => row.data)
        }
        if (this.operation !== 'select' && !this.returning) return { data: null, error: null, count }
        if (this.cardinality !== 'many') {
          if (rows.length > 1 || (this.cardinality === 'single' && rows.length !== 1)) {
            return { data: null, error: { message: 'Expected one row', code: 'PGRST116' }, count }
          }
          return { data: normalize(rows[0]), error: null, count }
        }
        return { data: normalize(rows), error: null, count }
      })
    } catch (error) {
      return errorResult(error)
    }
  }

  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    if (!this.signal) return this.execute().then(onfulfilled, onrejected)
    const signal = this.signal
    if (signal.aborted) return Promise.resolve(errorResult(new Error('Database request aborted'))).then(onfulfilled, onrejected)
    let abort: () => void = () => {}
    const aborted = new Promise<Result>(resolve => {
      abort = () => resolve(errorResult(new Error('Database request aborted')))
      signal.addEventListener('abort', abort, { once: true })
    })
    return Promise.race([this.execute(), aborted]).finally(() => signal.removeEventListener('abort', abort)).then(onfulfilled, onrejected)
  }
}

export function createApplicationPostgresClient(identity?: AuthorizedAccount | null): SupabaseClient {
  const run: Run = identity === null
    ? async () => { throw new Error('Unauthorized') }
    : identity ? work => withApplicationDataRole(identity, work) : work => transaction(work)
  return {
    from(table: string) { return new PostgresQuery(table, run) },
    async rpc(name: string, args: Record<string, unknown> = {}) {
      try {
        if (!FUNCTIONS.has(name) || Object.keys(args).some(key => !identifier.test(key))) {
          throw new Error('Function is unavailable')
        }
        const params = Object.entries(args)
        const values = params.map(([key, value]) => encodeApplicationRpcValue(name, key, value))
        const call = 'public.' + ident(name) + '(' +
          params.map(([key], i) => ident(key) + ' => $' + (i + 1)).join(', ') + ')'
        const signature = await query<{ returns_set: boolean }>(
          "SELECT bool_or(p.proretset) AS returns_set FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1", [name],
        )
        const result = await run(client => client.query<{ data: unknown }>(
          'SELECT to_jsonb(' + call + ') AS data', values,
        ))
        const data = signature.rows[0]?.returns_set ? result.rows.map(row => row.data) : result.rows[0]?.data
        return { data: normalize(data), error: null }
      } catch (error) {
        return { data: null, error: errorResult(error).error }
      }
    },
  } as unknown as SupabaseClient
}
