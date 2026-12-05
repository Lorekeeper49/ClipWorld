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

// What differs on a Mac: how shortcuts and key names read, and where transcription can run.
import { afterEach, describe, expect, it } from 'vitest'
import { macKeyNames, setMacKeys, t } from '@shared/i18n'
import { showKeys } from '@shared/keys'
import { speechSupportedOn } from '@shared/speech'

describe('shortcut labels', () => {
  it('stay as they are on Windows and Linux', () => {
    expect(showKeys('Ctrl+Shift+E', false)).toBe('Ctrl+Shift+E')
  })
  it('use the Mac symbols, in the Mac order', () => {
    expect(showKeys('Ctrl+S', true)).toBe('⌘S')
    expect(showKeys('Ctrl+Shift+E', true)).toBe('⇧⌘E')
    expect(showKeys('Ctrl+Alt+Shift+K', true)).toBe('⌥⇧⌘K')
    expect(showKeys('Ctrl+=', true)).toBe('⌘=')
    expect(showKeys('Ctrl+-', true)).toBe('⌘-')
    expect(showKeys('Shift+Left', true)).toBe('⇧←')
    expect(showKeys('Backspace', true)).toBe('⌫')
    expect(showKeys('Space', true)).toBe('Space')
    expect(showKeys('', true)).toBe('')
  })
})

describe('key names in messages', () => {
  afterEach(() => setMacKeys(false))
  it('name Command and Option on a Mac', () => {
    expect(macKeyNames('Alt+drag to trim · Ctrl+drag to loop')).toBe('⌥+drag to trim · ⌘+drag to loop')
    expect(macKeyNames('(Ctrl+Z removes it)')).toBe('(⌘Z removes it)')
    expect(macKeyNames('Timeline zoom (Ctrl+wheel)')).toBe('Timeline zoom (⌘+wheel)')
    expect(macKeyNames('hold Ctrl and drag')).toBe('hold ⌘ and drag')
    expect(macKeyNames('Alternative Controls')).toBe('Alternative Controls')
  })
  it('apply to every message on a Mac only', () => {
    expect(t('timeline.zoom')).toContain('Ctrl')
    setMacKeys(true)
    expect(t('timeline.zoom')).toContain('⌘')
  })
})

describe('transcription', () => {
  it('runs everywhere but on Intel Macs', () => {
    expect(speechSupportedOn('darwin', 'arm64')).toBe(true)
    expect(speechSupportedOn('darwin', 'x64')).toBe(false)
    expect(speechSupportedOn('win32', 'x64')).toBe(true)
    expect(speechSupportedOn('linux', 'arm64')).toBe(true)
  })
})
