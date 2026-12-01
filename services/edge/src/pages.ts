/**
 * The site's pages, with a link preview for a game's link: pasted in Discord, WhatsApp or a
 * text message, `/<code>` shows the game, its host and its cover instead of a bare address.
 * The preview says no more than the code alone already opens (`GET /api/rooms/:code`).
 */

import { isRoomCode, normalizeRoomCode } from '@couchwarp/protocol'

/** What the room tells about itself, as `Room.info` gives it. */
interface RoomInfo {
  open: boolean
  room?: {
    title: string
    game: string
    header: string | null
    hostName: string
    players: number
    maxPlayers: number
  }
}

export interface Preview {
  title: string
  description: string
  image: string
  url: string
}

/** The page at `request`, previews filled in. `lookUp` reads a room, counting misses. */
export async function servePage(
  request: Request,
  env: Env,
  origin: string,
  lookUp: (code: string) => Promise<Response>,
): Promise<Response> {
  const page = await env.ASSETS.fetch(request)
  if (!(page.headers.get('Content-Type') ?? '').includes('text/html')) return page
  const url = new URL(request.url)
  const preview = await previewOf(url.pathname, origin, lookUp)
  return fill(page, preview)
}

async function previewOf(
  pathname: string,
  origin: string,
  lookUp: (code: string) => Promise<Response>,
): Promise<Preview> {
  const site = siteWide(origin, pathname)
  const code = normalizeRoomCode(decodeURIComponent(pathname.slice(1)))
  if (!isRoomCode(code)) return site
  const answer = await lookUp(code)
  if (!answer.ok) return site
  const info = (await answer.json()) as RoomInfo
  return info.open && info.room ? roomPreview(info.room, origin, code) : site
}

export function siteWide(origin: string, pathname: string): Preview {
  return {
    title: 'Couchwarp',
    description: 'Play a friend’s game from your browser, with nothing to install.',
    image: `${origin}/covers/generic.jpg`,
    url: `${origin}${pathname}`,
  }
}

export function roomPreview(
  room: NonNullable<RoomInfo['room']>,
  origin: string,
  code: string,
): Preview {
  const seats = `${room.players}/${room.maxPlayers} players`
  return {
    title: room.hostName ? `${room.title}, hosted by ${room.hostName}` : room.title,
    description: [room.game, seats, `Code ${code}`, 'Join from your browser, nothing to install.']
      .filter(Boolean)
      .join(' · '),
    image: room.header ?? `${origin}/covers/generic.jpg`,
    url: `${origin}/${code}`,
  }
}

/** Sets the preview tags; `setAttribute` escapes what hosts typed. */
function fill(page: Response, preview: Preview): Response {
  const content = (value: string) => ({
    element(element: Element) {
      element.setAttribute('content', value)
    },
  })
  return new HTMLRewriter()
    .on('meta[property="og:title"]', content(preview.title))
    .on('meta[property="og:description"]', content(preview.description))
    .on('meta[property="og:image"]', content(preview.image))
    .on('meta[property="og:url"]', content(preview.url))
    .transform(page)
}
