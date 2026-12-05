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

// Automatic transcription and translation, the parts shared by the window, the main process and tests:
// which models, which clips make up one recording, what to do about a language difference, and turning
// what the speech model heard into subtitles. Pure: no DOM, no Node.
import { type Clip, type Project, type SubtitleCue, clipEnd, uid } from './model'
import { languageOf } from './languages'

export type SpeechQuality = 'fast' | 'balanced' | 'best'

export interface SpeechModel {
  /** Hugging Face model id. */
  id: string
  /** Download size, megabytes (approximate, for the question before downloading). */
  mb: number
}

/** Speech models (Whisper, MIT license), by quality. All are multilingual and can translate into English. */
export const SPEECH_MODELS: Record<SpeechQuality, SpeechModel> = {
  fast: { id: 'onnx-community/whisper-base', mb: 80 },
  balanced: { id: 'onnx-community/whisper-small', mb: 250 },
  best: { id: 'onnx-community/whisper-large-v3-turbo', mb: 1100 }
}
export const DEFAULT_SPEECH_QUALITY: SpeechQuality = 'balanced'

/** The translation model (M2M-100, MIT license): translates directly between any two of its 100 languages. */
export const TRANSLATION_MODEL: SpeechModel = { id: 'Xenova/m2m100_418M', mb: 640 }

/** Files a model needs (8-bit quantized), relative to its folder. */
export const MODEL_FILES = ['config.json', 'tokenizer.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']

/**
 * Systems the speech engine (ONNX Runtime) runs on, as "<platform>-<arch>". It has no build for Intel Macs,
 * so transcription and translation are not offered there.
 */
export const SPEECH_SYSTEMS = ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-arm64']
export const speechSupportedOn = (platform: string, arch: string): boolean => SPEECH_SYSTEMS.includes(`${platform}-${arch}`)

export const speechModelFor = (q: SpeechQuality | undefined): SpeechModel => SPEECH_MODELS[q ?? DEFAULT_SPEECH_QUALITY] ?? SPEECH_MODELS[DEFAULT_SPEECH_QUALITY]

// ---------------------------------------------------------------- languages

/** Whether subtitles can be translated from one track language into another. */
export function canTranslate(fromIso: string, toIso: string): boolean {
  const a = languageOf(fromIso)
  const b = languageOf(toIso)
  return !!a?.translate && !!b?.translate && a.code !== b.code
}

/** Whether a track language can be translated into (or out of) at all. 'und' (unspecified) can't. */
export const translationAvailable = (iso: string): boolean => !!languageOf(iso)?.translate

/** What transcribing speech in one language into a track of another takes. */
export type SpeechPlan =
  /** Write down what is said, in the language it is said in. */
  | { kind: 'transcribe'; spoken: string }
  /** The speech model hears it and writes it down in English. */
  | { kind: 'toEnglish'; spoken: string }
  /** Write it down, then translate each subtitle. Codes are short codes. */
  | { kind: 'translate'; spoken: string; to: string }
  /** No model can turn this language into the track's. */
  | { kind: 'unavailable'; spoken: string; to: string }

/**
 * Decides how to fill a track of language `trackIso` from speech heard as short code `spoken`. A track with no
 * language set ('und') takes whatever is spoken.
 */
export function planSpeech(spoken: string, trackIso: string): SpeechPlan {
  const target = languageOf(trackIso)
  const heard = languageOf(spoken)
  if (trackIso === 'und' || target?.code === spoken) return { kind: 'transcribe', spoken }
  if (target?.code === 'en') return { kind: 'toEnglish', spoken }
  if (target?.translate && heard?.translate) return { kind: 'translate', spoken, to: target.code }
  return { kind: 'unavailable', spoken, to: target?.code ?? trackIso }
}

// ---------------------------------------------------------------- which clips

