/**
 * Room server. Routes:
 *
 * - `GET /api/host` (WebSocket): opens a new room and keeps the host connected to it.
 * - `GET /api/rooms?game=&continent=&free=1`: public rooms.
 * - `GET /api/rooms/:code`: `{ open }`, so the join page can check a code before asking a name.
 * - `GET /api/rooms/:code/guest?name=` (WebSocket): joins a room as a guest.
 * - `GET /api/rooms/:code/console` (WebSocket): the host console, after an `auth` message.
 * - `GET /api/rooms/:code/thumbnail`: the latest picture of a public room.
 * - `POST /api/rooms/:code/report`: reports, see `reports.ts`.
 * - `/api/auth/*`, `/api/me*`: accounts, see `auth/routes.ts` and `auth/password.ts`.
 * - `/api/friends*`: friends and presence, see `friends.ts`.
 * - `/api/me/profile`, `/api/me/avatar`, `/api/users/:id*`: profiles, see `profiles.ts`.
 * - `/api/admin/*`: report handling, for admins only.
 * - `/api/discord/*`: slash commands and announcing a game, see `discord.ts`.
 * - `GET /api/games/lookup?q=`: a known game's title and cover, see `games.ts`.
 * - `POST /api/errors`: an error report from the site or the app, see `errors.ts`.
 * - `GET /api/config`: what this server offers, `{ publicRooms, relay, email, discord }`;
 *   `discord` is the Discord application's id (presence, adding the commands), or null.
 * - `GET /api/downloads`: where to get the desktop app, `{ mac, windows, linux, linuxDeb }`,
 *   null without one.
 * - `/api/updates/*`: the desktop app's update manifest and files, see `updates.ts`.
 *
 * A daily cron trigger runs `cleanUp`. Every API response carries headers that forbid
 * running or framing it as a page (`API_HEADERS`).
 *
 * Every other path serves the web client (see `assets` in `wrangler.jsonc`); pages get a link
 * preview, filled in for a game's link (`pages.ts`).
 */

import { isRoomCode, normalizeRoomCode } from '@couchwarp/protocol'
import { handlePasswords } from './auth/password'
import { handleAccounts } from './auth/routes'
import { currentUser } from './auth/sessions'
import { cleanUp } from './cleanup'
import { list } from './directory'
import { handleDiscord, type RoomInfo } from './discord'
import { handleErrors } from './errors'
import { handleFriends } from './friends'
import { handleGames } from './games'
import { json, siteOrigin } from './http'
import { relayConfigured } from './ice'
import { mailConfigured } from './mail'
import { servePage } from './pages'
import { handleProfiles } from './profiles'
import { allow, exceeded, networkBucket, record } from './rate'
import { handleAdmin, report } from './reports'
import { ARRIVAL_HEADER, type Arrival, MISSED_HEADER } from './room'
import { randomRoomCode } from './room-code'
import { handleUpdates, releaseDownloads } from './updates'

export { Room } from './room'

/** Code draws before giving up. A collision is a one in hundreds of millions event. */
const MAX_CODE_DRAWS = 5
const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
/** Rooms one network may open per hour: a host opens a few in an evening. */
const ROOMS_PER_HOUR = 30
/**
 * Codes that lead nowhere, per network and per 10 minutes, before lookups are refused for
 * a while. A typo or two is normal; hundreds are someone looking for private games.
 */
const MISSES_ALLOWED = 30
const MISS_WINDOW_MS = 10 * MINUTE_MS

/** For JSON and files from the API: never run as a page, never framed, never sniffed. */
const API_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

export default {
  async fetch(request, env): Promise<Response> {
    if (!new URL(request.url).pathname.startsWith('/api/')) {
      return servePage(request, env, siteOrigin(request, env), (code) =>
        guarded(request, env, () =>
          env.ROOMS.getByName(code).fetch(roomRequest(request, `${code}/info`)),
        ),
      )
    }
    const response = await route(request, env)
    // WebSocket upgrades keep their response as is.
    if (response.status === 101) return response
    return withHeaders(response, API_HEADERS)
  },

  async scheduled(_controller, env): Promise<void> {
    await cleanUp(env.DB, Date.now())
  },
} satisfies ExportedHandler<Env>

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const handled =
    (await handlePasswords(request, env)) ??
    (await handleProfiles(request, env)) ??
    (await handleAccounts(request, env)) ??
    (await handleFriends(request, env)) ??
    (await handleGames(request, env)) ??
    (await handleUpdates(request, env, siteOrigin(request, env))) ??
    (await handleErrors(request, env)) ??
    (await handleDiscord(request, env, (code) => roomInfo(env, code))) ??
    (await handleAdmin(request, env))
  if (handled) return handled
  if (url.pathname === '/api/host') return openRoom(request, env)
  if (url.pathname === '/api/rooms') return listRooms(request, env)
  if (url.pathname === '/api/config') {
    return json({
      publicRooms: env.PUBLIC_ROOMS === 'on',
      relay: relayConfigured(env),
      email: mailConfigured(env),
      discord: env.DISCORD_CLIENT_ID || null,
    })
  }
  if (url.pathname === '/api/downloads') {
    const release = await releaseDownloads(env, siteOrigin(request, env), Date.now())
    return json({
      ...release,
      mac: env.DOWNLOAD_MAC_URL ?? release.mac,
      windows: env.DOWNLOAD_WINDOWS_URL ?? release.windows,
    })
  }

  const match = url.pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(guest|console|thumbnail|report))?$/)
  if (!match?.[1]) return new Response('Not found', { status: 404 })
  const code = normalizeRoomCode(decodeURIComponent(match[1]))
  if (!isRoomCode(code)) return json({ open: false })

  const path = match[2] ?? 'info'
  if (path === 'report') return report(request, env, code, await reporterHash(request))
  const room = env.ROOMS.getByName(code)
  if (path === 'thumbnail') return room.fetch(roomRequest(request, `${code}/thumbnail`))
  if (path === 'console') {
    if (!isWebSocketUpgrade(request)) return expectWebSocket()
    return room.fetch(roomRequest(request, `${code}/console`))
  }
  if (path === 'guest' && !isWebSocketUpgrade(request)) return expectWebSocket()
  return guarded(request, env, () =>
    path === 'info'
      ? room.fetch(roomRequest(request, `${code}/info`))
      : arrivalOf(request, env, code).then((arrival) =>
          room.fetch(roomRequest(request, `${code}/guest${url.search}`, arrival)),
        ),
  )
}

