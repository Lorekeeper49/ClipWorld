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

// Automatic transcription and translation: languages, which clips make a recording, splitting what was
// heard into subtitles, and (when the models are downloaded) the real models on spoken English and Japanese.
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { LANGUAGE_TABLE, isoForCode, languageOf } from '@shared/languages'
import { defaultExportSettings } from '@shared/formats'
import { newProject } from '@shared/model'
import {
  MODEL_FILES, SPEECH_MODELS, TRANSLATION_MODEL, canTranslate, cleanChunks, cuesInRange, planSpeech, segmentsToCues, speechProject,
  speechUnits, splitSegment
} from '@shared/speech'
import { LANGUAGES, isoToBcp47 } from '@shared/subtitles'
import { placeMedia } from '@shared/timeline-ops'
import { runExport } from '../src/main/export'
import { ffmpeg, usableCapabilities } from '../src/main/ffmpeg'
import { probeMedia } from '../src/main/probe'
import { detectLanguage, readSamples, transcribe, translate } from '../src/main/speechEngine'
import { TMP, fixtures, setupFfmpeg } from './helpers'

const FIXTURES = join(__dirname, 'fixtures')
/** Models: CW_MODEL_DIR, else the ones ClipWorld itself downloaded. Tests that need them are skipped without. */
const MODELS = process.env.CW_MODEL_DIR || join(process.env.APPDATA ?? join(homedir(), '.config'), 'ClipWorld', 'models')
const has = (id: string) => MODEL_FILES.every((f) => existsSync(join(MODELS, id, f)))
const SPEECH = [SPEECH_MODELS.fast, SPEECH_MODELS.balanced].find((m) => has(m.id))?.id
const MT = has(TRANSLATION_MODEL.id)

describe('languages', () => {
  test('every language the models know has a stored code, a short code and a name', () => {
    expect(LANGUAGE_TABLE.filter((l) => l.hear)).toHaveLength(99)
    expect(LANGUAGE_TABLE.filter((l) => l.translate)).toHaveLength(100)
    expect(new Set(LANGUAGE_TABLE.map((l) => l.iso)).size).toBe(LANGUAGE_TABLE.length)
    for (const l of LANGUAGE_TABLE) expect(l.iso).toMatch(/^[a-z]{3}$/)
    expect(LANGUAGES[LANGUAGES.length - 1]).toBe('und')
    expect(new Set(LANGUAGES).size).toBe(LANGUAGES.length)
  })
  test('codes in either ISO 639-2 form, and short codes, find the same language', () => {
    expect(languageOf('jpn')?.code).toBe('ja')
    expect(languageOf('fre')?.code).toBe('fr')
    expect(languageOf('ger')?.iso).toBe('deu')
    expect(languageOf('ja')?.iso).toBe('jpn')
    expect(isoForCode('zh')).toBe('zho')
    expect(isoToBcp47('chi')).toBe('zh')
    expect(isoToBcp47('und')).toBe('und')
    expect(languageOf('xyz')).toBeUndefined()
  })
  test('what a language difference takes', () => {
    expect(planSpeech('ja', 'jpn')).toEqual({ kind: 'transcribe', spoken: 'ja' })
    expect(planSpeech('ja', 'und')).toEqual({ kind: 'transcribe', spoken: 'ja' })
    expect(planSpeech('ja', 'eng')).toEqual({ kind: 'toEnglish', spoken: 'ja' })
    expect(planSpeech('la', 'eng')).toEqual({ kind: 'toEnglish', spoken: 'la' })
    expect(planSpeech('en', 'fra')).toEqual({ kind: 'translate', spoken: 'en', to: 'fr' })
    // Hawaiian: heard, but not translated into; Latin: heard, but not translated from.
    expect(planSpeech('en', 'haw')).toEqual({ kind: 'unavailable', spoken: 'en', to: 'haw' })
    expect(planSpeech('la', 'fra')).toEqual({ kind: 'unavailable', spoken: 'la', to: 'fr' })
    expect(canTranslate('eng', 'jpn')).toBe(true)
    expect(canTranslate('eng', 'eng')).toBe(false)
    expect(canTranslate('und', 'jpn')).toBe(false)
    expect(canTranslate('eng', 'haw')).toBe(false)
  })
})

