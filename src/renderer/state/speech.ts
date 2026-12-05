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

// Automatic transcription of the selected clips into a subtitle track (translating when the clip is in
// another language than the track), and translating a finished track into another language. The results
// are ordinary subtitles: edited, moved and undone like any other.
import { t } from '@shared/i18n'
import { isoForCode, languageOf } from '@shared/languages'
import { subtitleLanguageName } from '@shared/labels'
import { type SubtitleCue, makeSubtitleTrack, uid } from '@shared/model'
import {
  SPEECH_MODELS, type SpeechModel, type SpeechPlan, type SpeechQuality, TRANSLATION_MODEL, canTranslate, cleanChunks, cuesInRange, planSpeech, segmentsToCues, speechModelFor,
  speechUnits
} from '@shared/speech'
import { sortCues } from '@shared/subtitles'
import type { SpeechProgress } from '@shared/ipc'
import { activeTrack, extendClipsToCues, preferredFont, trackTimeAt } from './actions'
import { edit, get, set, toast } from './store'

export interface SpeechQuestion {
  text: string
  buttons: { id: string; label: string; primary?: boolean }[]
  answer: (id: string) => void
}

export interface SpeechJob {
  title: string
  /** Which clip, when there are several. */
  step: string
  stage: SpeechProgress['stage'] | 'prepare'
  fraction: number | null
  question: SpeechQuestion | null
}

/** Name of a language the models report by short code ('ja' -> "Japanese"). */
export const spokenName = (code: string): string => subtitleLanguageName(isoForCode(code))

/** The message of an error thrown in the main process, without Electron's "Error invoking remote method" prefix. */
const errorText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').split('\n')[0]

let cancelled = false
let unlisten: (() => void) | null = null

function patchJob(patch: Partial<SpeechJob>): void {
  set((s) => (s.speech ? { speech: { ...s.speech, ...patch } } : {}))
}

function begin(title: string): boolean {
  if (get().speech) return false
  cancelled = false
  set({ speech: { title, step: '', stage: 'prepare', fraction: null, question: null }, modal: 'speech' })
  unlisten?.()
  unlisten = window.cw.onSpeechProgress((p) => patchJob({ stage: p.stage, fraction: p.fraction }))
  return true
}

function finish(): void {
  unlisten?.()
  unlisten = null
  set((s) => ({ speech: null, modal: s.modal === 'speech' ? null : s.modal }))
}

/** Asks the user something in the progress window; resolves with the id of the button chosen. */
function ask(text: string, buttons: SpeechQuestion['buttons']): Promise<string> {
  return new Promise((resolve) => {
    patchJob({
      question: {
        text,
        buttons,
        answer: (id) => {
          patchJob({ question: null })
          resolve(id)
        }
      }
    })
  })
}

/** Stops the running job (the Cancel button, or closing its window). */
export function cancelSpeech(): void {
  const job = get().speech
  if (!job) return
  cancelled = true
  job.question?.answer('cancel')
  void window.cw.speechCancel()
}

class Stop extends Error {}

/** Asks before a model is downloaded for the first time. Throws Stop if the user says no. */
async function ensureModel(model: SpeechModel, kind: 'speech' | 'translation'): Promise<void> {
  const info = await window.cw.speechModels()
  const ready = kind === 'translation'
    ? info.translation
    : (Object.keys(SPEECH_MODELS) as SpeechQuality[]).some((q) => info.speech[q] && SPEECH_MODELS[q].id === model.id)
  if (ready) return
  const size = model.mb >= 1000 ? `${(model.mb / 1000).toFixed(1)} GB` : `${model.mb} MB`
  const a = await ask(t(kind === 'translation' ? 'speech.downloadTranslation' : 'speech.downloadSpeech', { size }), [
    { id: 'cancel', label: t('common.cancel') },
    { id: 'download', label: t('speech.download'), primary: true }
  ])
  if (a !== 'download') throw new Stop()
}

// ---------------------------------------------------------------- transcription

/**
 * Transcribes the selected clips into the subtitle track open in the Subtitles window (a new one if there
 * is none). Each clip's sound is heard as it plays on the timeline; its subtitles land where it is. A clip in
 * another language than the track's is translated, or the user is told translation isn't available for it.
 */
