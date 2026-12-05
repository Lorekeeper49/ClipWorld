/*
 * Copyright (C) 2026 Lorekeeper49
 *
 * This file is part of ClipWorld.
 *
 * ClipWorld is free software: you can redistribute it and/or modify it under the terms of the GNU
 * General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * ClipWorld is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
 * even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
 * General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with ClipWorld. If not,
 * see <https://www.gnu.org/licenses/>.
 */

// How keyboard shortcuts read on each system. Pure: no DOM, no Node.

/** On a Mac, Ctrl in a shortcut means the Command key (either works), and labels use the Mac's symbols. */
export const IS_MAC = typeof navigator !== 'undefined' && typeof navigator.platform === 'string' && /Mac/i.test(navigator.platform)

const MAC_KEYS: Record<string, string> = {
  Ctrl: '⌘', Alt: '⌥', Shift: '⇧', Left: '←', Right: '→', Up: '↑', Down: '↓', Backspace: '⌫', Delete: '⌦', Enter: '↩', Escape: 'Esc'
}

/** A shortcut as the user reads it: "Ctrl+Shift+E" on Windows and Linux, "⇧⌘E" on a Mac. */
export function showKeys(accelerator: string, mac = IS_MAC): string {
  if (!mac || !accelerator) return accelerator
  const parts = accelerator.split('+').map((p, i, all) => (p === '' && i === all.length - 1 ? '+' : p)).filter(Boolean)
  const key = parts.pop() ?? ''
  // The order a Mac shows them in.
  const mods = ['Alt', 'Shift', 'Ctrl'].filter((m) => parts.includes(m)).map((m) => MAC_KEYS[m])
  return mods.join('') + (MAC_KEYS[key] ?? key)
}
