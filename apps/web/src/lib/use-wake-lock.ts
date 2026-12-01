import { useEffect } from 'react'

/**
 * Keeps the screen on while `active`: a phone held as a controller, or a tablet watching,
 * would otherwise dim and lock in the middle of a game. The browser drops the lock when the
 * page is hidden, so it is taken again each time the page comes back.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let stopped = false
    const take = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (stopped) sentinel.release().catch(() => undefined)
          else lock = sentinel
        })
        // Refused on low battery or by a setting: the screen simply sleeps as usual.
        .catch(() => undefined)
    }
    take()
    document.addEventListener('visibilitychange', take)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', take)
      lock?.release().catch(() => undefined)
    }
  }, [active])
}
