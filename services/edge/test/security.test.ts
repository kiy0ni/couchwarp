import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { parseErrorReport, withoutSecrets } from '../src/errors'
import { connect, joined, openRoom, SITE, signIn } from './helpers'

function get(path: string, address: string, headers: Record<string, string> = {}) {
  return exports.default.fetch(`${SITE}${path}`, {
    headers: { 'CF-Connecting-IP': address, ...headers },
  })
}

function sendError(body: unknown, address = '198.51.100.40') {
  return exports.default.fetch(`${SITE}/api/errors`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'CF-Connecting-IP': address, 'Content-Type': 'application/json' },
  })
}

/** Characters of the room code alphabet, for codes no room uses. */
const MISSING = 'ZYXWVT'

const ERROR = {
  source: 'web',
  message: 'TypeError: x is undefined',
  stack: 'at Play (https://couchwarp.test/assets/index.js:10:5)',
  page: '/rooms',
  version: '0.2.7',
  platform: 'MacIntel',
}

describe('the API', () => {
  it('answers with headers that keep its JSON from running as a page', async () => {
    const response = await get('/api/config', '198.51.100.30')
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })
})

describe('guessing codes', () => {
  it('stops answering a network that keeps trying codes that lead nowhere', async () => {
    const { code } = await openRoom()
    const address = '198.51.100.31'
    expect(await (await get(`/api/rooms/${code}`, address)).json()).toMatchObject({ open: true })
    for (let i = 0; i < 30; i++) {
      const miss = await get(
        `/api/rooms/ZZZZ${MISSING[i % 6]}${MISSING[Math.floor(i / 6)]}`,
        address,
      )
      expect(miss.status).toBe(200)
    }
    const locked = await get(`/api/rooms/${code}`, address)
    expect(locked.status).toBe(429)
    expect((await get(`/api/rooms/${code}`, '198.51.100.32')).status).toBe(200)
  })
})

describe('opening rooms', () => {
  it('lets one network open 30 rooms an hour', async () => {
    const headers = { 'CF-Connecting-IP': '198.51.100.33' }
    for (let i = 0; i < 30; i++) {
      const host = await connect('/api/host', headers)
      await host.next('room-created')
      host.socket.close()
    }
    const response = await exports.default.fetch(`${SITE}/api/host`, {
      headers: { Upgrade: 'websocket', ...headers },
    })
    expect(response.status).toBe(429)
  })
})

describe('a flooding guest', () => {
  it('is cut off after too many commands', async () => {
    const { code } = await openRoom()
    const { guest } = await joined(code, 'Spam')
    for (let i = 0; i < 41; i++) guest.send({ type: 'raise-hand', raised: i % 2 === 0 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(guest.closeCode).toBe(1008)
  })
})

describe('error reports', () => {
  it('groups the same error and shows it to admins only', async () => {
    expect((await sendError(ERROR)).status).toBe(204)
    expect(
      (await sendError({ ...ERROR, stack: ERROR.stack.replace(':10:5', ':12:9') })).status,
    ).toBe(204)
    const admin = await signIn('admin-1', 'Modo')
    const list = await get('/api/admin/errors', '198.51.100.41', {
      Authorization: `Bearer ${admin}`,
    })
    const { errors } = await list.json<{ errors: { message: string; count: number }[] }>()
    expect(errors.find((error) => error.message === ERROR.message)?.count).toBe(2)

    const someone = await signIn('user-9', 'Someone')
    const refused = await get('/api/admin/errors', '198.51.100.41', {
      Authorization: `Bearer ${someone}`,
    })
    expect(refused.status).toBe(403)
  })

  it('refuses a report that is not one, and a page in a loop', async () => {
    expect((await sendError({ ...ERROR, source: 'nope' })).status).toBe(400)
    const address = '198.51.100.42'
    for (let i = 0; i < 30; i++) await sendError({ ...ERROR, message: `loop ${i}` }, address)
    expect((await sendError(ERROR, address)).status).toBe(429)
  })

  it('never keeps a query or a fragment, where keys and tokens live', () => {
    expect(withoutSecrets('at https://site.test/ABC123/console#key=secret:1:2')).toBe(
      'at https://site.test/ABC123/console',
    )
    expect(withoutSecrets('GET https://site.test/reset?token=abc failed')).toBe(
      'GET https://site.test/reset failed',
    )
    expect(parseErrorReport({ ...ERROR, page: '/ABC123/console#key=1' })?.page).toBe(
      '/ABC123/console',
    )
  })
})
