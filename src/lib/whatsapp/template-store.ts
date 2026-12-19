import 'server-only'
import { query } from '@/lib/db/pool'

const COLUMNS = {
  whatsapp_config: new Set(['id', 'account_id', 'user_id', 'waba_id', 'phone_number_id', 'access_token']),
  message_templates: new Set([
    'id', 'account_id', 'user_id', 'name', 'category', 'language', 'header_type', 'header_content',
    'header_media_url', 'header_handle', 'body_text', 'footer_text', 'buttons', 'sample_values',
    'status', 'meta_template_id', 'quality_score', 'submission_error', 'rejection_reason',
    'last_submitted_at', 'created_at', 'updated_at',
  ]),
}
const WRITABLE = new Set([
  'name', 'category', 'language', 'header_type', 'header_content', 'header_media_url', 'header_handle',
  'body_text', 'footer_text', 'buttons', 'sample_values', 'status', 'meta_template_id', 'quality_score',
  'submission_error', 'rejection_reason', 'last_submitted_at', 'updated_at',
])
type Table = keyof typeof COLUMNS
type Result = { data: any; error: { message: string; code?: string } | null }

// This store is used only after the route has authorized an account admin.
// Every statement includes the account scope, including updates and deletes.
class TemplateQuery implements PromiseLike<Result> {
  private operation: 'select' | 'insert' | 'update' | 'delete' = 'select'
  private fields = '*'
  private values: Record<string, unknown> = {}
  private filters: Array<{ column: string; value: unknown }> = []
  private orders: Array<{ column: string; ascending: boolean }> = []
  private max = 100
  private one = false
  private returning = false

  constructor(private table: Table, private accountId: string) {}
  select(fields = '*') { this.fields = fields; this.returning = this.operation !== 'select'; return this }
  insert(values: Record<string, unknown>) { this.operation = 'insert'; this.values = values; return this }
  update(values: Record<string, unknown>) { this.operation = 'update'; this.values = values; return this }
  delete() { this.operation = 'delete'; return this }
  eq(column: string, value: unknown) { this.filters.push({ column, value }); return this }
  is(column: string, value: null) { this.filters.push({ column, value }); return this }
  order(column: string, options?: { ascending?: boolean }) {
    this.orders.push({ column, ascending: options?.ascending !== false }); return this
  }
  limit(max: number) { this.max = max; return this }
  single() { this.one = true; this.max = 1; return this }
  maybeSingle() { return this.single() }

  private async execute(): Promise<Result> {
    try {
      const columns = COLUMNS[this.table]
      const column = (name: string) => {
        if (!columns.has(name)) throw new Error('Invalid column')
        return `"${name}"`
      }
      const projection = this.fields === '*' ? '*' : this.fields.split(',').map(s => column(s.trim())).join(', ')
      const params: unknown[] = [this.accountId]
      const bind = (value: unknown) => { params.push(value); return `$${params.length}` }
      const where = ['account_id = $1', ...this.filters.map(f =>
        f.value === null ? `${column(f.column)} IS NULL` : `${column(f.column)} = ${bind(f.value)}`)]
      let sql: string
      if (this.operation === 'select') {
        const order = this.orders.map(o => `${column(o.column)} ${o.ascending ? 'ASC' : 'DESC'}`).join(', ')
        sql = `SELECT ${projection} FROM public.${this.table} WHERE ${where.join(' AND ')}${order ? ` ORDER BY ${order}` : ''} LIMIT ${bind(this.max)}`
      } else {
        if (this.table !== 'message_templates') throw new Error('Forbidden')
        const fields = Object.keys(this.values).filter(k => k !== 'account_id' && k !== 'user_id')
        if (fields.some(k => !WRITABLE.has(k))) throw new Error('Invalid values')
        const value = (key: string) => ['buttons', 'sample_values'].includes(key) && this.values[key] != null
          ? JSON.stringify(this.values[key]) : this.values[key]
        if (this.operation === 'insert') {
          const userId = this.values.user_id
          if (typeof userId !== 'string') throw new Error('Invalid user')
          const names = ['account_id', 'user_id', ...fields].map(column).join(', ')
          const slots = ['$1', bind(userId), ...fields.map(k => bind(value(k)))].join(', ')
          sql = `INSERT INTO public.${this.table} (${names}) VALUES (${slots})`
        } else if (this.operation === 'update') {
          if (!fields.length || !this.filters.length) throw new Error('Invalid update')
          const set = fields.map(k => `${column(k)} = ${bind(value(k))}`).join(', ')
          sql = `UPDATE public.${this.table} SET ${set} WHERE ${where.join(' AND ')}`
        } else {
          if (!this.filters.length) throw new Error('Invalid delete')
          sql = `DELETE FROM public.${this.table} WHERE ${where.join(' AND ')}`
        }
        if (this.returning) sql += ` RETURNING ${projection}`
      }
      const result = await query(sql, params)
      return { data: this.operation === 'select' || this.returning ? this.one ? result.rows[0] ?? null : result.rows : null, error: null }
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : 'Database error',
        code: (error as { code?: string })?.code } }
    }
  }
  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected)
  }
}

export function createTemplateStore(accountId: string) {
  return { from(table: Table) {
    if (table !== 'whatsapp_config' && table !== 'message_templates') throw new Error('Invalid table')
    return new TemplateQuery(table, accountId)
  } }
}
export type TemplateStore = ReturnType<typeof createTemplateStore>
