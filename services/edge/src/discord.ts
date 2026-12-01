/**
 * Couchwarp in Discord, besides signing in with it:
 *
 * - `POST /api/discord/interactions`: the `/couchwarp` slash commands, answered over HTTP
 *   (no bot online). `/couchwarp parties` lists public games, `/couchwarp partie code:`
 *   shows one with a button to join. Requests are signed by Discord with the
 *   application's key (`DISCORD_PUBLIC_KEY`); anything else is refused.
 * - `POST /api/discord/announce`: `{ webhook, code }`, a signed-in host posts their game in
 *   one of their server's channels through a webhook they made there.
 *
 * Commands are declared once with `tools/discord/register.mjs`.
 */

import { isRoomCode, normalizeRoomCode } from '@couchwarp/protocol'
import { currentUser } from './auth/sessions'
import { list } from './directory'
import { fromOurPages, json, problem, readCapped, siteOrigin } from './http'
import { allow, exceeded, record } from './rate'

/** What a room tells about itself (`Room.info`). */
export interface RoomInfo {
  open: boolean
  room?: {
    title: string
    game: string
    header: string | null
    hostName: string
    players: number
    maxPlayers: number
    spectators: number
  }
}

type Language = 'fr' | 'en'

const PING = 1
const APPLICATION_COMMAND = 2
const PONG = 1
const CHANNEL_MESSAGE = 4
/** Only the person who asked sees the answer. */
const EPHEMERAL = 1 << 6
const LINK_BUTTON = 5
const ACTION_ROW = 1
/** The cream of the interface, for the stripe beside embeds. */
const EMBED_COLOUR = 0xf4eee4
const LISTED = 5
const MAX_BODY = 16 * 1024
/** Codes one Discord user may try per 10 minutes, as on the site. */
const MISSES_ALLOWED = 30
const MISS_WINDOW_MS = 10 * 60 * 1000
const ANNOUNCES_PER_HOUR = 10
const HOUR_MS = 60 * 60 * 1000
const WEBHOOK =
  /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/

const TEXT = {
  fr: {
    join: 'Rejoindre',
    seats: (players: number, max: number) => `${players}/${max} joueurs`,
    hostedBy: (host: string) => `Hébergée par ${host}`,
    noGame: 'Aucune partie ouverte avec ce code. Vérifie-le avec l’hôte.',
    badCode: 'Un code de partie a six caractères, par exemple K7M2QX.',
    tooMany: 'Trop de codes essayés. Réessaie dans 10 minutes.',
    noneListed: 'Aucune partie publique pour l’instant.',
    listed: 'Parties publiques',
    footer: 'Couchwarp · joue depuis ton navigateur, sans rien installer',
    unknown: 'Cette commande n’existe pas.',
  },
  en: {
    join: 'Join',
    seats: (players: number, max: number) => `${players}/${max} players`,
    hostedBy: (host: string) => `Hosted by ${host}`,
    noGame: 'No open game with this code. Check it with the host.',
    badCode: 'A game code has six characters, for example K7M2QX.',
    tooMany: 'Too many codes tried. Try again in 10 minutes.',
    noneListed: 'No public games right now.',
    listed: 'Public games',
    footer: 'Couchwarp · play from your browser, nothing to install',
    unknown: 'This command does not exist.',
  },
} as const

export async function handleDiscord(
  request: Request,
  env: Env,
  roomInfo: (code: string) => Promise<RoomInfo>,
): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (pathname === '/api/discord/interactions') return interactions(request, env, roomInfo)
  if (pathname === '/api/discord/announce') return announce(request, env, roomInfo)
  return null
}

interface Interaction {
  type: number
  locale?: string
  member?: { user?: { id?: string } }
  user?: { id?: string }
  data?: {
    name?: string
    options?: { name: string; options?: { name: string; value: unknown }[] }[]
  }
}

async function interactions(
  request: Request,
  env: Env,
  roomInfo: (code: string) => Promise<RoomInfo>,
): Promise<Response> {
  if (request.method !== 'POST') return problem(405, 'method-not-allowed')
  if (!env.DISCORD_PUBLIC_KEY) return problem(404, 'not-configured')
  const body = await readCapped(request, MAX_BODY)
  if (!body || !(await signedByDiscord(request, body, env.DISCORD_PUBLIC_KEY))) {
    return new Response('Invalid request signature', { status: 401 })
  }
  const interaction = JSON.parse(new TextDecoder().decode(body)) as Interaction
  if (interaction.type === PING) return json({ type: PONG })
  if (interaction.type !== APPLICATION_COMMAND) return problem(400, 'unsupported')
  const language: Language = interaction.locale?.startsWith('fr') ? 'fr' : 'en'
  const origin = siteOrigin(request, env)
  const sub = interaction.data?.options?.[0]
  if (sub?.name === 'parties') return reply(await listing(env, origin, language))
  if (sub?.name === 'partie') {
    const userId = interaction.member?.user?.id ?? interaction.user?.id ?? 'unknown'
    const code = String(sub.options?.find((option) => option.name === 'code')?.value ?? '')
    return reply(await oneRoom(env, code, userId, origin, language, roomInfo))
  }
  return reply({ content: TEXT[language].unknown, flags: EPHEMERAL })
}

function reply(data: Record<string, unknown>): Response {
  return json({ type: CHANNEL_MESSAGE, data: { allowed_mentions: { parse: [] }, ...data } })
}

