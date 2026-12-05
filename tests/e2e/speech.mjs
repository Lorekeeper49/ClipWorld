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

// Automatic transcription UI test: transcribes spoken English and Japanese clips into a subtitle track
// (translating the Japanese), edits and undoes the result, replaces it, is told when a language can't be
// auto-translated, and translates a finished track into French. Needs the "Fast" speech model and the
// translation model downloaded (CW_MODEL_DIR, or ClipWorld's own models folder); skipped without them.
// Run with: npm run build && node tests/e2e/speech.mjs
import { _electron as electron } from 'playwright'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..', '..')
const appData = process.env.APPDATA ?? (process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : join(homedir(), '.config'))
const models = process.env.CW_MODEL_DIR || join(appData, 'ClipWorld', 'models')
const files = ['config.json', 'tokenizer.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']
const has = (id) => files.every((f) => existsSync(join(models, id, f)))
if (!has('onnx-community/whisper-base') || !has('Xenova/m2m100_418M')) {
  console.log('Skipped: the Fast speech model and the translation model are not downloaded (set CW_MODEL_DIR).')
  process.exit(0)
}
const bestReady = has('onnx-community/whisper-large-v3-turbo')

const dir = join(tmpdir(), 'clipworld-speech-test')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
const dialogs = join(dir, 'dialogs.json')
writeFileSync(dialogs, JSON.stringify({ open: [], save: [] }))
const en = join(root, 'tests', 'fixtures', 'speech-en.ogg')
const ja = join(root, 'tests', 'fixtures', 'speech-ja.ogg')

