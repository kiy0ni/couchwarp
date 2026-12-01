import { describe, expect, it } from 'vitest'
import type { WindowInfo } from './desktop'
import { gameWindow, looksLike } from './launch'

const window = (id: string, app: string, title: string): WindowInfo => ({ id, app, title })

describe('finding a launched game’s window', () => {
  it('recognises the game by its title or program, accents and signs aside', () => {
    expect(looksLike(window('1', 'Overcooked2', 'Overcooked! 2'), 'Overcooked! 2')).toBe(true)
    expect(looksLike(window('1', 'ReStory', 'ReStory'), 'ReStory: Chill Electronics Repairs')).toBe(
      false,
    )
    expect(looksLike(window('1', 'Pokémon', 'Pokemon Stadium'), 'Pokémon Stadium')).toBe(true)
  })

  it('skips windows that were already open, and the launcher', () => {
    const before = new Set(['old'])
    const windows = [
      window('old', 'Overcooked2', 'Overcooked! 2'),
      window('launcher', 'Steam', 'Steam'),
      window('game', 'Overcooked2', 'Overcooked! 2'),
    ]
    expect(gameWindow(windows, before, 'Overcooked! 2', false)?.id).toBe('game')
  })

  it('takes the largest new window only once the launch has settled', () => {
    const windows = [window('new', 'Unity', 'UnityWndClass')]
    expect(gameWindow(windows, new Set(), 'Gang Beasts', false)).toBeNull()
    expect(gameWindow(windows, new Set(), 'Gang Beasts', true)?.id).toBe('new')
  })
})
