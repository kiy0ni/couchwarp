import { describe, expect, it } from 'vitest'
import { BenchRecorder } from './bench'
import type { LinkReport } from './link'

const LINK: LinkReport = {
  path: 'relay',
  roundTripMs: 30,
  jitterMs: 3,
  lossPermille: 4,
  decodeMs: 2,
  bufferMs: 5,
  droppedPerSecond: 0,
  kbps: 8000,
  decoder: 'VideoToolbox',
  hardwareDecoder: true,
}

describe('the latency test', () => {
  it('sums up every frame and every second', () => {
    const recorder = new BenchRecorder(new Date('2026-12-01T20:00:00Z'))
    for (let ms = 1; ms <= 100; ms++) recorder.addFrame(ms)
    recorder.addHost(8)
    recorder.addHost(10)
    recorder.addSecond(LINK, 1920, 1080)
    recorder.addSecond({ ...LINK, lossPermille: 0, roundTripMs: 40 }, 1920, 1080)
    const report = recorder.report('Chrome')
    expect(report.latency).toEqual({ median: 51, p95: 96, p99: 100, max: 100 })
    expect(report).toMatchObject({
      seconds: 2,
      frames: 100,
      fps: 50,
      lossPermille: 2,
      path: 'relay',
      width: 1920,
      passed: false,
      startedAt: '2026-12-01T20:00:00.000Z',
    })
    expect(report.roundTripMs).toBe(40)
    expect(report.captureToArrivalMs).toBeNull()
  })

  it('splits each frame at its arrival when the browser tells it', () => {
    const recorder = new BenchRecorder()
    recorder.addFrame(50, 20, 30)
    recorder.addFrame(60, 22, 38)
    recorder.addFrame(55, null, null)
    const report = recorder.report('Chrome')
    expect(report.captureToArrivalMs).toBe(22)
    expect(report.arrivalToDisplayMs).toBe(38)
  })

  it('passes under 40 ms, and says nothing without frames', () => {
    const fast = new BenchRecorder()
    for (const ms of [20, 25, 30]) fast.addFrame(ms)
    expect(fast.report('x').passed).toBe(true)
    expect(new BenchRecorder().report('x')).toMatchObject({ latency: null, passed: null })
  })
})
