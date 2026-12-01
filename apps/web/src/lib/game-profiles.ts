/**
 * Game profiles: what a host chose last time for a game (seats, who comes in, the relay,
 * the latency limit, picture quality), and the touch layout a guest picked for it. Kept
 * on this device, keyed by the game's name without case, accents or punctuation.
 */

import type { Admission, RoomSettings } from '@couchwarp/protocol'
import { type Preferences, preferences, setPreferences } from './preferences'
import type { TouchPreset } from './touch-layouts'

export interface HostProfile {
  title: string
  maxPlayers: number
  public: boolean
  turnMinutes: number | null
  fps: Preferences['hostFps']
  maxHeight: Preferences['hostMaxHeight']
  bitrateMbps: number
  /** From the room's settings during the last game; null until it ran once. */
  admission: Admission | null
  relayOnly: boolean | null
  pingLimitMs: number | null
}

/** The name as a key: "Overcooked! 2" and "overcooked 2" are the same game. */
export function gameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function hostProfile(game: string): HostProfile | null {
  const key = gameKey(game)
  return key ? (preferences().gameProfiles[key] ?? null) : null
}

/** Saves what changed for `game`, over what was known. */
export function rememberHostProfile(game: string, profile: Partial<HostProfile>): void {
  const key = gameKey(game)
  if (!key) return
  const known = preferences().gameProfiles
  const before = known[key]
  const merged = { ...before, ...profile } as HostProfile
  setPreferences({ gameProfiles: { ...known, [key]: merged } })
}

/** What the room's settings say that a profile keeps. */
export function fromRoomSettings(settings: RoomSettings): Partial<HostProfile> {
  return {
    maxPlayers: settings.maxPlayers,
    admission: settings.admission,
    relayOnly: settings.relayOnly,
    pingLimitMs: settings.pingLimitMs,
  }
}

export function touchPresetFor(game: string): TouchPreset | null {
  return preferences().touchPresetByGame[gameKey(game)] ?? null
}

export function rememberTouchPreset(game: string, preset: TouchPreset): void {
  const key = gameKey(game)
  if (!key) return
  setPreferences({ touchPresetByGame: { ...preferences().touchPresetByGame, [key]: preset } })
}
