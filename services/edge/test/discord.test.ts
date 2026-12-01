import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { roomMessage, signedByDiscord } from '../src/discord'
import { SITE, signIn } from './helpers'

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function signed(body: string, timestamp = '1764590000') {
  const keys = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const publicKey = hex((await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer)
  const signature = hex(
    await crypto.subtle.sign(
      { name: 'Ed25519' },
      keys.privateKey,
      new TextEncoder().encode(timestamp + body),
    ),
  )
  const request = new Request(`${SITE}/api/discord/interactions`, {
    method: 'POST',
    headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp },
    body,
  })
  return { request, publicKey }
}

describe('Discord commands', () => {
  it('trust only what Discord signed, body and timestamp together', async () => {
    const body = '{"type":1}'
    const { request, publicKey } = await signed(body)
    const bytes = new TextEncoder().encode(body)
    expect(await signedByDiscord(request, bytes, publicKey)).toBe(true)
    expect(await signedByDiscord(request, new TextEncoder().encode('{"type":2}'), publicKey)).toBe(
      false,
    )
    const other = await signed(body)
    expect(await signedByDiscord(request, bytes, other.publicKey)).toBe(false)
  })

  it('refuse unsigned requests', async () => {
    const response = await exports.default.fetch(`${SITE}/api/discord/interactions`, {
      method: 'POST',
      body: '{"type":1}',
    })
    expect([401, 404]).toContain(response.status)
  })

  it('show a game with its cover and a button to join', () => {
    const message = roomMessage(
      {
        title: 'Soirée',
        game: 'Overcooked! 2',
        header: 'https://cdn.example/h.jpg',
        hostName: 'Kiyo',
        players: 2,
        maxPlayers: 4,
        spectators: 0,
      },
      'K7M2QX',
      'https://site.test',
      'fr',
    )
    expect(message.embeds[0]).toMatchObject({
      title: 'Soirée',
      url: 'https://site.test/K7M2QX',
      description: 'Overcooked! 2 · 2/4 joueurs · `K7M2QX`',
      author: { name: 'Hébergée par Kiyo' },
    })
    expect(message.components[0]?.components[0]).toMatchObject({
      label: 'Rejoindre',
      url: 'https://site.test/K7M2QX',
    })
  })
})

describe('announcing on Discord', () => {
  it('takes only Discord webhooks, from someone signed in', async () => {
    const post = (body: unknown, token?: string) =>
      exports.default.fetch(`${SITE}/api/discord/announce`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      })
    const webhook = 'https://discord.com/api/webhooks/123456789012/abcdefghijklmnopqrstuvwxyz'
    expect((await post({ webhook, code: 'K7M2QX' })).status).toBe(401)
    const token = await signIn('user-5', 'Host')
    expect((await post({ webhook: 'https://evil.test/hook', code: 'K7M2QX' }, token)).status).toBe(
      400,
    )
    expect((await post({ webhook, code: 'ZZZZZZ' }, token)).status).toBe(404)
  })
})
