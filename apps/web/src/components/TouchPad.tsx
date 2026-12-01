import { type CSSProperties, type PointerEvent, type RefObject, useRef, useState } from 'react'
import { t } from '../i18n'
import type { PadState } from '../lib/pad-state'
import { setPreferences, usePreferences } from '../lib/preferences'
import {
  dpadButtons,
  layoutOf,
  MAX_SIZE,
  MIN_SIZE,
  TOUCH_PRESETS,
  type TouchControl,
  type TouchCustom,
  type TouchPreset,
} from '../lib/touch-layouts'
import { Select } from './SettingRow'

const STICK_RADIUS = 56
const AXIS_MAX = 32767
const TRIGGER_MAX = 255

interface Stick {
  pointer: number
  originX: number
  originY: number
  x: number
  y: number
}

/**
 * An on-screen controller for phones and tablets without a physical one, laid out by the
 * player's chosen preset (`touch-layouts.ts`). The stick appears where the thumb lands.
 * The current state is written to `state` for the input loop to send; nothing here talks
 * to the network. With `editing`, the controls move and resize instead of playing.
 */
export function TouchPad({
  state,
  editing = false,
  onDoneEditing,
}: {
  state: RefObject<PadState | null>
  editing?: boolean
  onDoneEditing?: (() => void) | undefined
}) {
  const preferences = usePreferences()
  const preset = preferences.touchPreset
  const layout = layoutOf(preset, preferences.touchCustom[preset])
  const [stick, setStick] = useState<Stick | null>(null)
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set())
  /** Buttons each held control presses: a cross presses up to two. */
  const held = useRef(new Map<string, number>())
  const stickRef = useRef<Stick | null>(null)

  function publish() {
    let buttons = 0
    const triggers = { leftTrigger: 0, rightTrigger: 0 }
    for (const control of layout.controls) {
      const bits = held.current.get(control.id)
      if (bits === undefined) continue
      buttons |= bits
      if (control.trigger) triggers[control.trigger] = TRIGGER_MAX
    }
    const current = stickRef.current
    const axis = (value: number) => Math.round((value / STICK_RADIUS) * AXIS_MAX)
    state.current = {
      buttons,
      leftStick: current ? [axis(current.x), axis(current.y)] : [0, 0],
      rightStick: [0, 0],
      ...triggers,
    }
    setPressed(new Set([...held.current].filter(([, bits]) => bits !== 0).map(([id]) => id)))
  }

  function moveStick(next: Stick | null) {
    stickRef.current = next
    setStick(next)
    publish()
  }

  function onStickDown(event: PointerEvent<HTMLDivElement>) {
    if (stickRef.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    moveStick({
      pointer: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      x: 0,
      y: 0,
    })
  }

  function onStickMove(event: PointerEvent<HTMLDivElement>) {
    const current = stickRef.current
    if (current?.pointer !== event.pointerId) return
    const dx = event.clientX - current.originX
    const dy = event.clientY - current.originY
    const scale = Math.min(1, STICK_RADIUS / (Math.hypot(dx, dy) || 1))
    moveStick({ ...current, x: dx * scale, y: dy * scale })
  }

  function onStickUp(event: PointerEvent<HTMLDivElement>) {
    if (stickRef.current?.pointer === event.pointerId) moveStick(null)
  }

  function hold(control: TouchControl, bits: number | null) {
    const before = held.current.get(control.id)
    if (bits === null) held.current.delete(control.id)
    else held.current.set(control.id, bits)
    if ((before ?? null) === bits) return
    if (bits && !before) navigator.vibrate?.(8)
    publish()
  }

  /** Buttons pressed by a thumb on `control`, wherever it is on it. */
  function bitsAt(control: TouchControl, event: PointerEvent<HTMLElement>): number {
    if (control.kind !== 'dpad') return control.button ?? 0
    const box = event.currentTarget.getBoundingClientRect()
    return dpadButtons(
      event.clientX - box.left - box.width / 2,
      event.clientY - box.top - box.height / 2,
      box.width / 2,
    )
  }

  return (
    <div
      className="touchpad"
      data-editing={editing || undefined}
      style={{ '--touch-opacity': layout.opacity } as CSSProperties}
    >
      {layout.stick && (
        <div
          className="touchpad__stick-zone"
          onPointerDown={editing ? undefined : onStickDown}
          onPointerMove={editing ? undefined : onStickMove}
          onPointerUp={editing ? undefined : onStickUp}
          onPointerCancel={editing ? undefined : onStickUp}
          aria-label={t.play.touchStick}
          role="presentation"
        >
          {editing && <span className="touchpad__zone-label">{t.touch.stickZone}</span>}
          {stick && (
            <span
              className="touchpad__stick"
              style={{ left: stick.originX, top: stick.originY }}
              aria-hidden="true"
            >
              <span
                className="touchpad__knob"
                style={{ transform: `translate(${stick.x}px, ${stick.y}px)` }}
              />
            </span>
          )}
        </div>
      )}
      {editing ? (
        <Editor
          preset={preset}
          controls={layout.controls}
          opacity={layout.opacity}
          onDone={onDoneEditing}
        />
      ) : (
        layout.controls.map((control) => (
          <button
            key={control.id}
            type="button"
            className="touchpad__button"
            data-kind={control.kind}
            data-pressed={pressed.has(control.id) || undefined}
            style={placement(control)}
            aria-label={control.kind === 'dpad' ? t.touch.dpad : control.label}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              hold(control, bitsAt(control, event))
            }}
            onPointerMove={(event) => {
              if (held.current.has(control.id) && control.kind === 'dpad') {
                hold(control, bitsAt(control, event))
              }
            }}
            onPointerUp={() => hold(control, null)}
            onPointerCancel={() => hold(control, null)}
            onContextMenu={(event) => event.preventDefault()}
          >
            {control.label}
          </button>
        ))
      )}
    </div>
  )
}

