/**
 * Error reports from the site and the desktop app, so a crash at a friend's is seen
 * without them having to describe it. Grouped by fingerprint; nothing in a report points
 * to a person (no account, no address, URLs cut before their query and fragment).
 *
 * - `POST   /api/errors`: `{ source, message, stack, page, version, platform }`
 * - `GET    /api/admin/errors`: the latest groups, for admins
 * - `DELETE /api/admin/errors/:id`: a group fixed, for admins
 */

import { currentUser } from './auth/sessions'
import { fromOurPages, json, problem, readCapped } from './http'
import { allow, networkBucket } from './rate'
import { isAdmin } from './reports'

export const ERROR_SOURCES = ['web', 'app', 'host'] as const
export type ErrorSource = (typeof ERROR_SOURCES)[number]

/** Reports one network may send per hour: a page in a loop must not fill the table. */
const REPORTS_PER_HOUR = 30
const HOUR_MS = 60 * 60 * 1000
const MAX_BODY = 16 * 1024
const MAX_MESSAGE = 500
const MAX_STACK = 4000
const MAX_SHORT = 120

export interface ErrorReport {
  source: ErrorSource
  message: string
  stack: string
  page: string
  version: string
  platform: string
}

export async function handleErrors(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (pathname === '/api/errors') return receive(request, env)
  if (pathname !== '/api/admin/errors' && !pathname.startsWith('/api/admin/errors/')) return null
  const user = await currentUser(request, env.DB)
  if (!isAdmin(env, user)) return problem(403, 'admins-only')
  if (pathname === '/api/admin/errors' && request.method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM error_reports ORDER BY last_at DESC LIMIT 100',
    ).all()
    return json({ errors: results })
  }
  const id = pathname.match(/^\/api\/admin\/errors\/(\d{1,12})$/)?.[1]
  if (id && request.method === 'DELETE') {
    if (!fromOurPages(request, env)) return problem(403, 'cross-site')
    await env.DB.prepare('DELETE FROM error_reports WHERE id = ?').bind(Number(id)).run()
    return new Response(null, { status: 204 })
  }
  return problem(404, 'not-found')
}

async function receive(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return problem(405, 'method-not-allowed')
  if (!fromOurPages(request, env)) return problem(403, 'cross-site')
  const bytes = await readCapped(request, MAX_BODY)
  if (!bytes) return problem(413, 'report-too-large')
  const report = parseErrorReport(parseJson(bytes))
  if (!report) return problem(400, 'invalid-report')
  if (!(await allow(env.DB, await networkBucket(request, 'errors'), REPORTS_PER_HOUR, HOUR_MS))) {
    return problem(429, 'too-many-reports')
  }
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO error_reports (fingerprint, source, message, stack, page, version, platform,
       count, first_at, last_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT (fingerprint) DO UPDATE SET count = count + 1, last_at = excluded.last_at,
       version = excluded.version, platform = excluded.platform, page = excluded.page`,
  )
    .bind(
      await fingerprint(report),
      report.source,
      report.message,
      report.stack,
      report.page,
      report.version,
      report.platform,
      now,
      now,
    )
    .run()
  return new Response(null, { status: 204 })
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    // Not JSON: refused as an invalid report.
    return null
  }
}

/** A report from the wire, trimmed to size and cleaned of anything after `?` or `#`. */
export function parseErrorReport(raw: unknown): ErrorReport | null {
  if (typeof raw !== 'object' || raw === null) return null
  const body = raw as Record<string, unknown>
  const source = ERROR_SOURCES.find((known) => known === body.source)
  if (!source || typeof body.message !== 'string' || !body.message.trim()) return null
  const text = (value: unknown, max: number) =>
    typeof value === 'string' ? withoutSecrets(value).slice(0, max) : ''
  return {
    source,
    message: text(body.message, MAX_MESSAGE),
    stack: text(body.stack, MAX_STACK),
    page: text(body.page, MAX_SHORT).split(/[?#]/)[0] ?? '',
    version: text(body.version, MAX_SHORT) || 'unknown',
    platform: text(body.platform, MAX_SHORT) || 'unknown',
  }
}

/**
 * Cuts every URL before its query and fragment: a console key, a reset token or a sign-in
 * code never reaches the table, even when a page forgot to remove them itself.
 */
export function withoutSecrets(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#'")]*)[?#][^\s'")]*/gi, '$1')
}

/** Same source, message and top of the stack: the same error, whatever the line numbers. */
async function fingerprint(report: ErrorReport): Promise<string> {
  const top = (report.stack.split('\n').find((line) => line.trim()) ?? '').replace(/:\d+/g, '')
  const text = `${report.source}\n${report.message.replace(/\d+/g, '#')}\n${top}`
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