export async function transcribeSelectedAction(): Promise<void> {
  const s0 = get()
  if (!s0.speechSupported) {
    toast(t('speech.unsupported'), 'error')
    return
  }
  const units = speechUnits(s0.project, s0.selection)
  if (!units.length) {
    toast(t('speech.selectClips'), 'error')
    return
  }
  if (!begin(t('speech.transcribing'))) return
  const undoKey = `speech:${uid()}`
  const model = speechModelFor(s0.settings.speechQuality)
  let added = 0
  let skipped = 0
  const translatedFrom = new Set<string>()
  const untranslated = new Set<string>()
  try {
    await ensureModel(model, 'speech')
    // With no track open, one is made when the first subtitles are ready, in the language spoken.
    let trackId: string | null = activeTrack()?.id ?? null
    const track0 = trackId ? get().project.subtitles.find((x) => x.id === trackId) : undefined
    const ranges = units.map((u) => (track0 ? [trackTimeAt(get().project, track0, u.start), trackTimeAt(get().project, track0, u.end)] : [u.start, u.end]) as [number, number])
    const existing = new Set(track0 ? ranges.flatMap(([a, b]) => cuesInRange(track0.cues, a, b).map((c) => c.id)) : [])
    let replace = false
    if (track0 && existing.size) {
      const a = await ask(t('speech.overlap', { count: existing.size, name: track0.name }), [
        { id: 'cancel', label: t('common.cancel') },
        { id: 'keep', label: t('speech.keepBoth') },
        { id: 'replace', label: t('speech.replace'), primary: true }
      ])
      if (a === 'cancel') throw new Stop()
      replace = a === 'replace'
    }
    let translationAsked = false
    for (let i = 0; i < units.length; i++) {
      if (cancelled) throw new Stop()
      const unit = units[i]
      patchJob({ step: units.length > 1 ? t('speech.clipStep', { n: i + 1, count: units.length, name: unit.name }) : unit.name, stage: 'prepare', fraction: null })
      const prep = await window.cw.speechPrepare(get().project, unit)
      try {
        const { language } = await window.cw.speechDetect(prep.audioId, model.id)
        const track = trackId ? get().project.subtitles.find((x) => x.id === trackId) : undefined
        if (trackId && !track) throw new Stop()
        const trackLanguage = track?.language ?? 'und'
        let plan: SpeechPlan = planSpeech(language, trackLanguage)
        if (plan.kind === 'unavailable') {
          const a = await ask(t('speech.noTranslation', { clip: unit.name, spoken: spokenName(language), target: subtitleLanguageName(trackLanguage) }), [
            { id: 'skip', label: t('speech.skipClip') },
            { id: 'keep', label: t('speech.useSpoken', { language: spokenName(language) }), primary: true }
          ])
          if (a === 'cancel') throw new Stop()
          if (a === 'skip') {
            skipped++
            continue
          }
          untranslated.add(language)
          plan = { kind: 'transcribe', spoken: language }
        }
        if (plan.kind === 'translate' && !translationAsked) {
          await ensureModel(TRANSLATION_MODEL, 'translation')
          translationAsked = true
        }
        const chunks = await window.cw.speechTranscribe(prep.audioId, model.id, language, plan.kind === 'toEnglish' ? 'translate' : 'transcribe')
        let segments = cleanChunks(chunks, prep.duration)
        if (plan.kind === 'translate' && segments.length) {
          const texts = await window.cw.speechTranslate(segments.map((x) => x.text), plan.spoken, plan.to)
          segments = segments.map((x, j) => ({ ...x, text: texts[j]?.trim() || x.text }))
        }
        if (cancelled) throw new Stop()
        if (plan.kind !== 'transcribe') translatedFrom.add(language)
        const project = get().project
        const cues = segmentsToCues(segments, unit.start, (x) => (track ? trackTimeAt(project, track, x) : x))
        if (!cues.length) continue
        const [from, to] = ranges[i]
        const newTrack = trackId ? null : makeSubtitleTrack(t('speech.trackName'), isoForCode(language))
        if (newTrack) {
          newTrack.style.fontFamily = preferredFont()
          trackId = newTrack.id
        }
        const id = trackId!
        edit((p) => {
          if (newTrack) p.subtitles.push(newTrack)
          const tr = p.subtitles.find((x) => x.id === id)
          if (!tr) return
          if (replace) tr.cues = tr.cues.filter((c) => !existing.has(c.id) || !cuesInRange([c], from, to).length)
          tr.cues.push(...cues)
          sortCues(tr.cues)
        }, { key: undoKey, sticky: true })
        added += cues.length
      } finally {
        void window.cw.speechRelease(prep.audioId)
      }
    }
    if (added && trackId) {
      extendClipsToCues(trackId, undoKey)
      set({ activeSubtitleTrack: trackId })
    }
    const parts = [t('speech.added', { count: added })]
    if (translatedFrom.size) parts.push(t('speech.translatedFrom', { languages: [...translatedFrom].map(spokenName).join(', ') }))
    if (untranslated.size) parts.push(t('speech.keptIn', { languages: [...untranslated].map(spokenName).join(', ') }))
    if (skipped) parts.push(t('speech.skipped', { count: skipped }))
    toast(parts.join(' '))
  } catch (err) {
    if (cancelled || err instanceof Stop) {
      if (added) toast(t('speech.stoppedAfter', { count: added }))
    } else toast(t('speech.failed', { error: errorText(err) }), 'error')
  } finally {
    finish()
  }
}