/** One recording to transcribe: audio clips that play together, and where they start on the timeline. */
export interface SpeechUnit {
  clipIds: string[]
  /** Timeline seconds. */
  start: number
  end: number
  name: string
}

/**
 * The recordings the selected clips make: each selected audio clip on its own, and each selected video clip
 * through the audio clips linked to it (all of its audio tracks together). Clips with no sound are left out.
 */
export function speechUnits(project: Project, selection: string[]): SpeechUnit[] {
  const chosen = new Set(selection)
  const byId = new Map(project.clips.map((c) => [c.id, c]))
  const used = new Set<string>()
  const units: SpeechUnit[] = []
  const add = (clips: Clip[], name: string) => {
    const fresh = clips.filter((c) => !used.has(c.id))
    if (!fresh.length) return
    fresh.forEach((c) => used.add(c.id))
    units.push({
      clipIds: fresh.map((c) => c.id),
      start: Math.min(...fresh.map((c) => c.start)),
      end: Math.max(...fresh.map(clipEnd)),
      name
    })
  }
  for (const id of selection) {
    const c = byId.get(id)
    if (c?.type === 'audio' && c.mediaId) add([c], c.name)
  }
  for (const id of selection) {
    const c = byId.get(id)
    if (c?.type !== 'video' || !c.linkId) continue
    const audio = project.clips.filter((a) => a.type === 'audio' && a.mediaId && a.linkId === c.linkId && !chosen.has(a.id))
    add(audio, c.name)
  }
  return units.sort((a, b) => a.start - b.start)
}

/**
 * A project holding only one recording's clips, moved to start at 0 and audible (unmuted, and at full volume
 * if they were turned all the way down), so exporting its sound gives exactly what that recording plays.
 */
export function speechProject(project: Project, unit: SpeechUnit): Project {
  const ids = new Set(unit.clipIds)
  const clips = project.clips
    .filter((c) => ids.has(c.id))
    .map((c) => ({ ...c, start: c.start - unit.start, muted: false, volume: c.volume > 0 ? c.volume : 1 }))
  const trackIds = new Set(clips.map((c) => c.trackId))
  return {
    ...project,
    tracks: project.tracks.filter((t) => trackIds.has(t.id)).map((t) => ({ ...t, muted: false, hidden: false })),
    clips,
    subtitles: []
  }
}

// ---------------------------------------------------------------- what was heard -> subtitles

export interface SpeechSegment {
  /** Seconds from the start of the recording. */
  start: number
  end: number
  text: string
}

/** What the speech model gives: timestamped chunks, the last of which may have no end. */
export interface HeardChunk {
  timestamp: [number, number | null]
  text: string
}

/** Two lines of about 42 characters. */
export const MAX_CUE_CHARS = 84
/** Longer than this and a subtitle is split at a sentence or phrase break. */
export const MAX_CUE_SECONDS = 7
const MIN_CUE_SECONDS = 0.3

/** Characters that need no space between words (Chinese, Japanese, Thai...). */
const NO_SPACES = /[぀-ヿ㐀-鿿豈-﫿฀-๿가-힯]/

/** Tidies the model's chunks: trims, drops empty ones, fills in a missing end and keeps them in order. */
export function cleanChunks(chunks: HeardChunk[], duration: number): SpeechSegment[] {
  const out: SpeechSegment[] = []
  chunks.forEach((c, i) => {
    const text = c.text.replace(/\s+/g, ' ').trim()
    if (!text || /^[\s.,!?…。、！？-]*$/.test(text)) return
    const start = Math.max(0, c.timestamp[0] ?? 0)
    const nextStart = chunks[i + 1]?.timestamp[0]
    let end = c.timestamp[1] ?? (nextStart != null && nextStart > start ? nextStart : duration)
    if (!(end > start)) end = start + Math.max(MIN_CUE_SECONDS, text.length * 0.06)
    out.push({ start, end: Math.min(end, Math.max(duration, start + MIN_CUE_SECONDS)), text })
  })
  return out.sort((a, b) => a.start - b.start)
}

