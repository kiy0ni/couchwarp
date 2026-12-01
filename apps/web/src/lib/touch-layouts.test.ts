import { Button } from '@couchwarp/protocol'
import { describe, expect, it } from 'vitest'
import { DEFAULT_OPACITY, dpadButtons, layoutOf, PRESETS, TOUCH_PRESETS } from './touch-layouts'

describe('touch layouts', () => {
  it('keep every control of every preset on the screen, with distinct ids', () => {
    for (const preset of TOUCH_PRESETS) {
      const ids = PRESETS[preset].controls.map((control) => control.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const control of PRESETS[preset].controls) {
        expect(control.x).toBeGreaterThanOrEqual(0)
        expect(control.x).toBeLessThanOrEqual(1)
        expect(control.y).toBeGreaterThanOrEqual(0)
        expect(control.y).toBeLessThanOrEqual(1)
      }
    }
  })

  it('apply what the player moved, within the screen and the size limits', () => {
    const layout = layoutOf('retro', {
      moved: { a: { x: 1.4, y: 0.5, size: 9 } },
      opacity: 0.05,
    })
    expect(layout.controls.find((control) => control.id === 'a')).toMatchObject({
      x: 1,
      y: 0.5,
      size: 2,
    })
    expect(layout.opacity).toBe(0.2)
    expect(layoutOf('modern', undefined).opacity).toBe(DEFAULT_OPACITY)
  })

  it('read the cross by where the thumb is, diagonals included', () => {
    expect(dpadButtons(0, 0, 50)).toBe(0)
    expect(dpadButtons(40, 0, 50)).toBe(Button.dpadRight)
    expect(dpadButtons(0, -40, 50)).toBe(Button.dpadUp)
    expect(dpadButtons(-30, 30, 50)).toBe(Button.dpadLeft | Button.dpadDown)
  })
})