const userData = join(tmpdir(), 'clipworld-speech-userdata')
rmSync(userData, { recursive: true, force: true })
const app = await electron.launch({
  args: [join(root, 'out', 'main', 'index.js'), `--user-data-dir=${userData}`],
  env: { ...process.env, CW_E2E_DIALOGS: dialogs, CW_MODEL_DIR: models }
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await page.waitForSelector('.menubar')
const step = (m) => console.log('•', m)
const check = (cond, msg) => { if (!cond) throw new Error('FAILED: ' + msg); console.log('  ✓', msg) }
const shot = (n) => page.screenshot({ path: join(root, 'tests', '.tmp', `speech-${n}.png`) })
const tracks = () => page.evaluate(() => window.__cw.get().project.subtitles)
const lastToast = () => page.evaluate(() => [...document.querySelectorAll('[data-testid=toast]')].map((t) => t.textContent).pop() ?? '')
const select = (ids) => page.evaluate((ids) => window.__cw.set({ selection: ids }), ids)
/** Waits for the job to end, answering nothing. */
const done = () => page.waitForFunction(() => !window.__cw.get().speech, null, { timeout: 180_000 })
const question = async () => {
  await page.waitForSelector('[data-testid=speech-question]', { timeout: 180_000 })
  return page.getByTestId('speech-question').innerText()
}
const hasJapanese = (s) => /[぀-ヿ一-鿿]/.test(s)

try {
  step('set up: two recordings on the timeline, English at 0 s and Japanese at 10 s')
  await page.evaluate(() => window.__cw.showPanel('subtitles'))
  const clips = await page.evaluate(async ({ en, ja }) => {
    const { actions } = window.__cw
    const [a, b] = await actions.importPaths([en, ja])
    actions.addToTimeline(a.id, 0)
    actions.addToTimeline(b.id, 10)
    const cs = window.__cw.get().project.clips
    window.__cw.set({ selection: [], settings: { ...window.__cw.get().settings, speechQuality: 'fast' } })
    return { en: cs.find((c) => c.mediaId === a.id).id, ja: cs.find((c) => c.mediaId === b.id).id }
  }, { en, ja })
  check(await page.getByTestId('subtitle-transcribe').isDisabled(), 'Auto-transcribe waits for a selection')

  if (!bestReady) {
    step('a model that is not downloaded yet is asked about first')
    await page.evaluate(() => window.__cw.set({ settings: { ...window.__cw.get().settings, speechQuality: 'best' } }))
    await select([clips.en])
    await page.getByTestId('subtitle-transcribe').click()
    const q = await question()
    check(/Hugging Face/.test(q) && /1\.1 GB/.test(q), 'it says where the model comes from and how big it is')
    await page.getByTestId('speech-answer-cancel').click()
    await done()
    check((await tracks()).length === 0, 'saying no leaves the project as it was')
    await page.evaluate(() => window.__cw.set({ settings: { ...window.__cw.get().settings, speechQuality: 'fast' } }))
  }

  step('transcribe the English clip')
  await select([clips.en])
  await page.getByTestId('subtitle-transcribe').click()
  await page.waitForSelector('[data-testid=speech-dialog]')
  check(true, 'a progress window shows')
  await done()
  let [track] = await tracks()
  check(track?.name === 'Transcription', 'a track is made for it')
  check(track.language === 'eng', 'and takes the language heard: English')
  const text = track.cues.map((c) => c.text).join(' ').toLowerCase()
  check(text.includes('morning news') && text.includes('rain'), `the subtitles are what was said: "${text}"`)
  check(track.cues.length >= 2 && track.cues[0].start < 0.6 && track.cues.at(-1).end <= 9, 'timed to the speech')
  check(/Added \d+ subtitles/.test(await lastToast()), 'it says how many were added')
  await shot('english')

  step('the transcription is ordinary subtitles: edit, undo, redo')
  const box = page.getByTestId('cue-text').first()
  await box.click()
  await box.fill('Welcome to the evening news.')
  await page.keyboard.press('Tab')
  check((await tracks())[0].cues[0].text === 'Welcome to the evening news.', 'its text can be edited')
  await page.evaluate(() => window.__cw.actions.undo())
  check((await tracks())[0].cues[0].text !== 'Welcome to the evening news.', 'and the edit undone')
  await page.evaluate(() => window.__cw.actions.undo())
  check((await tracks()).length === 0, 'one more undo takes the whole transcription out, with the track made for it')
  await page.evaluate(() => window.__cw.actions.redo())
  check((await tracks())[0]?.cues.length === track.cues.length, 'redo puts it back')
  await page.evaluate((id) => window.__cw.set({ activeSubtitleTrack: id }), track.id)

  step('a Japanese clip into the English track is translated')
  await select([clips.ja])
  await page.getByTestId('subtitle-transcribe').click()
  await done()
  track = (await tracks())[0]
  const jaCues = track.cues.filter((c) => c.start >= 10)
  check(jaCues.length >= 1, 'subtitles land where the Japanese clip is')
  check(jaCues.every((c) => !hasJapanese(c.text) && /[a-z]{3}/i.test(c.text)), `in English: "${jaCues.map((c) => c.text).join(' ')}"`)
  check(/Translated from Japanese/.test(await lastToast()), 'it says what it translated from')

  step('transcribing a clip again asks before replacing what is there')
  const before = track.cues.filter((c) => c.start < 10).length
  await select([clips.en])
  await page.getByTestId('subtitle-transcribe').click()
  check(/already has \d+ subtitles/.test(await question()), 'it asks')
  await page.getByTestId('speech-answer-replace').click()
  await done()
  check((await tracks())[0].cues.filter((c) => c.start < 10).length === before, 'Replace leaves one set, not two')

  step("a track language auto-translation isn't available for")
  await page.getByTestId('subtitle-language').selectOption('haw')
  const note = await page.getByTestId('subtitle-language-note').innerText()
  check(/isn't available for Hawaiian/.test(note), `the Subtitles window says so: "${note}"`)
  await select([clips.ja])
  await page.getByTestId('subtitle-transcribe').click()
  await question()
  await page.getByTestId('speech-answer-replace').click()
  const q = await question()
  check(/spoken in Japanese/.test(q) && /isn't available/.test(q), `transcribing a Japanese clip into it asks what to do: "${q}"`)
  await shot('unavailable')
  await page.getByTestId('speech-answer-keep').click()
  await done()
  track = (await tracks())[0]
  check(track.cues.filter((c) => c.start >= 10).some((c) => hasJapanese(c.text)), 'Use Japanese puts the Japanese transcription in')
  check(/Kept in Japanese/.test(await lastToast()), 'and says it was kept in Japanese')

  step('translate the finished track into French')
  await page.evaluate(() => window.__cw.actions.undo())
  await page.getByTestId('subtitle-language').selectOption('eng')
  await page.getByTestId('subtitle-translate').click()
  await page.getByTestId('subtitle-translate-to').selectOption('haw')
  check(await page.getByTestId('subtitle-translate-problem').isVisible(), 'a language it can\'t translate into is pointed out')
  check(await page.getByTestId('subtitle-translate-start').isDisabled(), 'and Translate is off for it')
  await page.getByTestId('subtitle-translate-to').selectOption('fra')
  check(!(await page.getByTestId('subtitle-translate-problem').count()), 'French is fine')
  const source = (await tracks())[0]
  await page.getByTestId('subtitle-translate-start').click()
  await done()
  const all = await tracks()
  check(all.length === 2, 'a second track is made')
  const fr = all[1]
  check(fr.language === 'fra' && fr.name === 'Transcription (French)', `called "${fr.name}", in French`)
  check(fr.cues.length === source.cues.length && fr.cues.every((c, i) => c.start === source.cues[i].start && c.end === source.cues[i].end), 'with the same timing')
  check(fr.cues.some((c) => /\b(le|la|les|du|de|est|nouvelles|bienvenue)\b/i.test(c.text)), `translated: "${fr.cues.map((c) => c.text).join(' | ')}"`)
  check(await page.evaluate((id) => window.__cw.get().activeSubtitleTrack === id, fr.id), 'and opened in the Subtitles window')
  check(JSON.stringify(fr.style) === JSON.stringify(source.style), 'in the same style')
  await shot('french')

  step('Settings show the models')
  await page.evaluate(() => window.__cw.set({ modal: 'settings' }))
  await page.waitForFunction(() => /\d/.test(document.querySelector('[data-testid=settings-speech-size]')?.textContent ?? ''))
  const quality = await page.getByTestId('settings-speech-quality').locator('option[value=fast]').innerText()
  check(/downloaded/.test(quality), `the Fast model is marked downloaded: "${quality}"`)
  check(/Downloaded models take/.test(await page.getByTestId('settings-speech-size').innerText()), 'and the space they take is shown')
  await page.getByTestId('settings-done').click()

  check(errors.length === 0, `no errors in the window${errors.length ? ': ' + errors.join('\n') : ''}`)
  console.log('\nAll speech checks passed.')
} finally {
  await page.evaluate(() => window.__cw.set({ dirty: false })).catch(() => {})
  await app.close()
}
