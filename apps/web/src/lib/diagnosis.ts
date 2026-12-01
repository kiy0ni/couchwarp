/**
 * "Why is it lagging?": splits the latency a guest sees into the host's share, the
 * network's and this device's, and names what to do about the biggest problems. Pure, so
 * the thresholds below are tested rather than guessed in the page.
 */

import type { LinkReport } from './link'

export interface DiagnosisInput {
  /** Glass-to-glass median, as `latency.ts` measures it. */
  latencyMs: number | null
  /** From capture to the network on the host (`host-stats`). */
  hostMs: number | null
  link: LinkReport | null
}

/** Where the time goes, in ms; parts the browser cannot measure are null. */
export interface Breakdown {
  totalMs: number | null
  hostMs: number | null
  /** One way: half the round trip. */
  networkMs: number | null
  bufferMs: number | null
  decodeMs: number | null
  /** What is left: showing the frame on the screen, and what nothing measures. */
  restMs: number | null
}

/** Each names who can fix it: this guest, the host, or the road between them. */
export type Cause =
  | 'loss'
  | 'jitter'
  | 'relay'
  | 'distance'
  | 'host-busy'
  | 'decoder'
  | 'software-decoder'
  | 'dropped-frames'

export const CAUSE_OWNER: Record<Cause, 'you' | 'host' | 'between'> = {
  loss: 'between',
  jitter: 'you',
  relay: 'between',
  distance: 'between',
  'host-busy': 'host',
  decoder: 'you',
  'software-decoder': 'you',
  'dropped-frames': 'you',
}

export interface Diagnosis {
  breakdown: Breakdown
  /** Most likely first. Empty when nothing stands out. */
  causes: Cause[]
}

/** Over 2 % of video packets lost: the picture freezes and keyframes pile up. */
const LOSS_PERMILLE = 20
/** Packets arriving this irregularly mean a busy Wi-Fi more often than not. */
const JITTER_MS = 15
/** A round trip this long is felt in fast games, whatever else goes right. */
const FAR_ROUND_TRIP_MS = 80
/** The relay's detour starts to show above this round trip. */
const RELAY_ROUND_TRIP_MS = 40
/** Capture and encoding take a few ms on a free computer. */
const HOST_BUSY_MS = 20
const SLOW_DECODE_MS = 10
const DROPPED_PER_SECOND = 2

export function diagnose({ latencyMs, hostMs, link }: DiagnosisInput): Diagnosis {
  const networkMs = link?.roundTripMs == null ? null : link.roundTripMs / 2
  const known = [hostMs, networkMs, link?.bufferMs ?? null, link?.decodeMs ?? null]
  const restMs =
    latencyMs === null || known.some((part) => part === null)
      ? null
      : Math.max(0, latencyMs - known.reduce<number>((sum, part) => sum + (part ?? 0), 0))
  const breakdown: Breakdown = {
    totalMs: latencyMs,
    hostMs,
    networkMs,
    bufferMs: link?.bufferMs ?? null,
    decodeMs: link?.decodeMs ?? null,
    restMs,
  }

  const found: { cause: Cause; weight: number }[] = []
  const add = (cause: Cause, weight: number) => found.push({ cause, weight })
  if (link) {
    if (link.lossPermille > LOSS_PERMILLE) add('loss', link.lossPermille)
    if ((link.jitterMs ?? 0) > JITTER_MS) add('jitter', link.jitterMs ?? 0)
    const roundTrip = link.roundTripMs ?? 0
    if (link.path === 'relay' && roundTrip > RELAY_ROUND_TRIP_MS) add('relay', roundTrip / 2)
    else if (roundTrip > FAR_ROUND_TRIP_MS) add('distance', roundTrip / 2)
    if (link.hardwareDecoder === false) add('software-decoder', link.decodeMs ?? SLOW_DECODE_MS)
    else if ((link.decodeMs ?? 0) > SLOW_DECODE_MS) add('decoder', link.decodeMs ?? 0)
    if (link.droppedPerSecond > DROPPED_PER_SECOND) add('dropped-frames', link.droppedPerSecond)
  }
  if ((hostMs ?? 0) > HOST_BUSY_MS) add('host-busy', hostMs ?? 0)
  found.sort((a, b) => b.weight - a.weight)
  return { breakdown, causes: found.map((item) => item.cause) }
}
