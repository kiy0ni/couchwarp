import type { ReportDecision } from '@couchwarp/protocol'
import { useCallback, useEffect, useState } from 'react'
import { Choice } from '../components/Choice'
import { Page } from '../components/Page'
import { Shell } from '../components/Shell'
import { t } from '../i18n'
import { accountRequest, useAccount } from '../lib/account'
import { navigate } from '../lib/router'

interface Report {
  id: string
  roomCode: string
  roomTitle: string
  targetName: string | null
  targetHasAccount: boolean
  reason: keyof typeof t.report.reasons
  details: string
  createdAt: number
  decision: ReportDecision | null
  decisionNote: string | null
  decidedAt: number | null
}

interface ErrorGroup {
  id: number
  source: 'web' | 'app' | 'host'
  message: string
  stack: string
  page: string
  version: string
  platform: string
  count: number
  first_at: number
  last_at: number
}

type View = 'open' | 'decided' | 'errors'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const DEFAULT_SUSPENSION_DAYS = 7

/** Reports to handle, oldest first, and the ones already handled. */
export function Admin() {
  const { account } = useAccount()
  const [view, setView] = useState<View>('open')
  const [reports, setReports] = useState<Report[] | null>(null)

  const load = useCallback(async () => {
    if (view === 'errors') return
    const response = await fetch(`/api/admin/reports?state=${view}`)
    if (response.ok) setReports(((await response.json()) as { reports: Report[] }).reports)
  }, [view])

  useEffect(() => {
    if (account?.isAdmin) load().catch(console.error)
  }, [account, load])

  if (account !== undefined && !account?.isAdmin) {
    return (
      <Shell onBack={() => navigate('/')}>
        <Page title={t.admin.title} lead={t.admin.forbidden}>
          {null}
        </Page>
      </Shell>
    )
  }

  return (
    <Shell onBack={() => navigate('/')}>
      <Page
        title={t.admin.title}
        actions={
          <Choice<View>
            label={t.admin.show}
            value={view}
            options={[
              ['open', t.admin.open],
              ['decided', t.admin.decided],
              ['errors', t.admin.errors.tab],
            ]}
            onChange={setView}
          />
        }
      >
        {view === 'errors' ? (
          <ErrorList />
        ) : (
          <div className="stack stack--loose">
            {reports?.length === 0 && <p className="muted">{t.admin.none}</p>}
            {reports?.map((report) => (
              <ReportCard key={report.id} report={report} onDecided={load} />
            ))}
          </div>
        )}
      </Page>
    </Shell>
  )
}

function ReportCard({ report, onDecided }: { report: Report; onDecided(): void }) {
  const [note, setNote] = useState('')
  const [days, setDays] = useState(DEFAULT_SUSPENSION_DAYS)

  async function decide(decision: ReportDecision) {
    const response = await accountRequest(`/api/admin/reports/${report.id}`, 'POST', {
      decision,
      note,
      suspendDays: days,
    })
    if (response.ok) onDecided()
  }

  return (
    <article className="console__block report">
      <h2 className="section-title">{t.admin.room(report.roomTitle, report.roomCode)}</h2>
      <p className="members__role">
        {report.targetName ? t.admin.about(report.targetName) : t.admin.aboutRoom}
        {report.targetHasAccount && ` (${t.admin.withAccount})`}
      </p>
      <p>
        <strong>{t.report.reasons[report.reason]}</strong>
      </p>
      {report.details && <p className="report__details">{report.details}</p>}
      <time className="members__role" dateTime={new Date(report.createdAt).toISOString()}>
        {when.format(report.createdAt)}
      </time>
      {report.decision ? (
        <div className="menu__note">
          <p>
            <strong>{t.admin.decisions[report.decision]}</strong>
          </p>
          {report.decisionNote && <p>{report.decisionNote}</p>}
        </div>
      ) : (
        <div className="stack">
          <div className="field">
            <label className="field__label" htmlFor={`note-${report.id}`}>
              {t.admin.noteLabel}
            </label>
            <textarea
              id={`note-${report.id}`}
              className="input input--area"
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          {report.targetHasAccount && (
            <div className="field">
              <label className="field__label" htmlFor={`days-${report.id}`}>
                {t.admin.daysLabel}
              </label>
              <input
                id={`days-${report.id}`}
                className="input"
                type="number"
                min={1}
                max={365}
                value={days}
                onChange={(event) => setDays(Number(event.target.value) || 1)}
              />
            </div>
          )}
          <div className="actions">
            <button
              type="button"
              className="button button--secondary"
              disabled={!note.trim()}
              onClick={() => decide('dismissed')}
            >
              {t.admin.dismiss}
            </button>
            <button
              type="button"
              className="button button--secondary"
              disabled={!note.trim()}
              onClick={() => decide('room-closed')}
            >
              {t.admin.closeRoom}
            </button>
            {report.targetHasAccount && (
              <button
                type="button"
                className="button button--danger"
                disabled={!note.trim()}
                onClick={() => decide('account-suspended')}
              >
                {t.admin.suspend}
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  )
}

/** Errors the site and the apps ran into, latest first; one card per distinct error. */
function ErrorList() {
  const [errors, setErrors] = useState<ErrorGroup[] | null>(null)

  const load = useCallback(async () => {
    const response = await fetch('/api/admin/errors')
    if (response.ok) setErrors(((await response.json()) as { errors: ErrorGroup[] }).errors)
  }, [])

  useEffect(() => {
    load().catch(console.error)
  }, [load])

  async function fixed(id: number) {
    const response = await accountRequest(`/api/admin/errors/${id}`, 'DELETE')
    if (response.ok) await load()
  }

  const e = t.admin.errors
  return (
    <div className="stack stack--loose">
      {errors?.length === 0 && <p className="muted">{e.none}</p>}
      {errors?.map((error) => (
        <article key={error.id} className="console__block report">
          <h2 className="section-title">{error.message}</h2>
          <p className="members__role">
            {e.sources[error.source]} · {e.version(error.version)} · {e.count(error.count)}
          </p>
          <p className="members__role">
            {e.last(when.format(error.last_at))} · {error.page}
          </p>
          <p className="members__role">{error.platform}</p>
          {error.stack && (
            <details>
              <summary className="link-button">{e.stack}</summary>
              <pre className="report__details report__stack">{error.stack}</pre>
            </details>
          )}
          <div className="actions">
            <button
              type="button"
              className="button button--secondary"
              onClick={() => fixed(error.id)}
            >
              {e.fixed}
            </button>
          </div>
        </article>
      ))}
    </div>
  )
}