describe('what was heard becomes subtitles', () => {
  test('chunks are tidied: empty ones dropped, a missing end filled in', () => {
    const segs = cleanChunks([
      { timestamp: [0, 2], text: '  Hello   there. ' },
      { timestamp: [2, 2.5], text: ' ... ' },
      { timestamp: [3, null], text: 'Bye.' }
    ], 5)
    expect(segs).toEqual([{ start: 0, end: 2, text: 'Hello there.' }, { start: 3, end: 5, text: 'Bye.' }])
  })
  test('a long segment is split at sentences, sharing out its time', () => {
    const text = 'This is the first sentence of a long stretch of speech. And here is the second one, which goes on for a while.'
    const parts = splitSegment({ start: 10, end: 20, text })
    expect(parts.length).toBe(2)
    expect(parts[0].text).toBe('This is the first sentence of a long stretch of speech.')
    expect(parts[0].start).toBe(10)
    expect(parts[1].end).toBe(20)
    expect(parts[0].end).toBeCloseTo(parts[1].start)
    expect(parts[0].end).toBeGreaterThan(14)
    expect(parts[0].end).toBeLessThan(16)
  })
  test('short sentences stay together; text without spaces splits too', () => {
    expect(splitSegment({ start: 0, end: 3, text: 'Hi. Yes. OK.' })).toHaveLength(1)
    const ja = 'こんにちは。今日はとてもいい天気です。明日は雨が降るでしょう。'
    const parts = splitSegment({ start: 0, end: 8, text: ja })
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.map((p) => p.text).join('')).toBe(ja)
    const long = 'あ'.repeat(200)
    expect(splitSegment({ start: 0, end: 5, text: long }).every((p) => p.text.length <= 84)).toBe(true)
  })
  test('subtitles land where the recording is, mapped into the track, never overlapping', () => {
    const cues = segmentsToCues([{ start: 0, end: 2.5, text: 'One' }, { start: 2, end: 4, text: 'Two' }], 10, (t) => t - 5)
    expect(cues.map((c) => [c.start, c.end, c.text])).toEqual([[5, 7, 'One'], [7, 9, 'Two']])
    expect(cuesInRange(cues, 6.9, 8).map((c) => c.text)).toEqual(['One', 'Two'])
    expect(cuesInRange(cues, 9, 12)).toEqual([])
  })
})

describe('which clips are transcribed', () => {
  let src = ''
  beforeAll(async () => {
    setupFfmpeg()
    src = (await fixtures()).video
  })
  test('selected audio clips each, and a video through its linked audio', async () => {
    const p = newProject()
    const video = await probeMedia(src)
    p.media.push(video)
    placeMedia(p, video, 0)
    const v = p.clips.find((c) => c.type === 'video')!
    const audio = p.clips.filter((c) => c.type === 'audio')
    expect(audio.length).toBe(2)
    // The video: both of its audio tracks, as one recording.
    expect(speechUnits(p, [v.id])).toEqual([{ clipIds: audio.map((a) => a.id), start: 0, end: v.duration, name: v.name }])
    // One audio clip picked, plus the video: the picked clip alone, then the video's other track.
    const units = speechUnits(p, [audio[1].id, v.id])
    expect(units.map((u) => u.clipIds)).toEqual([[audio[1].id], [audio[0].id]])
    // Muted clips are heard anyway.
    audio[0].muted = true
    audio[0].volume = 0
    const mini = speechProject(p, units[1])
    expect(mini.clips).toHaveLength(1)
    expect(mini.clips[0].muted).toBe(false)
    expect(mini.clips[0].volume).toBe(1)
    expect(mini.subtitles).toEqual([])
  })
})

