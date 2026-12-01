import type { ChatMessage, Member, RoomState } from '@couchwarp/protocol'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { BENCH_SECONDS, BenchRecorder, type BenchReport } from './bench'
import { ClockSync, captureTime, LatencyWindow } from './latency'
import { type LinkReport, type LinkSample, linkReport } from './link'
import { type EndReason, GuestSession } from './session'

const PING_MS = 1000
const MEASURES_MS = 500
/** How often the host hears how the stream arrives, to adapt its bitrate. */
const QUALITY_MS = 1000
/** Messages kept on screen; the room server keeps its own history for newcomers. */
const CHAT_KEPT = 100

export interface Measures {
  /** Glass-to-glass latency over the last seconds, in ms. Null until measured. */
  median: number | null
  p95: number | null
  roundTrip: number | null
  fps: number
  width: number
  height: number
  /** False when the browser does not give frame RTP timestamps (picture latency unknown). */
  captureTimeKnown: boolean
  /** The host's share: capture to network, median ms (`host-stats`). */
  hostMs: number | null
  /** How the stream arrived over the last second. */
  link: LinkReport | null
}

/** The latency test: running with its progress in seconds, or done with its report. */
export type Bench =
  | { state: 'idle' }
  | { state: 'running'; elapsed: number; seconds: number }
  | { state: 'done'; report: BenchReport }

const NO_MEASURES: Measures = {
  median: null,
  p95: null,
  roundTrip: null,
  fps: 0,
  width: 0,
  height: 0,
  captureTimeKnown: true,
  hostMs: null,
  link: null,
}

function unixNow(): number {
  return performance.timeOrigin + performance.now()
}

/**
 * Runs one guest session for the lifetime of the component: connects, shows the video in
 * `video`, follows what the host says, and measures latency on every frame.
 */
