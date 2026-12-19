import type { PoolClient } from 'pg'
import { withApplicationDataRole } from './app-data-context'
import type { AuthorizedAccount } from '@/lib/auth/application-session'

const ALLOWED_TABLES = new Set([
  'contacts', 'tags', 'contact_tags', 'custom_fields', 'contact_custom_values',
  'contact_notes', 'deals', 'pipeline_stages',
])

const IDENTIFIER = /^[a-z][a-z0-9_]*$/
const MAX_LIMIT = 1000

export type SelectFilter = {
  column: string
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like' | 'ilike' | 'in' | 'is'
  value: string | number | boolean | null | string[]
}

export type AppDataSelect = {
  table: string
  columns?: string[]
  filters?: SelectFilter[]
  any?: SelectFilter[]
  tagIds?: string[]
  order?: { column: string; ascending?: boolean }
  limit?: number
  offset?: number
  count?: boolean
  single?: boolean
}

export type TableMetadata = { columns: Set<string>; rowSecurity: boolean }

function quoteColumn(column: string, metadata: TableMetadata): string {
  if (!IDENTIFIER.test(column) || !metadata.columns.has(column)) {
    throw new Error(`Invalid column: ${column}`)
  }
  return `"${column}"`
}

export function compileAppDataSelect(input: AppDataSelect, metadata: TableMetadata) {
  if (!ALLOWED_TABLES.has(input.table) || !metadata.rowSecurity) throw new Error('Table is unavailable')
  if (input.columns !== undefined && (!Array.isArray(input.columns) || input.columns.some(column => typeof column !== 'string'))) {
    throw new Error('Invalid columns')
  }
  const columns = input.columns?.length ? input.columns : ['*']
  if (columns.length > 100) throw new Error('Too many columns')
  const selected = columns.map(column => column === '*' ? 't.*' : `t.${quoteColumn(column, metadata)}`).join(', ')
  const values: unknown[] = []
  const predicates: string[] = []
  if (input.filters !== undefined && !Array.isArray(input.filters)) throw new Error('Invalid filters')
  if (input.any !== undefined && !Array.isArray(input.any)) throw new Error('Invalid filters')
  if ((input.filters?.length ?? 0) + (input.any?.length ?? 0) > 30) throw new Error('Too many filters')
  const compileFilter = (filter: SelectFilter): string => {
    if (!filter || typeof filter !== 'object') throw new Error('Invalid filter')
    const column = `t.${quoteColumn(filter.column, metadata)}`
    if (filter.operator === 'is') {
      if (filter.value !== null) throw new Error('Only IS NULL is supported')
      return `${column} IS NULL`
    } else if (filter.operator === 'in') {
      if (!Array.isArray(filter.value) || filter.value.length > 1000 || filter.value.some(v => typeof v !== 'string')) {
        throw new Error('Invalid IN filter')
      }
      values.push(filter.value)
      return `${column} = ANY($${values.length})`
    } else {
      if (Array.isArray(filter.value) || filter.value === null || typeof filter.value === 'object') {
        throw new Error('Invalid filter value')
      }
      const operators: Record<Exclude<SelectFilter['operator'], 'in' | 'is'>, string> = {
        eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE', ilike: 'ILIKE',
      }
      if (!Object.prototype.hasOwnProperty.call(operators, filter.operator)) throw new Error('Invalid operator')
      if (!['string', 'number', 'boolean'].includes(typeof filter.value)) throw new Error('Invalid filter value')
      values.push(filter.value)
      return `${column} ${operators[filter.operator]} $${values.length}`
    }
  }
  for (const filter of input.filters ?? []) predicates.push(compileFilter(filter))
  if (input.any?.length) {
    predicates.push(`(${input.any.map(compileFilter).join(' OR ')})`)
  }
  if (input.tagIds !== undefined) {
    if (input.table !== 'contacts' || !Array.isArray(input.tagIds) || input.tagIds.length > 20 ||
        input.tagIds.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id))) {
      throw new Error('Invalid tag filter')
    }
    if (input.tagIds.length) {
      values.push(input.tagIds)
      predicates.push(`EXISTS (SELECT 1 FROM public.contact_tags ct WHERE ct.contact_id = t.id AND ct.tag_id = ANY($${values.length}::uuid[]))`)
    }
  }
  const where = predicates.length ? ` WHERE ${predicates.join(' AND ')}` : ''
  const limit = input.limit ?? 100
  const offset = input.offset ?? 0
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT ||
      !Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
    throw new Error('Invalid pagination')
  }
  const ordering = input.order
    ? ` ORDER BY t.${quoteColumn(input.order.column, metadata)} ${input.order.ascending === false ? 'DESC' : 'ASC'}`
    : ''
  const table = `public."${input.table}"`
  const countSql = input.count ? `SELECT count(*)::int AS count FROM ${table} AS t${where}` : null
  const pageValues = [...values, limit, offset]
  const pageSql = `SELECT ${selected} FROM ${table} AS t${where}${ordering} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`
  return { pageSql, pageValues, countSql, countValues: values }
}

async function tableMetadata(client: PoolClient, table: string): Promise<TableMetadata> {
  if (!ALLOWED_TABLES.has(table)) throw new Error('Table is unavailable')
  const result = await client.query<{ row_security: boolean; columns: string[] }>(
    `SELECT c.relrowsecurity AS row_security,
            array_agg(a.attname::text ORDER BY a.attnum) AS columns
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relname = $1
        AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      GROUP BY c.oid`,
    [table],
  )
  const row = result.rows[0]
  if (!row) throw new Error('Table is unavailable')
  return { rowSecurity: row.row_security, columns: new Set(row.columns) }
}

export async function selectApplicationData(identity: AuthorizedAccount, input: AppDataSelect) {
  return withApplicationDataRole(identity, async client => {
    const metadata = await tableMetadata(client, input.table)
    const compiled = compileAppDataSelect(input, metadata)
    const rows = await client.query(compiled.pageSql, compiled.pageValues)
    const count = compiled.countSql
      ? Number((await client.query<{ count: number }>(compiled.countSql, compiled.countValues)).rows[0].count)
      : null
    return { data: input.single ? (rows.rows[0] ?? null) : rows.rows, count }
  })
}
