/**
 * How the stream reaches this guest, from the browser's WebRTC statistics: the path
 * (straight to the host or through the relay), the network's round trip, jitter and losses,
 * and what decoding costs this device. Read once a second; rates come from two readings.
 */

/** Running totals and current values, as one `getStats()` reading gives them. */
export interface LinkSample {
  /** `performance.now()` of the reading, in ms. */
  at: number
  packetsReceived: number
  packetsLost: number
  bytesReceived: number
  framesDecoded: number
  framesDropped: number
  /** Seconds spent decoding, all frames together. */
  totalDecodeTime: number
  /** Seconds frames waited in the jitter buffer, all together, and how many left it. */
  jitterBufferDelay: number
  jitterBufferEmitted: number
  /** Seconds. */
  jitter: number | null
  /** Seconds, between this browser and the host (or the relay's far side). */
  roundTrip: number | null
  /** `host`, `srflx`, `prflx` or `relay`, for this end and the other. */
  localType: string | null
  remoteType: string | null
  decoder: string | null
  /** The browser decodes in hardware. Null when it does not say. */
  hardwareDecoder: boolean | null
}

export type LinkPath = 'direct' | 'relay' | 'unknown'

export interface LinkReport {
  path: LinkPath
  roundTripMs: number | null
  jitterMs: number | null
  lossPermille: number
  /** Average time to decode one frame over the interval. */
  decodeMs: number | null
  /** Average time a frame waited before decoding. */
  bufferMs: number | null
  droppedPerSecond: number
  kbps: number
  decoder: string | null
  hardwareDecoder: boolean | null
}

/** What changed between two readings, `before` taken first. */
export function linkReport(before: LinkSample, after: LinkSample): LinkReport {
  const seconds = Math.max(0.001, (after.at - before.at) / 1000)
  const decoded = after.framesDecoded - before.framesDecoded
  const emitted = after.jitterBufferEmitted - before.jitterBufferEmitted
  const received = after.packetsReceived - before.packetsReceived
  const lost = after.packetsLost - before.packetsLost
  return {
    path: pathOf(after),
    roundTripMs: after.roundTrip === null ? null : after.roundTrip * 1000,
    jitterMs: after.jitter === null ? null : after.jitter * 1000,
    // Counters go back when a stream restarts: that interval counts as clean.
    lossPermille:
      received < 0 || lost <= 0 ? 0 : Math.min(1000, Math.round((lost / (received + lost)) * 1000)),
    decodeMs:
      decoded > 0 ? ((after.totalDecodeTime - before.totalDecodeTime) / decoded) * 1000 : null,
    bufferMs:
      emitted > 0 ? ((after.jitterBufferDelay - before.jitterBufferDelay) / emitted) * 1000 : null,
    droppedPerSecond: Math.max(0, after.framesDropped - before.framesDropped) / seconds,
    kbps: Math.max(0, ((after.bytesReceived - before.bytesReceived) * 8) / 1000 / seconds),
    decoder: after.decoder,
    hardwareDecoder: after.hardwareDecoder,
  }
}

function pathOf(sample: LinkSample): LinkPath {
  if (sample.localType === null && sample.remoteType === null) return 'unknown'
  return sample.localType === 'relay' || sample.remoteType === 'relay' ? 'relay' : 'direct'
}

type Report = Record<string, unknown> & { type: string; id: string }

/** One reading out of `RTCPeerConnection.getStats()`, or null before the video arrives. */
export function readLinkSample(stats: RTCStatsReport, at: number): LinkSample | null {
  const reports = new Map<string, Report>()
  stats.forEach((report: Report) => {
    reports.set(report.id, report)
  })
  const all = [...reports.values()]
  const video = all.find((report) => report.type === 'inbound-rtp' && report.kind === 'video')
  if (!video) return null
  const transport = all.find((report) => report.type === 'transport')
  const pair =
    (transport && reports.get(String(transport.selectedCandidatePairId))) ??
    all.find((report) => report.type === 'candidate-pair' && report.nominated === true)
  const local = pair ? reports.get(String(pair.localCandidateId)) : undefined
  const remote = pair ? reports.get(String(pair.remoteCandidateId)) : undefined
  return {
    at,
    packetsReceived: number(video.packetsReceived) ?? 0,
    packetsLost: number(video.packetsLost) ?? 0,
    bytesReceived: number(video.bytesReceived) ?? 0,
    framesDecoded: number(video.framesDecoded) ?? 0,
    framesDropped: number(video.framesDropped) ?? 0,
    totalDecodeTime: number(video.totalDecodeTime) ?? 0,
    jitterBufferDelay: number(video.jitterBufferDelay) ?? 0,
    jitterBufferEmitted: number(video.jitterBufferEmittedCount) ?? 0,
    jitter: number(video.jitter),
    roundTrip: number(pair?.currentRoundTripTime),
    localType: text(local?.candidateType),
    remoteType: text(remote?.candidateType),
    decoder: text(video.decoderImplementation),
    hardwareDecoder:
      typeof video.powerEfficientDecoder === 'boolean' ? video.powerEfficientDecoder : null,
  }
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
