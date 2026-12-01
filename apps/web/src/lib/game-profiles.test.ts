import { beforeEach, describe, expect, it } from 'vitest'
import {
  gameKey,
  hostProfile,
  rememberHostProfile,
  rememberTouchPreset,
  touchPresetFor,
} from './game-profiles'
import { DEFAULT_PREFERENCES, setPreferences } from './preferences'

describe('game profiles', () => {
  beforeEach(() => setPreferences(DEFAULT_PREFERENCES))

  it('know a game whatever its spelling', () => {
    expect(gameKey('Overcooked! 2')).toBe(gameKey('overcooked 2'))
    expect(gameKey('Pokémon Stadium')).toBe('pokemon stadium')
  })

  it('keep what changed, over what was known', () => {
    rememberHostProfile('Overcooked! 2', { maxPlayers: 4, fps: 60, admission: null })
    rememberHostProfile('overcooked 2', { admission: 'friends', pingLimitMs: 120 })
    expect(hostProfile('OVERCOOKED 2')).toMatchObject({
      maxPlayers: 4,
      fps: 60,
      admission: 'friends',
      pingLimitMs: 120,
    })
    expect(hostProfile('Gang Beasts')).toBeNull()
  })

  it('remember a guest’s touch layout per game', () => {
    rememberTouchPreset('Street Fighter 6', 'fighting')
    expect(touchPresetFor('street fighter 6')).toBe('fighting')
    expect(touchPresetFor('Mario Kart')).toBeNull()
  })
})
