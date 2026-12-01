import { describe, expect, it } from 'vitest'
import { diagnose } from './diagnosis'
import type { LinkReport } from './link'

const CLEAN: LinkReport = {
  path: 'direct',
  roundTripMs: 20,
  jitterMs: 2,
  lossPermille: 0,
  decodeMs: 3,
  bufferMs: 4,
  droppedPerSecond: 0,
  kbps: 10_000,
  decoder: 'ExternalDecoder',
  hardwareDecoder: true,
}

describe('why it lags', () => {
  it('finds nothing to blame on a clean link, and splits the time', () => {
    const { breakdown, causes } = diagnose({ latencyMs: 35, hostMs: 8, link: CLEAN })
    expect(causes).toEqual([])
    expect(breakdown).toMatchObject({ networkMs: 10, bufferMs: 4, decodeMs: 3, restMs: 10 })
  })

  it('blames the Wi-Fi for jitter and the road for losses, worst first', () => {
    const { causes } = diagnose({
      latencyMs: 120,
      hostMs: 8,
      link: { ...CLEAN, jitterMs: 25, lossPermille: 60 },
    })
    expect(causes).toEqual(['loss', 'jitter'])
  })

  it('tells the relay apart from plain distance', () => {
    const relay = diagnose({
      latencyMs: 90,
      hostMs: 8,
      link: { ...CLEAN, path: 'relay', roundTripMs: 60 },
    })
    expect(relay.causes).toEqual(['relay'])
    const far = diagnose({ latencyMs: 90, hostMs: 8, link: { ...CLEAN, roundTripMs: 120 } })
    expect(far.causes).toEqual(['distance'])
    const near = diagnose({ latencyMs: 60, hostMs: 8, link: { ...CLEAN, roundTripMs: 60 } })
    expect(near.causes).toEqual([])
  })

  it('points at the host when capture and encoding take long', () => {
    expect(diagnose({ latencyMs: 70, hostMs: 35, link: CLEAN }).causes).toEqual(['host-busy'])
  })

  it('points at this device when it decodes in software or drops frames', () => {
    const { causes } = diagnose({
      latencyMs: 80,
      hostMs: 8,
      link: { ...CLEAN, hardwareDecoder: false, decodeMs: 14, droppedPerSecond: 20 },
    })
    expect(causes).toEqual(['dropped-frames', 'software-decoder'])
  })

  it('leaves what it cannot split unknown', () => {
    const { breakdown } = diagnose({ latencyMs: null, hostMs: null, link: null })
    expect(breakdown.restMs).toBeNull()
    expect(breakdown.networkMs).toBeNull()
  })
})
