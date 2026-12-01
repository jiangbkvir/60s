import { getRuntimeEnv } from './runtime.ts'

export interface HotItem {
  title: string
  link: string
  [key: string]: unknown
}

export interface HotSource<T extends HotItem> {
  name: string
  fetch: () => Promise<T[]>
}

export interface HotResult<T extends HotItem> {
  items: T[]
  source: string
  cached: boolean
  fetchedAt: number
}

interface CachedRow {
  payload: string
  source: string
  fetched_at: number
}

const CACHE_TABLE = 'hot_cache'

export async function fetchJson<T>(url: string, init: RequestInit = {}, timeoutMs = 3000): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
    })

    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const text = await response.text()
    if (!text.trim()) throw new Error('empty response')

    try {
      return JSON.parse(text) as T
    } catch {
      throw new Error(`non-JSON response: ${text.slice(0, 80)}`)
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveHotList<T extends HotItem>(
  key: string,
  sources: HotSource<T>[],
  ttlMs = 10 * 60 * 1000,
): Promise<HotResult<T>> {
  const errors: string[] = []

  const cachedRow = await readCache<T>(key)
  if (cachedRow && ttlMs > 0 && Date.now() - cachedRow.fetchedAt < ttlMs) return cachedRow

  for (const source of sources) {
    try {
      const items = sanitize(await source.fetch())
      if (!items.length) {
        errors.push(`${source.name}: empty`)
        continue
      }

      const fetchedAt = Date.now()
      await writeCache(key, items, source.name, fetchedAt)
      return { items, source: source.name, cached: false, fetchedAt }
    } catch (error) {
      errors.push(`${source.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (cachedRow) return cachedRow

  console.warn(`[hot] ${key} unavailable: ${errors.join(' | ')}`)
  return { items: [], source: '', cached: false, fetchedAt: 0 }
}

function sanitize<T extends HotItem>(items: T[]): T[] {
  const seen = new Set<string>()
  const result: T[] = []

  for (const item of items) {
    if (!item || typeof item.title !== 'string' || typeof item.link !== 'string') continue

    const title = item.title.trim()
    if (!title || !item.link) continue

    const dedupeKey = item.link.trim()
    if (seen.has(dedupeKey)) continue

    seen.add(dedupeKey)
    result.push({ ...item, title })

    if (result.length >= 50) break
  }

  return result
}

async function writeCache<T extends HotItem>(key: string, items: T[], source: string, fetchedAt: number) {
  const db = getRuntimeEnv()?.sixty_hot_cache
  if (!db) return

  try {
    await db
      .prepare(
        `INSERT INTO ${CACHE_TABLE} (cache_key, payload, source, fetched_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload = excluded.payload,
           source = excluded.source,
           fetched_at = excluded.fetched_at`,
      )
      .bind(key, JSON.stringify(items), source, fetchedAt)
      .run()
  } catch (error) {
    console.warn(`[hot] failed to write ${key}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function readCache<T extends HotItem>(key: string): Promise<HotResult<T> | null> {
  const db = getRuntimeEnv()?.sixty_hot_cache
  if (!db) return null

  try {
    const row = await db
      .prepare(`SELECT payload, source, fetched_at FROM ${CACHE_TABLE} WHERE cache_key = ?`)
      .bind(key)
      .first<CachedRow>()

    if (!row) return null

    const items = sanitize(JSON.parse(row.payload) as T[])
    if (!items.length) return null

    return {
      items,
      source: row.source,
      cached: true,
      fetchedAt: row.fetched_at,
    }
  } catch (error) {
    console.warn(`[hot] failed to read ${key}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
