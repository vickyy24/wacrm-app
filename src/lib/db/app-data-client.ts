import { fetchWithAppSession } from "@/lib/auth/application-fetch";
import type { AppDataSelect } from './app-data-select'

export async function appDataSelect<T>(input: AppDataSelect): Promise<{
  data: T[] | T | null
  count: number | null
  error: { message: string } | null
}> {
  try {
    const response = await fetchWithAppSession('/api/app-data/select', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      return { data: null, count: null, error: { message: body.error ?? 'Query failed' } }
    }
    return { data: body.data ?? null, count: body.count ?? null, error: null }
  } catch {
    return { data: null, count: null, error: { message: 'Network error' } }
  }
}
