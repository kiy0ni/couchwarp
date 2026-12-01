import { lang } from '../i18n'

/** A webhook made in a Discord server's channel settings; the server checks it again. */
export const DISCORD_WEBHOOK =
  /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/

export type AnnounceResult = 'sent' | 'webhook-gone' | 'too-many' | 'failed'

/** Posts the game in the channel of `webhook`, through the server (`discord.ts`). */
export async function announce(webhook: string, code: string): Promise<AnnounceResult> {
  const response = await fetch('/api/discord/announce', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ webhook, code, language: lang }),
  })
  if (response.ok) return 'sent'
  if (response.status === 429) return 'too-many'
  const body = (await response.json().catch(() => null)) as { error?: string } | null
  return body?.error === 'webhook-gone' || body?.error === 'invalid-webhook'
    ? 'webhook-gone'
    : 'failed'
}
