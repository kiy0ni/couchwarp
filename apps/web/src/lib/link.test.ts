import { describe, expect, it } from 'vitest'
import { type LinkSample, linkReport } from './link'

const BEFORE: LinkSample = {
  at: 0,
  packetsReceived: 1000,
  packetsLost: 0,
  bytesReceived: 0,
  framesDecoded: 600,
  framesDropped: 2,
  totalDecodeTime: 1.2,
  jitterBufferDelay: 3,
  jitterBufferEmitted: 600,
  jitter: 0.002,
  roundTrip: 0.03,
  localType: 'host',
  remoteType: 'srflx',
  decoder: 'VideoToolbox',
  hardwareDecoder: true,
}

describe('link reports', () => {
  it('turn two readings into rates over the interval', () => {
    const report = linkReport(BEFORE, {
      ...BEFORE,
      at: 1000,
      packetsReceived: 1990,
      packetsLost: 10,
      bytesReceived: 1_500_000,
      framesDecoded: 660,
      framesDropped: 5,
      totalDecodeTime: 1.32,
      jitterBufferDelay: 3.3,
      jitterBufferEmitted: 660,
    })
    expect(report.path).toBe('direct')
    expect(report.roundTripMs).toBe(30)
    expect(report.lossPermille).toBe(10)
    expect(report.decodeMs).toBeCloseTo(2)
    expect(report.bufferMs).toBeCloseTo(5)
    expect(report.droppedPerSecond).toBe(3)
    expect(report.kbps).toBe(12_000)
  })

  it('see the relay on either end', () => {
    expect(linkReport(BEFORE, { ...BEFORE, at: 1000, localType: 'relay' }).path).toBe('relay')
    expect(linkReport(BEFORE, { ...BEFORE, at: 1000, remoteType: 'relay' }).path).toBe('relay')
  })

  it('count a restarted stream as clean, and nothing decoded as unknown', () => {
    const report = linkReport(BEFORE, { ...BEFORE, at: 1000, packetsReceived: 10, packetsLost: 5 })
    expect(report.lossPermille).toBe(0)
    expect(report.decodeMs).toBeNull()
  })
})
