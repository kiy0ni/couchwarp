import { describe, expect, it } from 'vitest'
import { FloodGate } from '../src/flood'

describe('FloodGate', () => {
  it('lets a sender send up to the limit, then refuses until the window ends', () => {
    const gate = new FloodGate(3, 1000)
    expect([0, 10, 20].map((at) => gate.admit('a', at))).toEqual([true, true, true])
    expect(gate.admit('a', 30)).toBe(false)
    expect(gate.admit('a', 999)).toBe(false)
    expect(gate.admit('a', 1000)).toBe(true)
  })

  it('counts each sender apart', () => {
    const gate = new FloodGate(1, 1000)
    expect(gate.admit('a', 0)).toBe(true)
    expect(gate.admit('b', 0)).toBe(true)
    expect(gate.admit('a', 1)).toBe(false)
  })

  it('starts a forgotten sender from zero', () => {
    const gate = new FloodGate(1, 1000)
    gate.admit('a', 0)
    gate.forget('a')
    expect(gate.admit('a', 1)).toBe(true)
  })
})
