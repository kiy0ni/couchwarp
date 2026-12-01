/**
 * Known games: from the name of a window or what the host typed, the game's real title
 * and its cover, found in the Steam store and kept for a while. Anything else gets the
 * generic cover on the page.
 *
 * - `GET /api/games/lookup?q=`: `{ game: GameInfo | null }`
 */

import { json, problem } from './http'
import { allow, networkBucket } from './rate'

const FOUND_FOR_MS = 30 * 24 * 60 * 60 * 1000
const MISSED_FOR_MS = 7 * 24 * 60 * 60 * 1000
const MAX_QUERY = 120
/** Store searches one network may cause per 10 minutes; answers already known are free. */
const STORE_SEARCHES = 60
const STORE_WINDOW_MS = 10 * 60 * 1000
const IMAGES = 'https://cdn.cloudflare.steamstatic.com/steam/apps'

export interface GameInfo {
  appId: number
  name: string
  /** Wide picture, 460 by 215, at the address the store gives. */
  header: string
  /**
   * Tall cover, 600 by 900, at the classic address: games from before 2024 have one there,
   * newer ones not always, so pages fall back to the header.
   */
  cover: string
}

/** The store's own address of a picture: only its image servers are trusted. */
const STORE_IMAGE = /^https:\/\/[a-z.]+\.steamstatic\.com\/[\w/.-]+\.jpg(\?t=\d+)?$/

export async function handleGames(request: Request, env: Env): Promise<Response | null> {
  const { pathname, searchParams } = new URL(request.url)
  if (pathname !== '/api/games/lookup') return null
  if (request.method !== 'GET') return problem(405, 'method-not-allowed')
  const query = searchParams.get('q') ?? ''
  if (!query.trim() || query.length > MAX_QUERY) return problem(400, 'invalid-query')
  const now = Date.now()
  const known = await isCached(env.DB, query, now)
  if (
    !known &&
    !(await allow(env.DB, await networkBucket(request, 'games'), STORE_SEARCHES, STORE_WINDOW_MS))
  ) {
    return problem(429, 'too-many-searches')
  }
  return json({ game: await lookUpGame(env.DB, query, now) }, 200, {
    'Cache-Control': 'public, max-age=86400',
  })
}

/** Lower case, no trademark signs, accents or punctuation, single spaces. */
export function normalizeGameName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\.exe$/, '')
    .replace(/[™®©]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** How well a store title answers a query: exact, then a window title that starts with it. */
export function matchScore(query: string, title: string): number {
  const q = normalizeGameName(query)
  const name = normalizeGameName(title)
  if (!q || !name) return 0
  if (q === name) return 3
  // "Gang Beasts - 1.24" or "Overcooked! 2 (DX11)": the window adds to the game's name.
  if (name.length >= 5 && q.startsWith(`${name} `)) return 2
  return 0
}

/** What the cache already knows, without asking the store: for lists, which must stay fast. */
export async function cachedGame(db: D1Database, query: string): Promise<GameInfo | null> {
  const row = await db
    .prepare('SELECT app_id, name, header FROM game_lookups WHERE query = ?')
    .bind(normalizeGameName(query))
    .first<{ app_id: number | null; name: string | null; header: string | null }>()
  return row?.app_id ? info(row.app_id, row.name ?? query, row.header) : null
}

export async function lookUpGame(db: D1Database, query: string, now: number) {
  const key = normalizeGameName(query)
  if (!key) return null
  const cached = await freshLookup(db, key, now)
  if (cached) return cached.app_id ? info(cached.app_id, cached.name ?? query, cached.header) : null

  const found = await searchStore(query)
  const header = found ? await storeHeader(found.id) : null
  await db
    .prepare(
      `INSERT INTO game_lookups (query, app_id, name, header, fetched_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (query) DO UPDATE SET app_id = excluded.app_id, name = excluded.name,
         header = excluded.header, fetched_at = excluded.fetched_at`,
    )
    .bind(key, found?.id ?? null, found?.name ?? null, header, now)
    .run()
  return found ? info(found.id, found.name, header) : null
}

/** Whether `lookUpGame` would answer without asking the store. */
async function isCached(db: D1Database, query: string, now: number): Promise<boolean> {
  const key = normalizeGameName(query)
  return !key || (await freshLookup(db, key, now)) !== null
}

async function freshLookup(db: D1Database, key: string, now: number) {
  const cached = await db
    .prepare('SELECT app_id, name, header, fetched_at FROM game_lookups WHERE query = ?')
    .bind(key)
    .first<{
      app_id: number | null
      name: string | null
      header: string | null
      fetched_at: number
    }>()
  if (!cached) return null
  const keptFor = cached.app_id === null ? MISSED_FOR_MS : FOUND_FOR_MS
  return now - cached.fetched_at < keptFor ? cached : null
}

/** `header`: the store's address when it gave one; the classic one otherwise. */
function info(appId: number, name: string, header: string | null): GameInfo {
  return {
    appId,
    name,
    header: header ?? `${IMAGES}/${appId}/header.jpg`,
    cover: `${IMAGES}/${appId}/library_600x900.jpg`,
  }
}

interface StoreItem {
  id?: unknown
  name?: unknown
  type?: unknown
}

/**
 * The address of a game's wide picture, as the store gives it. Null when the store does
 * not answer: the classic address then stands in, right for most games.
 */
async function storeHeader(appId: number): Promise<string | null> {
  const url = new URL('https://store.steampowered.com/api/appdetails')
  url.searchParams.set('appids', String(appId))
  url.searchParams.set('filters', 'basic')
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' } })
    if (!response.ok) return null
    const body = (await response.json()) as Record<string, { data?: { header_image?: unknown } }>
    const header = body[String(appId)]?.data?.header_image
    return typeof header === 'string' && STORE_IMAGE.test(header) ? header : null
  } catch (error) {
    console.warn('Steam store details failed', error)
    return null
  }
}

/** The best matching game in the Steam store, or null. A store that fails is a miss. */
async function searchStore(query: string): Promise<{ id: number; name: string } | null> {
  const url = new URL('https://store.steampowered.com/api/storesearch/')
  url.searchParams.set('term', query.replace(/\.exe$/i, ''))
  url.searchParams.set('l', 'english')
  url.searchParams.set('cc', 'US')
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' } })
    if (!response.ok) return null
    const body = (await response.json()) as { items?: StoreItem[] }
    let best: { id: number; name: string; score: number } | null = null
    for (const item of body.items ?? []) {
      if (typeof item.id !== 'number' || typeof item.name !== 'string') continue
      if (item.type !== undefined && item.type !== 'app') continue
      const score = matchScore(query, item.name)
      if (score > (best?.score ?? 0)) best = { id: item.id, name: item.name, score }
    }
    return best ? { id: best.id, name: best.name } : null
  } catch (error) {
    console.warn('Steam store search failed', error)
    return null
  }
}