function placement(control: TouchControl): CSSProperties {
  return {
    left: `${control.x * 100}%`,
    top: `${control.y * 100}%`,
    '--size': control.size,
  } as CSSProperties
}

/**
 * Edit mode: drag a control to move it, pick one to resize it, choose another preset or
 * the opacity. Every change is saved at once, per preset.
 */
function Editor({
  preset,
  controls,
  opacity,
  onDone,
}: {
  preset: TouchPreset
  controls: TouchControl[]
  opacity: number
  onDone: (() => void) | undefined
}) {
  const preferences = usePreferences()
  const [selected, setSelected] = useState<string | null>(null)
  const drag = useRef<{ id: string; pointer: number } | null>(null)
  const custom: TouchCustom = preferences.touchCustom[preset] ?? { moved: {}, opacity }
  const chosen = controls.find((control) => control.id === selected)

  function save(next: TouchCustom) {
    setPreferences({ touchCustom: { ...preferences.touchCustom, [preset]: next } })
  }

  function place(control: TouchControl, change: Partial<Pick<TouchControl, 'x' | 'y' | 'size'>>) {
    const { x, y, size } = { ...control, ...change }
    save({ ...custom, moved: { ...custom.moved, [control.id]: { x, y, size } } })
  }

  function onMove(control: TouchControl, event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.id !== control.id || drag.current.pointer !== event.pointerId) return
    const area = event.currentTarget.parentElement?.getBoundingClientRect()
    if (!area) return
    place(control, {
      x: (event.clientX - area.left) / area.width,
      y: (event.clientY - area.top) / area.height,
    })
  }

  return (
    <>
      {controls.map((control) => (
        <button
          key={control.id}
          type="button"
          className="touchpad__button"
          data-kind={control.kind}
          data-selected={control.id === selected || undefined}
          style={placement(control)}
          aria-label={control.kind === 'dpad' ? t.touch.dpad : control.label}
          aria-pressed={control.id === selected}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { id: control.id, pointer: event.pointerId }
            setSelected(control.id)
          }}
          onPointerMove={(event) => onMove(control, event)}
          onPointerUp={() => {
            drag.current = null
          }}
        >
          {control.label}
        </button>
      ))}
      <fieldset className="touchpad__editor">
        <legend className="visually-hidden">{t.touch.editTitle}</legend>
        <div className="touchpad__editor-row">
          <label className="touchpad__slider" htmlFor="touch-preset">
            <span>{t.touch.preset}</span>
            <Select<TouchPreset>
              id="touch-preset"
              value={preset}
              options={TOUCH_PRESETS.map((name) => [name, t.touch.presets[name]])}
              onChange={(touchPreset) => {
                setSelected(null)
                setPreferences({ touchPreset })
              }}
            />
          </label>
          <div className="actions">
            <button
              type="button"
              className="button button--secondary button--small"
              onClick={() => {
                const { [preset]: _reset, ...others } = preferences.touchCustom
                setPreferences({ touchCustom: others })
              }}
            >
              {t.touch.reset}
            </button>
            <button type="button" className="button button--small" onClick={onDone}>
              {t.touch.done}
            </button>
          </div>
        </div>
        <div className="touchpad__editor-row">
          <label className="touchpad__slider">
            <span>
              {chosen
                ? t.touch.size(chosen.kind === 'dpad' ? t.touch.dpad : chosen.label)
                : t.touch.pickOne}
            </span>
            <input
              type="range"
              min={MIN_SIZE}
              max={MAX_SIZE}
              step={0.1}
              disabled={!chosen}
              value={chosen?.size ?? 1}
              onChange={(event) => chosen && place(chosen, { size: Number(event.target.value) })}
            />
          </label>
          <label className="touchpad__slider">
            <span>{t.touch.opacity}</span>
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              value={opacity}
              onChange={(event) => save({ ...custom, opacity: Number(event.target.value) })}
            />
          </label>
        </div>
        <p className="menu__note">{t.touch.editHelp}</p>
      </fieldset>
    </>
  )
}
