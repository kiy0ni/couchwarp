/**
 * After the app starts a game from its store: which window is the game's. Stores open a
 * launcher or a splash first, so a new window whose title or program names the game wins;
 * failing that, the largest new window, once it has been there a while.
 */

import type { WindowInfo } from './desktop'

/** Lower case, letters and digits only, single spaces. */
function simple(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Whether `window` looks like the game called `name`. */
export function looksLike(window: WindowInfo, name: string): boolean {
  const game = simple(name)
  if (!game) return false
  const words = game.split(' ').filter((word) => word.length > 2)
  const said = `${simple(window.title)} ${simple(window.app)}`
  return said.includes(game) || (words.length > 0 && words.every((word) => said.includes(word)))
}

/**
 * The game's window among `windows` (largest first, as the app lists them), ignoring those
 * open before the launch. `settled`: enough time went by to take any new window.
 */
export function gameWindow(
  windows: readonly WindowInfo[],
  before: ReadonlySet<string>,
  name: string,
  settled: boolean,
): WindowInfo | null {
  const fresh = windows.filter((window) => !before.has(window.id))
  return fresh.find((window) => looksLike(window, name)) ?? (settled ? (fresh[0] ?? null) : null)
}
