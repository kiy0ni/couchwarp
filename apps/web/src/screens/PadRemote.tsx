import { useEffect, useRef, useState } from 'react'
import { TouchPad } from '../components/TouchPad'
import { t } from '../i18n'
import type { PadState } from '../lib/pad-state'
import { navigate } from '../lib/router'
import { type EndReason, GuestSession } from '../lib/session'
import { useInputForwarding } from '../lib/use-input'
import { useWakeLock } from '../lib/use-wake-lock'
import { Ended } from './Ended'

/**
 * A phone as the controller of a guest whose game shows on a TV or a computer: opened from
 * the QR code that guest shows (`/<code>/pad#<pairing>`). It receives no picture, so there
 * is nothing to decode and no delay; the host plays its buttons as that guest's.
 */
export function PadRemote({ code }: { code: string }) {
  const surface = useRef<HTMLDivElement>(null)
  const touch = useRef<PadState | null>(null)
  const [session, setSession] = useState<GuestSession | null>(null)
  const [connected, setConnected] = useState(false)
  const [ended, setEnded] = useState<EndReason | null>(null)
  useWakeLock(ended === null)

  useEffect(() => {
    const pairing = location.hash.slice(1)
    // The code works once: it leaves the address bar so a reload does not reuse it.
    history.replaceState(null, '', location.pathname)
    const current = new GuestSession(
      code,
      '',
      {
        onWaiting: () => undefined,
        onWelcome: () => undefined,
        onRoom: () => undefined,
        onChat: () => undefined,
        onConnected: () => setConnected(true),
        onMedia: () => undefined,
        onControl: () => undefined,
        onEnd: setEnded,
      },
      pairing,
    )
    setSession(current)
    return () => current.close()
  }, [code])

  useInputForwarding(connected ? session : null, surface, {
    keyboardMode: 'off',
    pads: true,
    touch,
    mouse: false,
    onPadRemoved: () => undefined,
    onPointerLock: () => undefined,
    onShortcut: () => undefined,
  })

  if (ended) return <Ended reason={ended} onAgain={() => navigate('/')} />
  return (
    <main ref={surface} className="remote" tabIndex={-1} aria-label={t.remote.title}>
      <header className="remote__bar">
        <p className="remote__status" role="status">
          {connected ? t.remote.ready(code) : t.remote.connecting}
        </p>
        <button
          type="button"
          className="button button--secondary button--small"
          onClick={() => {
            document.documentElement
              .requestFullscreen?.({ navigationUI: 'hide' })
              .then(() =>
                (screen.orientation as { lock?(orientation: 'landscape'): Promise<void> }).lock?.(
                  'landscape',
                ),
              )
              .catch(() => undefined)
          }}
        >
          {t.play.fullscreen}
        </button>
      </header>
      <TouchPad state={touch} />
    </main>
  )
}
