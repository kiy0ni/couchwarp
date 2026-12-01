import { describe, expect, it } from 'vitest'
import { roomPreview, siteWide } from '../src/pages'

const ROOM = {
  title: 'Soirée Overcooked',
  game: 'Overcooked! 2',
  header: 'https://cdn.example/header.jpg',
  hostName: 'Kiyo',
  players: 2,
  maxPlayers: 4,
}

describe('link previews', () => {
  it('show a game’s title, host, seats and cover', () => {
    expect(roomPreview(ROOM, 'https://site.test', 'K7M2QX')).toEqual({
      title: 'Soirée Overcooked, hosted by Kiyo',
      description:
        'Overcooked! 2 · 2/4 players · Code K7M2QX · Join from your browser, nothing to install.',
      image: 'https://cdn.example/header.jpg',
      url: 'https://site.test/K7M2QX',
    })
  })

  it('fall back to the generic cover, and to the site for other pages', () => {
    const preview = roomPreview(
      { ...ROOM, header: null, game: '', hostName: '' },
      'https://s',
      'K7M2QX',
    )
    expect(preview.image).toBe('https://s/covers/generic.jpg')
    expect(preview.title).toBe('Soirée Overcooked')
    expect(siteWide('https://s', '/rooms').url).toBe('https://s/rooms')
  })
})