/**
 * Discord signs each request with Ed25519 over the timestamp and the body; the public key
 * is the application's.
 */
export async function signedByDiscord(
  request: Request,
  body: Uint8Array,
  publicKey: string,
): Promise<boolean> {
  const signature = request.headers.get('X-Signature-Ed25519')
  const timestamp = request.headers.get('X-Signature-Timestamp')
  if (!signature || !timestamp || !/^[0-9a-f]{128}$/i.test(signature)) return false
  const key = await crypto.subtle.importKey('raw', fromHex(publicKey), { name: 'Ed25519' }, false, [
    'verify',
  ])
  const message = new Uint8Array([...new TextEncoder().encode(timestamp), ...body])
  return crypto.subtle.verify({ name: 'Ed25519' }, key, fromHex(signature), message)
}

function fromHex(hex: string): Uint8Array {
  return new Uint8Array((hex.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)))
}

async function listing(env: Env, origin: string, language: Language) {
  const t = TEXT[language]
  if (env.PUBLIC_ROOMS !== 'on') return { content: t.noneListed, flags: EPHEMERAL }
  const rooms = (
    await list(
      env.DB,
      { game: null, continent: null, freeSeats: false },
      { country: null, continent: null },
      Date.now(),
    )
  ).slice(0, LISTED)
  if (rooms.length === 0) return { content: t.noneListed, flags: EPHEMERAL }
  return {
    embeds: [
      {
        title: t.listed,
        color: EMBED_COLOUR,
        description: rooms
          .map(
            (room) =>
              `**[${markdownSafe(room.title)}](${origin}/${room.code})** · ${markdownSafe(room.game || '…')} · ${t.seats(room.players, room.maxPlayers)}`,
          )
          .join('\n'),
        footer: { text: t.footer },
      },
    ],
  }
}

async function oneRoom(
  env: Env,
  raw: string,
  userId: string,
  origin: string,
  language: Language,
  roomInfo: (code: string) => Promise<RoomInfo>,
) {
  const t = TEXT[language]
  const code = normalizeRoomCode(raw)
  if (!isRoomCode(code)) return { content: t.badCode, flags: EPHEMERAL }
  const bucket = `discord-miss:${userId}`
  if (await exceeded(env.DB, bucket, MISSES_ALLOWED, MISS_WINDOW_MS)) {
    return { content: t.tooMany, flags: EPHEMERAL }
  }
  const info = await roomInfo(code)
  if (!info.open || !info.room) {
    await record(env.DB, bucket)
    return { content: t.noGame, flags: EPHEMERAL }
  }
  return roomMessage(info.room, code, origin, language)
}

/** A game as a Discord message: an embed with its cover, and a button to join. */
export function roomMessage(
  room: NonNullable<RoomInfo['room']>,
  code: string,
  origin: string,
  language: Language,
) {
  const t = TEXT[language]
  const link = `${origin}/${code}`
  return {
    embeds: [
      {
        title: room.title,
        url: link,
        color: EMBED_COLOUR,
        description: [room.game, t.seats(room.players, room.maxPlayers), `\`${code}\``]
          .filter(Boolean)
          .join(' · '),
        author: room.hostName ? { name: t.hostedBy(room.hostName) } : undefined,
        image: room.header ? { url: room.header } : undefined,
        footer: { text: t.footer },
      },
    ],
    components: [
      { type: ACTION_ROW, components: [{ type: LINK_BUTTON, label: t.join, url: link }] },
    ],
  }
}

/** Markdown characters in what hosts typed would format the list; they are escaped. */
function markdownSafe(text: string): string {
  return text.replace(/([\\*_~`|[\]()>#-])/g, '\\$1')
}

async function announce(
  request: Request,
  env: Env,
  roomInfo: (code: string) => Promise<RoomInfo>,
): Promise<Response> {
  if (request.method !== 'POST') return problem(405, 'method-not-allowed')
  if (!fromOurPages(request, env)) return problem(403, 'cross-site')
  const user = await currentUser(request, env.DB)
  if (!user) return problem(401, 'signed-out')
  const body = (await request.json().catch(() => null)) as {
    webhook?: unknown
    code?: unknown
    language?: unknown
  } | null
  const webhook = typeof body?.webhook === 'string' ? body.webhook.trim() : ''
  if (!WEBHOOK.test(webhook)) return problem(400, 'invalid-webhook')
  const code = normalizeRoomCode(typeof body?.code === 'string' ? body.code : '')
  if (!isRoomCode(code)) return problem(400, 'invalid-code')
  if (!(await allow(env.DB, `announce:${user.id}`, ANNOUNCES_PER_HOUR, HOUR_MS))) {
    return problem(429, 'too-many-announces')
  }
  const info = await roomInfo(code)
  if (!info.open || !info.room) return problem(404, 'room-not-found')
  const language: Language = body?.language === 'fr' ? 'fr' : 'en'
  const message = roomMessage(info.room, code, siteOrigin(request, env), language)
  // Webhooks a server made by hand may carry link buttons only with this flag.
  const sent = await fetch(`${webhook}?with_components=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } }),
  })
  if (sent.status === 404 || sent.status === 401) return problem(400, 'webhook-gone')
  if (!sent.ok) return problem(502, 'discord-refused')
  return new Response(null, { status: 204 })
}
