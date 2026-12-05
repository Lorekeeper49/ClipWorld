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

// Languages: the ISO 639-2 codes subtitle tracks are stored with, their short codes, and which of them the
// speech model can hear (transcription) and the translation model can translate between.

/**
 * Short code (as the models name it), ISO 639-2 code, and what each model can do with it:
 * h = the speech model hears it, t = the translation model translates to and from it.
 */
const TABLE = `
en eng ht|zh zho ht|de deu ht|es spa ht|ru rus ht|ko kor ht|fr fra ht|ja jpn ht|pt por ht|tr tur ht|pl pol ht|
ca cat ht|nl nld ht|ar ara ht|sv swe ht|it ita ht|id ind ht|hi hin ht|fi fin ht|vi vie ht|he heb ht|uk ukr ht|
el ell ht|ms msa ht|cs ces ht|ro ron ht|da dan ht|hu hun ht|ta tam ht|no nor ht|th tha ht|ur urd ht|hr hrv ht|
bg bul ht|lt lit ht|la lat h|mi mri h|ml mal ht|cy cym ht|sk slk ht|te tel h|fa fas ht|lv lav ht|bn ben ht|
sr srp ht|az aze ht|sl slv ht|kn kan ht|et est ht|mk mkd ht|br bre ht|eu eus h|is isl ht|hy hye ht|ne nep ht|
mn mon ht|bs bos ht|kk kaz ht|sq sqi ht|sw swa ht|gl glg ht|mr mar ht|pa pan ht|si sin ht|km khm ht|sn sna h|
yo yor ht|so som ht|af afr ht|oc oci ht|ka kat ht|be bel ht|tg tgk h|sd snd ht|gu guj ht|am amh ht|yi yid ht|
lo lao ht|uz uzb ht|fo fao h|ht hat ht|ps pus ht|tk tuk h|nn nno h|mt mlt h|sa san h|lb ltz ht|my mya ht|
bo bod h|tl tgl ht|mg mlg ht|as asm h|tt tat h|haw haw h|ln lin ht|ha hau ht|ba bak ht|jv jav ht|su sun ht|
ast ast t|ceb ceb t|ff ful t|fy fry t|ga gle t|gd gla t|ig ibo t|ilo ilo t|lg lug t|ns nso t|or ori t|ss ssw t|
tn tsn t|wo wol t|xh xho t|zu zul t`

export interface Language {
  /** ISO 639-2 code, as subtitle tracks store it. */
  iso: string
  /** Short code: ISO 639-1 where there is one. */
  code: string
  /** The speech model can hear it. */
  hear: boolean
  /** The translation model can translate to and from it. */
  translate: boolean
}

export const LANGUAGE_TABLE: Language[] = TABLE.split('|').map((row) => {
  const [code, iso, can] = row.trim().split(' ')
  return { code, iso, hear: can.includes('h'), translate: can.includes('t') }
})

const BY_ISO = new Map(LANGUAGE_TABLE.map((l) => [l.iso, l]))
const BY_CODE = new Map(LANGUAGE_TABLE.map((l) => [l.code, l]))
/** ISO 639-2 bibliographic codes some files use, and their usual codes. */
const ALIASES: Record<string, string> = {
  fre: 'fra', ger: 'deu', chi: 'zho', dut: 'nld', cze: 'ces', gre: 'ell', rum: 'ron', per: 'fas', may: 'msa', slo: 'slk',
  wel: 'cym', ice: 'isl', arm: 'hye', geo: 'kat', mac: 'mkd', alb: 'sqi', baq: 'eus', bur: 'mya', tib: 'bod', mao: 'mri',
  // Close relatives the models know by another code.
  nob: 'nor', cmn: 'zho', zsm: 'msa', pes: 'fas', jw: 'jav'
}

/** The language a stored code means (ISO 639-2 either form, or a short code), or undefined. */
export function languageOf(code: string | undefined | null): Language | undefined {
  if (!code) return undefined
  const c = code.toLowerCase()
  return BY_ISO.get(ALIASES[c] ?? c) ?? BY_CODE.get(c) ?? BY_ISO.get(ALIASES[c] ?? '')
}

/** ISO 639-2 code for a short code (what the models report), or the code unchanged. */
export const isoForCode = (code: string): string => BY_CODE.get(code)?.iso ?? languageOf(code)?.iso ?? code