export function useStream(
  code: string,
  name: string,
  video: RefObject<HTMLVideoElement | null>,
  onEnd: (reason: EndReason) => void,
) {
  const [session, setSession] = useState<GuestSession | null>(null)
  const [hasPicture, setHasPicture] = useState(false)
  const [slots, setSlots] = useState<ReadonlyMap<number, number>>(new Map())
  const [paused, setPaused] = useState(false)
  const [gameClosed, setGameClosed] = useState(false)
  /** The host paused the game: the picture is frozen and input goes nowhere. */
  const [halted, setHalted] = useState(false)
  /** Seconds before this player watches, their latency being over the host's limit. */
  const [pingWarning, setPingWarning] = useState<number | null>(null)
  /** The browser refused to start the sound without a click; the picture plays muted. */
  const [soundBlocked, setSoundBlocked] = useState(false)
  /** Whether controllers reach the game. Unknown (null) until the host says. */
  const [virtualPads, setVirtualPads] = useState<boolean | null>(null)
  const [measures, setMeasures] = useState(NO_MEASURES)
  const [guestId, setGuestId] = useState<number | null>(null)
  /** At the door, until the host lets this guest in. */
  const [waiting, setWaiting] = useState(false)
  const [room, setRoom] = useState<RoomState | null>(null)
  const [chat, setChat] = useState<ChatMessage[]>([])
  const [bench, setBench] = useState<Bench>({ state: 'idle' })
  /** The code a phone opens to become this guest's controller, once asked. */
  const [pairToken, setPairToken] = useState<string | null>(null)
  const recorder = useRef<BenchRecorder | null>(null)
  const onEndRef = useRef(onEnd)
  useEffect(() => {
    onEndRef.current = onEnd
  }, [onEnd])

  useEffect(() => {
    const clock = new ClockSync()
    const latency = new LatencyWindow()
    /** Capture to arrival only, where the browser tells arrivals: what bitrate can change. */
    const transit = new LatencyWindow()
    const frameTimes: number[] = []
    let epochMs: number | null = null
    let captureTimeKnown = true
    let hostMs: number | null = null
    let link: LinkReport | null = null
    let pinger = 0

    const current = new GuestSession(code, name, {
      onWaiting: () => setWaiting(true),
      onWelcome: (id) => {
        setWaiting(false)
        setGuestId(id)
      },
      onRoom: setRoom,
      onChat: (message) => setChat((previous) => [...previous, message].slice(-CHAT_KEPT)),
      onConnected: startPinging,
      onMedia(stream) {
        const element = video.current
        if (!element) return
        element.srcObject = stream
        element.muted = false
        element.play().catch(() => {
          // Autoplay rules allow a muted start; the guest turns sound on with one click.
          element.muted = true
          setSoundBlocked(true)
          element.play().catch((error) => console.error('Video playback refused', error))
        })
      },
      onControl(message) {
        switch (message.type) {
          case 'host-info':
            setVirtualPads(message.virtualPads)
            break
          case 'pong':
            clock.add(message.t0, message.t1, unixNow())
            break
          case 'stream-clock':
            epochMs = message.epochMs
            break
          case 'slot':
            setSlots((previous) => new Map(previous).set(message.pad, message.slot))
            break
          case 'input-paused':
            setPaused(message.paused)
            break
          case 'game-closed':
            setGameClosed(message.closed)
            break
          case 'halted':
            setHalted(message.halted)
            break
          case 'ping-warning':
            setPingWarning(message.secondsLeft)
            break
          case 'host-stats':
            hostMs = message.medianMs
            recorder.current?.addHost(message.medianMs)
            break
        }
      },
      onPairToken: setPairToken,
      onEnd: (reason) => onEndRef.current(reason),
    })
    setSession(current)

    function startPinging() {
      ping()
      pinger = window.setInterval(ping, PING_MS)
    }
    function ping() {
      current.sendControl({ type: 'ping', t0: unixNow() })
    }

    /** Adds a second to a running test, and ends it once it has lasted `BENCH_SECONDS`. */
    function recordSecond(link: LinkReport, element: HTMLVideoElement | null) {
      const running = recorder.current
      if (!running) return
      running.addSecond(link, element?.videoWidth ?? 0, element?.videoHeight ?? 0)
      if (running.elapsed < BENCH_SECONDS) {
        setBench({ state: 'running', elapsed: running.elapsed, seconds: BENCH_SECONDS })
        return
      }
      recorder.current = null
      setBench({ state: 'done', report: running.report(navigator.userAgent) })
    }

    let frameRequest = 0
    const element = video.current
    const onFrame: VideoFrameRequestCallback = (now, frame) => {
      setHasPicture(true)
      frameTimes.push(now)
      while (frameTimes[0] !== undefined && frameTimes[0] < now - 1000) frameTimes.shift()
      const offset = clock.offset
      if (frame.rtpTimestamp === undefined) {
        captureTimeKnown = false
      } else if (epochMs !== null && offset !== null) {
        const shownAt = performance.timeOrigin + frame.expectedDisplayTime
        const hostShownAt = shownAt + offset
        const capturedAt = captureTime(frame.rtpTimestamp, epochMs, hostShownAt)
        const ms = hostShownAt - capturedAt
        latency.add(ms, shownAt)
        // Chromium says when the frame's last packet came in: the latency splits there,
        // into the road to this device and what the device did with the frame.
        const arrivedAt =
          frame.receiveTime === undefined ? null : performance.timeOrigin + frame.receiveTime
        if (arrivedAt !== null) transit.add(arrivedAt + offset - capturedAt, shownAt)
        recorder.current?.addFrame(
          ms,
          arrivedAt === null ? null : arrivedAt + offset - capturedAt,
          arrivedAt === null ? null : shownAt - arrivedAt,
        )
      }
      frameRequest = element?.requestVideoFrameCallback(onFrame) ?? 0
    }
    // Safari before 15.4 has no frame callback: the first picture still shows, without
    // frame rate or latency.
    const pictureShown = () => setHasPicture(true)
    if (typeof element?.requestVideoFrameCallback === 'function') {
      frameRequest = element.requestVideoFrameCallback(onFrame)
    } else {
      element?.addEventListener('playing', pictureShown)
    }

    const reporter = window.setInterval(() => {
      const stats = latency.stats()
      setMeasures({
        median: stats?.median ?? null,
        p95: stats?.p95 ?? null,
        roundTrip: clock.roundTrip,
        fps: frameTimes.length,
        width: element?.videoWidth ?? 0,
        height: element?.videoHeight ?? 0,
        captureTimeKnown,
        hostMs,
        link,
      })
    }, MEASURES_MS)

    let lastSample: LinkSample | null = null
    const qualityReporter = window.setInterval(async () => {
      const sample = await current.linkSample()
      if (!sample) return
      if (lastSample) {
        link = linkReport(lastSample, sample)
        // The host lowers the bitrate when this grows. Display takes tens of milliseconds
        // that no bitrate changes, so where the browser tells arrivals, only the way here
        // counts.
        const p95 = (transit.stats() ?? latency.stats())?.p95
        current.sendControl({
          type: 'quality',
          lossPermille: link.lossPermille,
          latencyMs: p95 === undefined ? null : Math.round(p95),
        })
        recordSecond(link, element)
      }
      lastSample = sample
    }, QUALITY_MS)

    return () => {
      current.close()
      window.clearInterval(pinger)
      window.clearInterval(reporter)
      window.clearInterval(qualityReporter)
      if (typeof element?.cancelVideoFrameCallback === 'function') {
        element.cancelVideoFrameCallback(frameRequest)
      }
      element?.removeEventListener('playing', pictureShown)
    }
  }, [code, name, video])

  const startBench = useCallback(() => {
    recorder.current = new BenchRecorder()
    setBench({ state: 'running', elapsed: 0, seconds: BENCH_SECONDS })
  }, [])

  const enableSound = useCallback(() => {
    const element = video.current
    if (!element) return
    element.muted = false
    element
      .play()
      .then(() => setSoundBlocked(false))
      .catch((error) => console.error('Sound still refused', error))
  }, [video])

  const forgetPad = useCallback((pad: number) => {
    setSlots((previous) => {
      const next = new Map(previous)
      next.delete(pad)
      return next
    })
  }, [])

  const me: Member | null = room?.members.find((member) => member.id === guestId) ?? null

  return {
    session,
    room,
    me,
    chat,
    hasPicture,
    waiting,
    slots,
    paused,
    gameClosed,
    halted,
    pingWarning,
    virtualPads,
    soundBlocked,
    enableSound,
    measures,
    forgetPad,
    bench,
    startBench,
    pairToken,
  }
}
