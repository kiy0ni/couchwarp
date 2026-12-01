// The latency bench (milestone 0b): shares a moving test pattern with the host built from
// this repository, joins as a guest in Chromium, runs the guest's one-minute latency test
// (Measures > Latency test) and prints its report.
//
//   node tools/bench/latency.mjs --site http://localhost:5173 --token <session> [--relay-only]
//
// The guest signs in with a session token (cookie `cw_session`), as the site asks for an
// account. `--relay-only` or `--direct` choose the path, the room's default otherwise
// (the relay, on a server that has one). `--runs 3` repeats the test; `--host <path>` picks another host binary. The guest
// window shows on screen unless `--headless`: headless Chromium decodes without the GPU.
// `--fullscreen` opens it over the whole screen.

import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const { values: options } = parseArgs({
  options: {
    site: { type: 'string', default: 'http://localhost:5173' },
    token: { type: 'string' },
    'relay-only': { type: 'boolean', default: false },
    direct: { type: 'boolean', default: false },
    runs: { type: 'string', default: '1' },
    host: { type: 'string', default: 'target/release/couchwarp-host' },
    'max-height': { type: 'string', default: '720' },
    headless: { type: 'boolean', default: false },
    fullscreen: { type: 'boolean', default: false },
  },
})
if (!options.token) {
  console.error('A session token is needed: --token <session>')
  process.exit(2)
}

const PATTERN_TITLE = 'Couchwarp bench pattern'
const TEST_TIMEOUT_MS = 120_000

/** A window that changes every frame, so the host always has a picture to send. */
const PATTERN = `<!doctype html><title>${PATTERN_TITLE}</title>
<style>html,body{margin:0;height:100%;background:#111}canvas{width:100%;height:100%}</style>
<canvas></canvas><script>
const canvas = document.querySelector('canvas'), context = canvas.getContext('2d')
function draw(now) {
  canvas.width = innerWidth; canvas.height = innerHeight
  const x = (now / 4) % canvas.width
  context.fillStyle = 'hsl(' + (now / 20) % 360 + ' 60% 40%)'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#f4eee4'
  context.fillRect(x, 0, 80, canvas.height)
  context.font = '64px monospace'
  context.fillText(Math.round(now), 40, 100)
  requestAnimationFrame(draw)
}
requestAnimationFrame(draw)
</script>`

const pattern = await chromium.launch({ headless: false, args: ['--window-size=1280,720'] })
const patternPage = await pattern.newPage({ viewport: { width: 1280, height: 720 } })
await patternPage.setContent(PATTERN)

const host = startHost()
const guest = await chromium.launch({
  headless: options.headless,
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    // The guest's window over the whole screen, as a player in full screen.
    ...(options.fullscreen ? ['--start-fullscreen'] : []),
  ],
})
const reports = []
try {
  const code = await host.code
  for (let run = 0; run < Number(options.runs); run++) {
    reports.push(await runTest(code))
    console.error(`run ${run + 1}: median ${reports.at(-1).latency?.median} ms`)
  }
} finally {
  host.process.kill('SIGINT')
  await guest.close()
  await pattern.close()
}
console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2))

function startHost() {
  const args = [
    '--window',
    PATTERN_TITLE,
    '--server',
    options.site,
    '--let-everyone-in',
    '--max-height',
    options['max-height'],
  ]
  if (options['relay-only']) args.push('--relay-only')
  if (options.direct) args.push('--direct')
  const process = spawn(options.host, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  const code = new Promise((resolve, reject) => {
    let output = ''
    process.stdout.on('data', (chunk) => {
      output += chunk
      const match = output.match(/Room code: (\w+)/)
      if (match) resolve(match[1])
    })
    process.on('exit', (status) => reject(new Error(`the host stopped (${status})`)))
  })
  return { process, code }
}

async function runTest(code) {
  const site = new URL(options.site)
  const context = await guest.newContext({
    locale: 'en-US',
    // In full screen, the page takes the window's size.
    viewport: options.fullscreen ? null : { width: 1280, height: 720 },
  })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.origin })
  await context.addCookies([
    {
      name: 'cw_session',
      value: options.token,
      url: site.origin,
      secure: site.protocol === 'https:',
    },
  ])
  const page = await context.newPage()
  try {
    await page.goto(`${site.origin}/${code}`)
    await page.getByLabel('Your name').fill('Bench')
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await page.locator('video').evaluate(
      (video) =>
        new Promise((resolve) => {
          video.requestVideoFrameCallback(() => resolve())
        }),
      undefined,
      { timeout: 30_000 },
    )
    await page.getByRole('button', { name: /Game menu/ }).click()
    await page.getByRole('button', { name: 'Start the test' }).click()
    await page.getByRole('button', { name: 'Copy the report' }).click({ timeout: TEST_TIMEOUT_MS })
    return JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
  } finally {
    await context.close()
  }
}
