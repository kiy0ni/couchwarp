import { t } from '../i18n'
import { desktop } from '../lib/desktop'

/**
 * The host's panic button, also on Ctrl+Alt+P in the app (`panic.rs`): the picture guests
 * see freezes and every input lets go, until the host resumes.
 */
export function HaltButton({ halted, small = false }: { halted: boolean; small?: boolean }) {
  return (
    <button
      type="button"
      className={`button ${halted ? '' : 'button--secondary'} ${small ? 'button--small' : ''}`}
      title={t.host.haltShortcut}
      onClick={() => desktop.setHalted(!halted).catch(console.error)}
    >
      {halted ? t.host.resume : t.host.halt}
    </button>
  )
}

/** What the host sees while the game is paused. */
export function HaltedNotice() {
  return (
    <p className="notice" data-tone="warning" role="status">
      {t.host.halted}
    </p>
  )
}
