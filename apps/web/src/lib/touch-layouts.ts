/**
 * The touch controller's layouts: ready-made ones for the usual kinds of games, and what
 * each player changed in them (moved, resized, opacity). Positions are fractions of the
 * screen, measured to the centre of the control, so a layout fits any phone.
 */

import { Button } from '@couchwarp/protocol'

export const TOUCH_PRESETS = ['modern', 'retro', 'fighting', 'racing'] as const
export type TouchPreset = (typeof TOUCH_PRESETS)[number]

export type Trigger = 'leftTrigger' | 'rightTrigger'

/** A control on the screen. `dpad` is one cross, read by where the thumb is on it. */
export interface TouchControl {
  id: string
  label: string
  kind: 'button' | 'trigger' | 'dpad' | 'menu'
  button?: number
  trigger?: Trigger
  x: number
  y: number
  /** Times the base size (`--touch-size`). */
  size: number
}

export interface TouchLayout {
  /** Whether the left part of the screen is a stick that appears under the thumb. */
  stick: boolean
  controls: TouchControl[]
  /** 0.2 to 1: how much of the game shows through. */
  opacity: number
}

/** What a player changed in one preset. */
export interface TouchCustom {
  moved: Record<string, { x: number; y: number; size: number }>
  opacity: number
}

export const DEFAULT_OPACITY = 0.8
export const MIN_SIZE = 0.6
export const MAX_SIZE = 2
const MIN_OPACITY = 0.2

const face = (x: number, y: number, size = 1): TouchControl[] => [
  { id: 'a', label: 'A', kind: 'button', button: Button.a, x, y: y + 0.11, size },
  { id: 'b', label: 'B', kind: 'button', button: Button.b, x: x + 0.065, y, size },
  { id: 'x', label: 'X', kind: 'button', button: Button.x, x: x - 0.065, y, size },
  { id: 'y', label: 'Y', kind: 'button', button: Button.y, x, y: y - 0.11, size },
]
const shoulders: TouchControl[] = [
  { id: 'lb', label: 'LB', kind: 'button', button: Button.leftBumper, x: 0.07, y: 0.3, size: 0.9 },
  { id: 'lt', label: 'LT', kind: 'trigger', trigger: 'leftTrigger', x: 0.07, y: 0.16, size: 0.9 },
  { id: 'rb', label: 'RB', kind: 'button', button: Button.rightBumper, x: 0.93, y: 0.3, size: 0.9 },
  { id: 'rt', label: 'RT', kind: 'trigger', trigger: 'rightTrigger', x: 0.93, y: 0.16, size: 0.9 },
]
const menu: TouchControl[] = [
  { id: 'back', label: 'Select', kind: 'menu', button: Button.back, x: 0.44, y: 0.9, size: 1 },
  { id: 'start', label: 'Start', kind: 'menu', button: Button.start, x: 0.56, y: 0.9, size: 1 },
]

export const PRESETS: Record<TouchPreset, Omit<TouchLayout, 'opacity'>> = {
  /** Every button of a modern controller, the stick under the left thumb. */
  modern: { stick: true, controls: [...face(0.85, 0.66), ...shoulders, ...menu] },
  /** A cross and two buttons, as on older consoles and in most indie platformers. */
  retro: {
    stick: false,
    controls: [
      { id: 'dpad', label: '', kind: 'dpad', x: 0.15, y: 0.68, size: 1.6 },
      { id: 'b', label: 'B', kind: 'button', button: Button.b, x: 0.8, y: 0.74, size: 1.3 },
      { id: 'a', label: 'A', kind: 'button', button: Button.a, x: 0.9, y: 0.62, size: 1.3 },
      ...menu,
    ],
  },
  /** Six attack buttons in two rows, as fighting games use them. */
  fighting: {
    stick: true,
    controls: [
      { id: 'x', label: 'X', kind: 'button', button: Button.x, x: 0.72, y: 0.56, size: 1 },
      { id: 'y', label: 'Y', kind: 'button', button: Button.y, x: 0.81, y: 0.52, size: 1 },
      {
        id: 'rb',
        label: 'RB',
        kind: 'button',
        button: Button.rightBumper,
        x: 0.9,
        y: 0.52,
        size: 1,
      },
      { id: 'a', label: 'A', kind: 'button', button: Button.a, x: 0.72, y: 0.76, size: 1 },
      { id: 'b', label: 'B', kind: 'button', button: Button.b, x: 0.81, y: 0.72, size: 1 },
      { id: 'rt', label: 'RT', kind: 'trigger', trigger: 'rightTrigger', x: 0.9, y: 0.72, size: 1 },
      { id: 'start', label: 'Start', kind: 'menu', button: Button.start, x: 0.5, y: 0.9, size: 1 },
    ],
  },
  /** Steering with the stick, big pedals under the right thumb. */
  racing: {
    stick: true,
    controls: [
      {
        id: 'rt',
        label: 'RT',
        kind: 'trigger',
        trigger: 'rightTrigger',
        x: 0.88,
        y: 0.66,
        size: 1.8,
      },
      {
        id: 'lt',
        label: 'LT',
        kind: 'trigger',
        trigger: 'leftTrigger',
        x: 0.72,
        y: 0.74,
        size: 1.4,
      },
      { id: 'a', label: 'A', kind: 'button', button: Button.a, x: 0.9, y: 0.36, size: 1 },
      { id: 'b', label: 'B', kind: 'button', button: Button.b, x: 0.8, y: 0.3, size: 1 },
      ...menu,
    ],
  },
}

/** A preset with the player's changes applied, each kept within the screen and limits. */
export function layoutOf(preset: TouchPreset, custom: TouchCustom | undefined): TouchLayout {
  const base = PRESETS[preset]
  return {
    stick: base.stick,
    opacity: clamp(custom?.opacity ?? DEFAULT_OPACITY, MIN_OPACITY, 1),
    controls: base.controls.map((control) => {
      const moved = custom?.moved[control.id]
      return moved
        ? {
            ...control,
            x: clamp(moved.x, 0, 1),
            y: clamp(moved.y, 0, 1),
            size: clamp(moved.size, MIN_SIZE, MAX_SIZE),
          }
        : control
    }),
  }
}

/** The cross's buttons for a thumb at (`dx`, `dy`) from its centre, `radius` its half width. */
export function dpadButtons(dx: number, dy: number, radius: number): number {
  // The centre is dead, so a resting thumb presses nothing.
  if (Math.hypot(dx, dy) < radius * 0.25) return 0
  const angle = Math.atan2(dy, dx)
  const eighth = Math.PI / 8
  let buttons = 0
  if (Math.abs(angle) < 3 * eighth) buttons |= Button.dpadRight
  if (Math.abs(angle) > 5 * eighth) buttons |= Button.dpadLeft
  if (angle > eighth && angle < 7 * eighth) buttons |= Button.dpadDown
  if (angle < -eighth && angle > -7 * eighth) buttons |= Button.dpadUp
  return buttons
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