describe.skipIf(!SPEECH)('the speech model', () => {
  const samples: Record<string, Float32Array> = {}
  beforeAll(async () => {
    setupFfmpeg()
    mkdirSync(TMP, { recursive: true })
    for (const l of ['en', 'ja']) {
      const raw = join(TMP, `speech-${l}.f32`)
      await ffmpeg(['-y', '-v', 'error', '-i', join(FIXTURES, `speech-${l}.ogg`), '-ac', '1', '-ar', '16000', '-f', 'f32le', raw])
      samples[l] = readSamples(raw)
    }
  })
  test('tells English from Japanese', async () => {
    const en = await detectLanguage(samples.en, SPEECH!, MODELS)
    const ja = await detectLanguage(samples.ja, SPEECH!, MODELS)
    expect(en.language).toBe('en')
    expect(ja.language).toBe('ja')
    expect(ja.confidence).toBeGreaterThan(0.5)
  })
  test('writes down English with times', async () => {
    let last = 0
    const chunks = await transcribe(samples.en, SPEECH!, MODELS, { language: 'en', task: 'transcribe' }, (p) => {
      if (p.stage === 'transcribe' && p.fraction !== null) last = p.fraction
    })
    const text = chunks.map((c) => c.text).join(' ').toLowerCase()
    expect(text).toContain('morning news')
    expect(text).toContain('rain')
    expect(last).toBe(1)
    const segs = cleanChunks(chunks, samples.en.length / 16000)
    expect(segs[0].start).toBeLessThan(0.5)
    expect(segs[segs.length - 1].end).toBeGreaterThan(5)
  })
  test('writes down Japanese in Japanese, or straight into English', async () => {
    const ja = (await transcribe(samples.ja, SPEECH!, MODELS, { language: 'ja', task: 'transcribe' })).map((c) => c.text).join('')
    expect(ja).toMatch(/天気/)
    const en = (await transcribe(samples.ja, SPEECH!, MODELS, { language: 'ja', task: 'translate' })).map((c) => c.text).join(' ')
    expect(en).toMatch(/[a-z]{3}/i)
    expect(en).not.toMatch(/[぀-ヿ一-鿿]/)
  })
  test('a clip on the timeline is heard as it plays: exported sound feeds the model', async () => {
    const p = newProject()
    const m = await probeMedia(join(FIXTURES, 'speech-en.ogg'))
    p.media.push(m)
    placeMedia(p, m, 3)
    const unit = speechUnits(p, [p.clips[0].id])[0]
    expect(unit.start).toBe(3)
    const wav = join(TMP, 'speech-unit.wav')
    await runExport({
      project: speechProject(p, unit), settings: { ...defaultExportSettings(), container: 'wav', audioCodec: 'pcm' }, outPath: wav,
      tmpDir: join(TMP, 'speech-unit'), caps: await usableCapabilities()
    })
    expect(statSync(wav).size).toBeGreaterThan(100_000)
    const raw = join(TMP, 'speech-unit.f32')
    await ffmpeg(['-y', '-v', 'error', '-i', wav, '-ac', '1', '-ar', '16000', '-f', 'f32le', raw])
    const audio = readSamples(raw)
    // Starts at the clip's start, not 3 s in.
    expect(audio.length / 16000).toBeLessThan(m.duration + 0.2)
    const chunks = await transcribe(audio, SPEECH!, MODELS, { language: 'en', task: 'transcribe' })
    const cues = segmentsToCues(cleanChunks(chunks, audio.length / 16000), unit.start, (t) => t)
    expect(cues[0].start).toBeGreaterThanOrEqual(3)
    expect(cues.map((c) => c.text).join(' ').toLowerCase()).toContain('weather')
  })
})

describe.skipIf(!MT)('the translation model', () => {
  test('translates subtitles one by one, keeping line breaks', async () => {
    let last = 0
    const out = await translate(['Welcome to the morning news.', 'Today the weather\nis sunny and warm.'], 'en', 'fr', TRANSLATION_MODEL.id, MODELS, (p) => {
      if (p.stage === 'translate' && p.fraction !== null) last = p.fraction
    })
    expect(out).toHaveLength(2)
    expect(out[0].toLowerCase()).toMatch(/bienvenue/)
    expect(out[1].split('\n')).toHaveLength(2)
    expect(last).toBe(1)
  })
  test('into Japanese, without drifting into another language', async () => {
    const [ja] = await translate(['Welcome to the morning news.'], 'en', 'ja', TRANSLATION_MODEL.id, MODELS)
    expect(ja).toMatch(/[぀-ヿ一-鿿]/)
    expect(ja).not.toMatch(/bienvenue/i)
  })
})
