import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { desktop, type InstalledGame } from '../lib/desktop'
import { useKnownGame } from '../lib/games'
import { GameCover } from './GameCover'

/** A row, not a catalogue: the most recently played ones. */
const SHOWN = 8

/** The games installed through Steam and Epic, to start one and share it at once. */
export function InstalledGames({
  launching,
  onLaunch,
}: {
  /** The game being started, while the page waits for its window. */
  launching: string | null
  onLaunch(game: InstalledGame): void
}) {
  const [games, setGames] = useState<InstalledGame[] | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => {
    desktop
      .installedGames()
      .then(setGames)
      // Apps before 0.3.0 cannot list games: the window list alone is shown.
      .catch(() => setGames([]))
  }, [])
  if (!games || games.length === 0) return null
  const shown = all ? games : games.slice(0, SHOWN)
  return (
    <section className="section" aria-labelledby="installed-games">
      <div className="section__head">
        <h2 id="installed-games" className="section__title">
          {t.host.gamesTitle}
        </h2>
        {games.length > SHOWN && (
          <button type="button" className="link-button" onClick={() => setAll(!all)}>
            {all ? t.host.gamesFewer : t.common.seeAll}
          </button>
        )}
      </div>
      <p className="muted">{t.host.gamesLead}</p>
      <ul className="installed">
        {shown.map((game) => (
          <li key={game.id} className="installed__game">
            <InstalledCover name={game.name} />
            <span className="installed__name">{game.name}</span>
            <span className="installed__store">{t.host.stores[game.store]}</span>
            <button
              type="button"
              className="button button--secondary button--small"
              disabled={launching !== null}
              onClick={() => onLaunch(game)}
            >
              {launching === game.id ? t.host.gameStarting : t.host.gameStart}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The game's picture, found by its name like any shared game: the store keeps newer
 * games' pictures at addresses the app id alone cannot build.
 */
function InstalledCover({ name }: { name: string }) {
  const known = useKnownGame(name)
  return <GameCover sources={[known?.header]} className="installed__cover" />
}
