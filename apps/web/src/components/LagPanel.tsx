import { useState } from 'react'
import { t } from '../i18n'
import { type BenchReport, TARGET_MS } from '../lib/bench'
import { CAUSE_OWNER, diagnose } from '../lib/diagnosis'
import { ms } from '../lib/format'
import type { Bench, Measures } from '../lib/use-stream'

/**
 * "Why is it lagging?": the latency split into its parts, then what stands out and who
 * can do something about it (`diagnosis.ts`).
 */
export function WhyLag({ measures, latencyMs }: { measures: Measures; latencyMs: number | null }) {
  const { breakdown, causes } = diagnose({
    latencyMs,
    hostMs: measures.hostMs,
    link: measures.link,
  })
  const l = t.lag
  const parts = [
    ['host', breakdown.hostMs],
    ['network', breakdown.networkMs],
    ['buffer', breakdown.bufferMs],
    ['decode', breakdown.decodeMs],
    ['rest', breakdown.restMs],
  ] as const
  const link = measures.link
  if (!link) {
    return (
      <section className="lag" aria-labelledby="why-lag">
        <h2 id="why-lag" className="menu__title">
          {l.title}
        </h2>
        <p className="menu__note">{l.waiting}</p>
      </section>
    )
  }
  return (
    <section className="lag" aria-labelledby="why-lag">
      <h2 id="why-lag" className="menu__title">
        {l.title}
      </h2>
      <p className="menu__note">{l.lead}</p>
      {breakdown.totalMs !== null && (
        <div className="lag__bar" aria-hidden="true">
          {parts.map(([key, value]) =>
            value === null || value <= 0 ? null : (
              <span key={key} className="lag__part" data-part={key} style={{ flexGrow: value }} />
            ),
          )}
        </div>
      )}
      <dl className="measures">
        {parts.map(([key, value]) => (
          <Row key={key} label={l.parts[key]} value={ms(value)} part={key} />
        ))}
        <Row label={l.total} value={ms(breakdown.totalMs)} />
        <Row label={l.path} value={l.paths[link.path]} />
        <Row label={l.jitter} value={ms(link.jitterMs)} />
        <Row label={l.loss} value={`${(link.lossPermille / 10).toLocaleString()} %`} />
        {link.decoder && (
          <Row
            label={l.decoder}
            value={
              link.hardwareDecoder === null
                ? link.decoder
                : `${link.decoder}, ${link.hardwareDecoder ? l.hardware : l.software}`
            }
          />
        )}
      </dl>
      {measures.hostMs === null && <p className="menu__note">{l.hostUnknown}</p>}
      {causes.length === 0 ? (
        <p className="menu__note">{l.allGood}</p>
      ) : (
        <ul className="lag__causes">
          {causes.map((cause) => (
            <li key={cause} className="lag__cause">
              <p className="lag__owner">{l.owners[CAUSE_OWNER[cause]]}</p>
              <p className="lag__cause-title">{l.causes[cause].title}</p>
              <p className="menu__note">{l.causes[cause].advice}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Row({ label, value, part }: { label: string; value: string; part?: string }) {
  return (
    <>
      <dt>
        {part && <span className="lag__swatch" data-part={part} aria-hidden="true" />}
        {label}
      </dt>
      <dd className="num">{value}</dd>
    </>
  )
}

/** The one-minute latency test (`bench.ts`), and its report to copy. */
export function LatencyTest({ bench, onStart }: { bench: Bench; onStart(): void }) {
  const l = t.lag
  return (
    <section className="lag" aria-labelledby="latency-test">
      <h2 id="latency-test" className="menu__title">
        {l.testTitle}
      </h2>
      {bench.state === 'idle' && (
        <>
          <p className="menu__note">{l.testLead}</p>
          <div className="menu__actions">
            <button type="button" className="button button--secondary" onClick={onStart}>
              {l.testStart}
            </button>
          </div>
        </>
      )}
      {bench.state === 'running' && (
        <>
          <p className="menu__note" role="status">
            {l.testRunning(bench.elapsed, bench.seconds)}
          </p>
          <progress className="lag__progress" max={bench.seconds} value={bench.elapsed} />
        </>
      )}
      {bench.state === 'done' && <BenchResult report={bench.report} onAgain={onStart} />}
    </section>
  )
}

function BenchResult({ report, onAgain }: { report: BenchReport; onAgain(): void }) {
  const [copied, setCopied] = useState(false)
  const l = t.lag
  async function copy() {
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2))
    setCopied(true)
  }
  if (!report.latency) return <p className="menu__note">{l.testNoFrames}</p>
  return (
    <>
      <p className="menu__note" role="status">
        {report.passed ? l.testPassed(TARGET_MS) : l.testFailed(TARGET_MS)}
      </p>
      <dl className="measures">
        <Row label={l.testMedian} value={ms(report.latency.median)} />
        <Row label={l.testP95} value={ms(report.latency.p95)} />
        <Row label={l.testP99} value={ms(report.latency.p99)} />
        <Row label={l.parts.host} value={ms(report.hostMs)} />
        {report.captureToArrivalMs !== null && (
          <Row label={l.testToArrival} value={ms(report.captureToArrivalMs)} />
        )}
        {report.arrivalToDisplayMs !== null && (
          <Row label={l.testToDisplay} value={ms(report.arrivalToDisplayMs)} />
        )}
        <Row label={l.path} value={l.paths[report.path]} />
        <Row label={l.loss} value={`${(report.lossPermille / 10).toLocaleString()} %`} />
      </dl>
      <div className="menu__actions">
        <button
          type="button"
          className="button button--secondary"
          onClick={() => copy().catch(console.error)}
        >
          {copied ? l.testCopied : l.testCopy}
        </button>
        <button type="button" className="link-button" onClick={onAgain}>
          {l.testAgain}
        </button>
      </div>
    </>
  )
}