/**
 * Looks a code up, unless this network missed too many lately: guessing codes to find
 * private games then stops working, while a few typos never get anyone locked out.
 */
async function guarded(
  request: Request,
  env: Env,
  lookUp: () => Promise<Response>,
): Promise<Response> {
  const bucket = await networkBucket(request, 'room-miss')
  if (await exceeded(env.DB, bucket, MISSES_ALLOWED, MISS_WINDOW_MS)) {
    return json({ error: 'too-many-attempts' }, 429, { 'Retry-After': '600' })
  }
  const response = await lookUp()
  if (response.headers.has(MISSED_HEADER)) await record(env.DB, bucket)
  return response
}

/** The same response with more headers; responses from `fetch` are immutable. */
function withHeaders(response: Response, headers: Record<string, string>): Response {
  const copy = new Response(response.body, response)
  for (const [name, value] of Object.entries(headers)) {
    if (!copy.headers.has(name)) copy.headers.set(name, value)
  }
  return copy
}

async function roomInfo(env: Env, code: string): Promise<RoomInfo> {
  const response = await env.ROOMS.getByName(code).fetch(`https://room/${code}/info`)
  return response.json<RoomInfo>()
}

/** Salted apart from room bans: only counts how often one place reports. */
function reporterHash(request: Request): Promise<string> {
  return sha256(`report:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`)
}

async function openRoom(request: Request, env: Env): Promise<Response> {
  if (!isWebSocketUpgrade(request)) return expectWebSocket()
  if (!(await allow(env.DB, await networkBucket(request, 'host'), ROOMS_PER_HOUR, HOUR_MS))) {
    return json({ error: 'too-many-rooms' }, 429, { 'Retry-After': '3600' })
  }
  for (let draw = 0; draw < MAX_CODE_DRAWS; draw++) {
    const code = randomRoomCode()
    const arrival = await arrivalOf(request, env, code)
    const response = await env.ROOMS.getByName(code).fetch(
      roomRequest(request, `${code}/host`, arrival),
    )
    if (response.status !== 409) return response
  }
  return new Response('No free room code, try again', { status: 503 })
}

async function listRooms(request: Request, env: Env): Promise<Response> {
  const params = new URL(request.url).searchParams
  const cards = await list(
    env.DB,
    {
      game: params.get('game'),
      continent: params.get('continent'),
      freeSeats: params.get('free') === '1',
    },
    geo(request),
    Date.now(),
  )
  return json({ rooms: cards }, 200, { 'Cache-Control': 'no-store' })
}

/** Who arrives: their account if signed in, and where from. */
async function arrivalOf(request: Request, env: Env, code: string): Promise<Arrival> {
  const user = await currentUser(request, env.DB)
  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  return {
    account: user
      ? { userId: user.id, displayName: user.displayName, avatarUrl: user.avatarUrl }
      : null,
    // Salted with the room code: a ban works within the room, and the stored value
    // cannot be matched against another room's.
    addressHash: await sha256(`${code}:${address}`),
    ...geo(request),
  }
}

function geo(request: Request): { country: string | null; continent: string | null } {
  const cf = request.cf as { country?: string; continent?: string } | undefined
  return { country: cf?.country ?? null, continent: cf?.continent ?? null }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function roomRequest(request: Request, path: string, arrival?: Arrival): Request {
  const forwarded = new Request(`https://room/${path}`, request)
  // Encoded: names may hold any character, and header values are ASCII.
  if (arrival) forwarded.headers.set(ARRIVAL_HEADER, encodeURIComponent(JSON.stringify(arrival)))
  return forwarded
}

function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
}

function expectWebSocket(): Response {
  return new Response('Expected a WebSocket upgrade', { status: 426 })
}
