import type { HostCommand, RoomState } from '@couchwarp/protocol'
import { useState } from 'react'
import { t } from '../i18n'
import { PlayerBadge } from './PlayerBadge'

/**
 * Who plays which player, as the host reports it. A player moves by dragging their row
 * onto another, or with the list next to it (keyboard, touch screens); the two seats swap.
 */
export function Seats({
  room,
  onCommand,
}: {
  room: RoomState
  onCommand(command: HostCommand): void
}) {
  const [dragged, setDragged] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const slots = room.slots
  const count = Math.max(room.settings.maxPlayers, ...slots.map((seat) => seat.slot))
  const nameOf = (guestId: number) =>
    room.members.find((member) => member.id === guestId)?.name ?? '?'
  const swap = (from: number, to: number) => {
    if (from !== to) onCommand({ type: 'swap-slots', from, to })
  }

  return (
    <div className="stack">
      <h3 className="field__label">{t.seats.title}</h3>
      <p className="menu__note">{t.seats.lead}</p>
      <ol className="seats">
        {Array.from({ length: count }, (_, index) => index + 1).map((slot) => {
          const seat = slots.find((taken) => taken.slot === slot)
          const name = seat ? nameOf(seat.guestId) : null
          return (
            <li
              key={slot}
              className="seat"
              draggable={seat !== undefined}
              data-over={over === slot || undefined}
              onDragStart={(event) => {
                setDragged(slot)
                event.dataTransfer.effectAllowed = 'move'
              }}
              onDragEnd={() => {
                setDragged(null)
                setOver(null)
              }}
              onDragOver={(event) => {
                if (dragged === null) return
                event.preventDefault()
                setOver(slot)
              }}
              onDragLeave={() => setOver((current) => (current === slot ? null : current))}
              onDrop={(event) => {
                event.preventDefault()
                if (dragged !== null) swap(dragged, slot)
                setDragged(null)
                setOver(null)
              }}
            >
              <PlayerBadge slot={slot} />
              <span className="seat__name" data-empty={name === null || undefined}>
                {name === null
                  ? t.seats.free
                  : seat && seat.pad > 0
                    ? t.seats.withPad(name, seat.pad + 1)
                    : name}
              </span>
              {seat && (
                <select
                  className="input"
                  aria-label={t.seats.moveLabel(name ?? '')}
                  value={slot}
                  onChange={(event) => swap(slot, Number(event.target.value))}
                >
                  {Array.from({ length: count }, (_, other) => other + 1).map((target) => (
                    <option key={target} value={target}>
                      {t.play.player(target)}
                    </option>
                  ))}
                </select>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