// ---------------------------------------------------------------- translation of a track

/** Why a track can't be translated into a language, or null if it can. */
export function translateProblem(fromIso: string, toIso: string): string | null {
  if (fromIso === 'und') return t('speech.setLanguageFirst')
  if (!languageOf(fromIso)?.translate) return t('speech.noTranslationFor', { language: subtitleLanguageName(fromIso) })
  if (!languageOf(toIso)?.translate) return t('speech.noTranslationFor', { language: subtitleLanguageName(toIso) })
  if (!canTranslate(fromIso, toIso)) return t('speech.sameLanguage')
  return null
}

/**
 * Translates a track's subtitles into another language, keeping their times: into a new track (with the same
 * style) or replacing the subtitles of an existing one.
 */
export async function translateTrackAction(fromId: string, toIso: string, intoId: string | null): Promise<void> {
  const from = get().project.subtitles.find((x) => x.id === fromId)
  if (!from) return
  if (!get().speechSupported) {
    toast(t('speech.unsupported'), 'error')
    return
  }
  const problem = translateProblem(from.language, toIso)
  if (problem) {
    toast(problem, 'error')
    return
  }
  const cues = from.cues.filter((c) => c.text.trim())
  if (!cues.length) {
    toast(t('toasts.trackEmpty'), 'error')
    return
  }
  if (!begin(t('speech.translating'))) return
  patchJob({ step: t('speech.translateStep', { name: from.name, language: subtitleLanguageName(toIso) }) })
  try {
    await ensureModel(TRANSLATION_MODEL, 'translation')
    const into = intoId ? get().project.subtitles.find((x) => x.id === intoId) : undefined
    if (into?.cues.length) {
      const a = await ask(t('speech.replaceTrack', { name: into.name, count: into.cues.length }), [
        { id: 'cancel', label: t('common.cancel') },
        { id: 'replace', label: t('speech.replace'), primary: true }
      ])
      if (a !== 'replace') throw new Stop()
    }
    const texts = await window.cw.speechTranslate(cues.map((c) => c.text), languageOf(from.language)!.code, languageOf(toIso)!.code)
    const byId = new Map(cues.map((c, i) => [c.id, texts[i]?.trim() || c.text]))
    const translated: SubtitleCue[] = from.cues.map((c) => ({ ...c, id: uid('q'), text: byId.get(c.id) ?? c.text }))
    let targetId = into?.id
    edit((p) => {
      const existing = into ? p.subtitles.find((x) => x.id === into.id) : undefined
      if (existing) {
        existing.cues = translated
        existing.language = toIso
        sortCues(existing.cues)
      } else {
        const track = makeSubtitleTrack(`${from.name} (${subtitleLanguageName(toIso)})`, toIso)
        track.style = structuredClone(from.style)
        track.cues = translated
        sortCues(track.cues)
        p.subtitles.push(track)
        targetId = track.id
      }
    })
    set({ activeSubtitleTrack: targetId ?? null, activeCueId: null })
    toast(t('speech.translatedTrack', { count: cues.length, language: subtitleLanguageName(toIso) }))
  } catch (err) {
    if (!(cancelled || err instanceof Stop)) toast(t('speech.failed', { error: errorText(err) }), 'error')
  } finally {
    finish()
  }
}
