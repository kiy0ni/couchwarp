/**
 * The latency test: every frame's glass-to-glass latency and a reading of the link each
 * second, for a set time, summed up in a report a guest can copy and share. It is how the
 * first milestone is checked between two homes: under 40 ms, through the Internet.
 */

import type { LinkPath, LinkReport } from './link'

export const BENCH_SECONDS = 60
/** The milestone's target for the median, between two different networks. */
export const TARGET_MS = 40

export interface BenchReport {
  /** ISO date of the start. */
  startedAt: string
  seconds: number
  frames: number
  latency: { median: number; p95: number; p99: number; max: number } | null
  /** Capture to network on the host, median of its reports. */
  hostMs: number | null
  /**
   * Per frame, where the browser says when its last packet arrived (Chromium): from the
   * capture to that arrival (host, network, relay), and from there to the screen
   * (waiting, decoding, compositing, display). Medians; null elsewhere.
   */
  captureToArrivalMs: number | null
  arrivalToDisplayMs: number | null
  roundTripMs: number | null
  jitterMs: number | null
  decodeMs: number | null
  bufferMs: number | null
  /** Video packets lost over the whole test, in thousandths. */
  lossPermille: number
  /** Frames shown per second, on average. */
  fps: number
  kbps: number
  path: LinkPath
  width: number
  height: number
  decoder: string | null
  hardwareDecoder: boolean | null
  browser: string
  /** The median is under `TARGET_MS`. */
  passed: boolean | null
}

export class BenchRecorder {
  private readonly frames: number[] = []
  private readonly arrivals: (number | null)[] = []
  private readonly displays: (number | null)[] = []
  private readonly hosts: number[] = []
  private readonly links: LinkReport[] = []
  private readonly started = Date.now()
  private size = { width: 0, height: 0 }

  constructor(private readonly startedAt = new Date()) {}

  /** One frame's latency, and its two halves when the browser tells its arrival. */
  addFrame(
    latencyMs: number,
    toArrivalMs: number | null = null,
    toDisplayMs: number | null = null,
  ): void {
    this.frames.push(latencyMs)
    this.arrivals.push(toArrivalMs)
    this.displays.push(toDisplayMs)
  }

  addHost(medianMs: number): void {
    this.hosts.push(medianMs)
  }

  addSecond(link: LinkReport, width: number, height: number): void {
    this.links.push(link)
    this.size = { width, height }
  }

  /** Seconds of the test done so far. */
  get elapsed(): number {
    return Math.floor((Date.now() - this.started) / 1000)
  }

  report(browser: string): BenchReport {
    const sorted = [...this.frames].sort((a, b) => a - b)
    const latency =
      sorted.length === 0
        ? null
        : {
            median: round(quantile(sorted, 0.5)),
            p95: round(quantile(sorted, 0.95)),
            p99: round(quantile(sorted, 0.99)),
            max: round(sorted.at(-1) ?? 0),
          }
    const seconds = Math.max(1, this.links.length)
    const last = this.links.at(-1)
    const lost = this.links.reduce((sum, link) => sum + link.lossPermille, 0)
    return {
      startedAt: this.startedAt.toISOString(),
      seconds: this.links.length,
      frames: this.frames.length,
      latency,
      hostMs: medianOf(this.hosts),
      captureToArrivalMs: medianOf(this.arrivals),
      arrivalToDisplayMs: medianOf(this.displays),
      roundTripMs: medianOf(this.links.map((link) => link.roundTripMs)),
      jitterMs: medianOf(this.links.map((link) => link.jitterMs)),
      decodeMs: medianOf(this.links.map((link) => link.decodeMs)),
      bufferMs: medianOf(this.links.map((link) => link.bufferMs)),
      lossPermille: Math.round(lost / seconds),
      fps: round(this.frames.length / seconds),
      kbps: Math.round(this.links.reduce((sum, link) => sum + link.kbps, 0) / seconds),
      path: last?.path ?? 'unknown',
      ...this.size,
      decoder: last?.decoder ?? null,
      hardwareDecoder: last?.hardwareDecoder ?? null,
      browser,
      passed: latency ? latency.median < TARGET_MS : null,
    }
  }
}

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
}

function medianOf(values: (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null).sort((a, b) => a - b)
  return known.length === 0 ? null : round(quantile(known, 0.5))
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}
