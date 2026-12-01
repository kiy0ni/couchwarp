/**
 * Sends errors this page runs into to the server (`POST /api/errors`), so a crash at a
 * friend's is seen without them describing it. Nothing in a report points to a person:
 * addresses lose their query and fragment (where console keys and tokens live) here, and
 * again on the server. The Settings page turns it off.
 */

import { desktop, isDesktop } from './desktop'
import { preferences } from './preferences'

export type ErrorSource = 'web' | 'app' | 'host'

/** A page in a loop sends a few, not thousands; the server limits per network as well. */
const MAX_PER_PAGE = 10
const sent = new Set<string>()

export interface ErrorDetails {
  message: string
  stack?: string
  /** The app's version for its own errors; the site's otherwise. */
  version?: string
}

export function reportError(source: ErrorSource, details: ErrorDetails): void {
  if (!preferences().errorReports || sent.size >= MAX_PER_PAGE) return
  const key = `${source}:${details.message}`
  if (sent.has(key)) return
  sent.add(key)
  const body = {
    source,
    message: withoutSecrets(details.message),
    stack: withoutSecrets(details.stack ?? ''),
    page: location.pathname,
    version: details.version ?? __SITE_VERSION__,
    platform: `${isDesktop ? 'app' : 'browser'} ${navigator.userAgent}`,
  }
  fetch('/api/errors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {
    // Offline or blocked: losing an error report must never cause another error.
  })
}

/** Reports whatever this page fails at and nobody caught. */
export function watchErrors(): void {
  window.addEventListener('error', (event) => {
    // Errors of scripts from other origins carry no detail ("Script error."): nothing to fix.
    if (!event.error && event.message === 'Script error.') return
    reportError('web', describe(event.error ?? event.message))
  })
  window.addEventListener('unhandledrejection', (event) => {
    reportError('web', describe(event.reason))
  })
}

/**
 * Sends the crashes the desktop app saved before it closed (`crash.rs`). A crash in a
 * hosting session counts as the host's, anything else as the app's.
 */
export function sendAppCrashes(): void {
  desktop
    .takeCrashReports()
    .then((crashes) => {
      for (const crash of crashes) {
        reportError(crash.hosting ? 'host' : 'app', {
          message: crash.message,
          stack: crash.backtrace,
          version: crash.version,
        })
      }
    })
    .catch(() => {
      // Apps before 0.3.0 have no such command, and keep no crash reports.
    })
}

export function describe(error: unknown): ErrorDetails {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: error.stack ?? '' }
  }
  return { message: String(error) }
}

/** Every URL cut before its `?` or `#`. */
export function withoutSecrets(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#'")]*)[?#][^\s'")]*/gi, '$1')
}
