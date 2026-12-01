/**
 * JSON messages between the host and one guest on the reliable `control` data channel.
 * Rust side and field meanings: `crates/protocol/src/control.rs`.
 */

import { isFiniteNumber, isInteger, parseObject } from './validate'

export type GuestControl =
  | { type: 'ping'; t0: number }
  | { type: 'pad-removed'; pad: number }
  /**
   * Every second: video packets lost in thousandths, and the 95th percentile latency, from
   * capture to arrival where the browser tells arrivals, to the screen otherwise.
   */
  | { type: 'quality'; lossPermille: number; latencyMs: number | null }

export type HostControl =
  | { type: 'host-info'; virtualPads: boolean }
  | { type: 'pong'; t0: number; t1: number }
  | { type: 'stream-clock'; epochMs: number }
  | { type: 'slot'; pad: number; slot: number }
  | { type: 'input-paused'; paused: boolean }
  /** The game closed on the host's computer; the room waits for it to come back. */
  | { type: 'game-closed'; closed: boolean }
  /** Latency above the host's limit: watching in `secondsLeft`, unless it improves. */
  | { type: 'ping-warning'; secondsLeft: number | null }
  /** The host paused the game: no picture, no input, until `halted: false`. */
  | { type: 'halted'; halted: boolean }
  /** Every two seconds: the host's share of the latency, from capture to the network. */
  | { type: 'host-stats'; medianMs: number; p95Ms: number; fps: number; bitrateKbps: number }

export function parseHostControl(text: string): HostControl | null {
  const message = parseObject(text)
  switch (message?.type) {
    case 'host-info':
      return typeof message.virtualPads === 'boolean'
        ? { type: 'host-info', virtualPads: message.virtualPads }
        : null
    case 'pong':
      return isFiniteNumber(message.t0) && isFiniteNumber(message.t1)
        ? { type: 'pong', t0: message.t0, t1: message.t1 }
        : null
    case 'stream-clock':
      return isFiniteNumber(message.epochMs)
        ? { type: 'stream-clock', epochMs: message.epochMs }
        : null
    case 'slot':
      return isInteger(message.pad, 0, 5) && isInteger(message.slot, 1, 8)
        ? { type: 'slot', pad: message.pad, slot: message.slot }
        : null
    case 'input-paused':
      return typeof message.paused === 'boolean'
        ? { type: 'input-paused', paused: message.paused }
        : null
    case 'game-closed':
      return typeof message.closed === 'boolean'
        ? { type: 'game-closed', closed: message.closed }
        : null
    case 'ping-warning':
      return message.secondsLeft === null || isInteger(message.secondsLeft, 0, 255)
        ? { type: 'ping-warning', secondsLeft: message.secondsLeft as number | null }
        : null
    case 'halted':
      return typeof message.halted === 'boolean' ? { type: 'halted', halted: message.halted } : null
    case 'host-stats':
      return isFiniteNumber(message.medianMs) &&
        isFiniteNumber(message.p95Ms) &&
        isFiniteNumber(message.fps) &&
        isInteger(message.bitrateKbps, 0, 1_000_000)
        ? {
            type: 'host-stats',
            medianMs: message.medianMs,
            p95Ms: message.p95Ms,
            fps: message.fps,
            bitrateKbps: message.bitrateKbps,
          }
        : null
    default:
      return null
  }
}