/** Splits text into its sentences, keeping their punctuation. */
function sentences(text: string): string[] {
  const parts = text.match(/[^.!?。！？…]+(?:[.!?。！？…]+["')\]」』]*|$)/g) ?? [text]
  return parts.map((s) => s.trim()).filter(Boolean)
}

/** Splits an over-long sentence at commas, then between words (or characters, for languages without spaces). */
function phrases(text: string, max: number): string[] {
  if (text.length <= max) return [text]
  const commas = text.match(/[^,、，;；:：]+[,、，;；:：]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [text]
  const out: string[] = []
  for (const part of commas) {
    if (part.length <= max) {
      out.push(part)
      continue
    }
    if (NO_SPACES.test(part) && !part.includes(' ')) {
      for (let i = 0; i < part.length; i += max) out.push(part.slice(i, i + max))
      continue
    }
    let line = ''
    for (const word of part.split(' ')) {
      if (line && line.length + 1 + word.length > max) {
        out.push(line)
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    if (line) out.push(line)
  }
  return out
}

const joinPieces = (a: string, b: string): string => (NO_SPACES.test(a.slice(-1)) && NO_SPACES.test(b[0] ?? '') ? a + b : `${a} ${b}`)

/**
 * Splits a segment that is too long to read as one subtitle into several, at sentence breaks first, sharing
 * its time out by the length of each part.
 */
export function splitSegment(seg: SpeechSegment, maxChars = MAX_CUE_CHARS, maxSeconds = MAX_CUE_SECONDS): SpeechSegment[] {
  const length = seg.end - seg.start
  if (seg.text.length <= maxChars && length <= maxSeconds) return [seg]
  const pieces = sentences(seg.text).flatMap((s) => phrases(s, maxChars))
  if (pieces.length < 2) return [seg]
  const total = pieces.reduce((n, p) => n + p.length, 0)
  const perChar = length / total
  // Put pieces back together while they still fit in one subtitle.
  const groups: string[] = []
  for (const p of pieces) {
    const last = groups[groups.length - 1]
    if (last !== undefined) {
      const joined = joinPieces(last, p)
      if (joined.length <= maxChars && joined.length * perChar <= maxSeconds && !/[.!?。！？…]["')\]」』]*$/.test(last)) {
        groups[groups.length - 1] = joined
        continue
      }
    }
    groups.push(p)
  }
  const out: SpeechSegment[] = []
  let t = seg.start
  groups.forEach((g, i) => {
    const end = i === groups.length - 1 ? seg.end : t + length * (g.length / total)
    out.push({ start: t, end, text: g })
    t = end
  })
  return out
}

/**
 * Turns segments (seconds from the recording's start) into subtitles on a track: shifted to where the
 * recording is on the timeline, mapped into the track's own time, split where too long, never overlapping.
 */
export function segmentsToCues(segments: SpeechSegment[], offset: number, toTrackTime: (timeline: number) => number): SubtitleCue[] {
  const split = segments.flatMap((s) => splitSegment(s))
  const cues = split.map((s) => {
    const start = Math.max(0, toTrackTime(offset + s.start))
    const end = Math.max(start + MIN_CUE_SECONDS, toTrackTime(offset + s.end))
    return { id: uid('q'), start, end, text: s.text }
  })
  cues.sort((a, b) => a.start - b.start)
  for (let i = 0; i < cues.length - 1; i++) {
    const next = cues[i + 1].start
    if (cues[i].end > next) cues[i].end = Math.max(cues[i].start + 0.05, next)
  }
  return cues
}

/** Subtitles of a track that a time range (track seconds) would cover. */
export const cuesInRange = (cues: SubtitleCue[], start: number, end: number): SubtitleCue[] =>
  cues.filter((c) => c.end > start + 1e-6 && c.start < end - 1e-6)
