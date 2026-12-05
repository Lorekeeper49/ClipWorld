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

// Speech recognition (Whisper) and translation (M2M-100), run on this computer with Transformers.js and
// ONNX Runtime. Models are downloaded from Hugging Face once, into the models folder. No Electron imports:
// it runs in its own process (speechWorker.ts) and in tests.
import { readFileSync } from 'node:fs'
import { LANGUAGE_TABLE } from '@shared/languages'
import type { HeardChunk } from '@shared/speech'

type Lib = typeof import('@huggingface/transformers')
/* eslint-disable @typescript-eslint/no-explicit-any */
type Pipe = any

export const SAMPLE_RATE = 16000

export interface EngineProgress {
  stage: 'download' | 'load' | 'detect' | 'transcribe' | 'translate'
  /** 0..1, or null when unknown. */
  fraction: number | null
}
type OnProgress = (p: EngineProgress) => void

let lib: Lib | null = null
const pipes = new Map<string, Promise<Pipe>>()
/** Expected download size of each model, bytes: files start one after another, so the total grows as they do. */
const expected = new Map<string, number>()

/** Tells the download progress how big a model is, so the bar doesn't fill with its first small files. */
export function expectDownload(model: string, bytes: number | undefined): void {
  if (bytes) expected.set(model, bytes)
}

async function load(cacheDir: string): Promise<Lib> {
  lib ??= await import('@huggingface/transformers')
  lib.env.cacheDir = cacheDir
  lib.env.allowLocalModels = false
  return lib
}

/** Loads (downloading if needed) a model, reporting download progress over all its files. */
async function pipe(task: 'automatic-speech-recognition' | 'translation', model: string, cacheDir: string, onProgress: OnProgress): Promise<Pipe> {
  const key = `${task}:${model}`
  let p = pipes.get(key)
  if (!p) {
    const tf = await load(cacheDir)
    const files = new Map<string, { loaded: number; total: number }>()
    let downloading = false
    p = tf.pipeline(task, model, {
      dtype: 'q8',
      progress_callback: (e: any) => {
        if (e.status !== 'progress' || !e.total) return
        files.set(e.file, { loaded: e.loaded, total: e.total })
        downloading = true
        let loaded = 0
        let total = 0
        for (const f of files.values()) {
          loaded += f.loaded
          total += f.total
        }
        const whole = Math.max(total, expected.get(model) ?? 0)
        onProgress({ stage: 'download', fraction: whole ? Math.min(loaded / whole, 0.99) : null })
      }
    }).then((x: Pipe) => {
      if (downloading) onProgress({ stage: 'load', fraction: null })
      return x
    })
    pipes.set(key, p)
    p.catch(() => pipes.delete(key))
  }
  return p
}

/** Reads raw 32-bit float mono samples at 16 kHz. */
export function readSamples(file: string): Float32Array {
  const buf = readFileSync(file)
  const copy = new Uint8Array(buf.byteLength - (buf.byteLength % 4))
  copy.set(buf.subarray(0, copy.byteLength))
  return new Float32Array(copy.buffer)
}

/** The loudest stretches of up to 30 s, for language detection: speech is rarely in the quiet parts. */
function detectionWindows(audio: Float32Array, count = 3): Float32Array[] {
  const win = SAMPLE_RATE * 30
  if (audio.length <= win) return [audio]
  const step = SAMPLE_RATE * 10
  const scored: { at: number; energy: number }[] = []
  for (let at = 0; at + win <= audio.length + step; at += step) {
    let sum = 0
    const end = Math.min(audio.length, at + win)
    for (let i = at; i < end; i += 16) sum += audio[i] * audio[i]
    scored.push({ at, energy: sum / ((end - at) / 16) })
  }
  scored.sort((a, b) => b.energy - a.energy)
  const picked: number[] = []
  for (const s of scored) {
    if (picked.every((p) => Math.abs(p - s.at) >= win)) picked.push(s.at)
    if (picked.length === count) break
  }
  return picked.map((at) => audio.subarray(at, at + win))
}

/** Which language is spoken (short code such as 'ja'), with the model's confidence 0..1. */
export async function detectLanguage(audio: Float32Array, model: string, cacheDir: string, onProgress: OnProgress = () => {}): Promise<{ language: string; confidence: number }> {
  const asr = await pipe('automatic-speech-recognition', model, cacheDir, onProgress)
  onProgress({ stage: 'detect', fraction: null })
  const tf = await load(cacheDir)
  const { model: m, tokenizer, processor } = asr
  const idOf = (tok: string): number | undefined => {
    const id = tokenizer.convert_tokens_to_ids?.(tok) ?? tokenizer.model?.tokens_to_ids?.get(tok)
    return typeof id === 'number' ? id : undefined
  }
  const sot = idOf('<|startoftranscript|>')
  if (sot === undefined) throw new Error('This speech model cannot tell languages apart.')
  const candidates = LANGUAGE_TABLE.filter((l) => l.hear)
    .map((l) => ({ code: l.code, id: idOf(`<|${l.code === 'jv' ? 'jw' : l.code}|>`) }))
    .filter((c): c is { code: string; id: number } => c.id !== undefined)
  const totals = new Map<string, number>()
  for (const w of detectionWindows(audio)) {
    const { input_features } = await processor(w)
    const out = await m({ input_features, decoder_input_ids: new tf.Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]) })
    const logits = out.logits.data as Float32Array
    const vocab = out.logits.dims[out.logits.dims.length - 1]
    const row = logits.subarray(logits.length - vocab)
    const max = Math.max(...candidates.map((c) => row[c.id]))
    let sum = 0
    const exps = candidates.map((c) => {
      const e = Math.exp(row[c.id] - max)
      sum += e
      return e
    })
    candidates.forEach((c, i) => totals.set(c.code, (totals.get(c.code) ?? 0) + exps[i] / sum))
  }
  let best = 'en'
  let score = -1
  let all = 0
  for (const [code, s] of totals) {
    all += s
    if (s > score) {
      best = code
      score = s
    }
  }
  return { language: best, confidence: all ? score / all : 0 }
}

/**
 * Writes down what is said in `language` (short code), or translates it into English while doing so.
 * Returns timestamped chunks, seconds from the start of the audio.
 */
export async function transcribe(
  audio: Float32Array,
  model: string,
  cacheDir: string,
  opts: { language: string; task: 'transcribe' | 'translate' },
  onProgress: OnProgress = () => {}
): Promise<HeardChunk[]> {
  const asr = await pipe('automatic-speech-recognition', model, cacheDir, onProgress)
  // The model hears 30 s at a time, overlapping by 5 s each side; each pass ends with streamer.end().
  const chunkS = 30
  const strideS = 5
  const win = chunkS * SAMPLE_RATE
  const jump = win - 2 * strideS * SAMPLE_RATE
  const passes = audio.length <= win ? 1 : Math.ceil((audio.length - win) / jump) + 1
  let done = 0
  onProgress({ stage: 'transcribe', fraction: 0 })
  const streamer = {
    put: () => {},
    end: () => {
      done++
      onProgress({ stage: 'transcribe', fraction: Math.min(1, done / passes) })
    }
  }
  const out = await asr(audio, {
    return_timestamps: true,
    chunk_length_s: chunkS,
    stride_length_s: strideS,
    language: opts.language === 'jv' ? 'jw' : opts.language,
    task: opts.task,
    streamer
  })
  return (out.chunks ?? [{ timestamp: [0, audio.length / SAMPLE_RATE], text: out.text ?? '' }]) as HeardChunk[]
}

/** Translates lines one at a time (the model mixes languages up when given several at once). */
export async function translate(
  texts: string[],
  from: string,
  to: string,
  model: string,
  cacheDir: string,
  onProgress: OnProgress = () => {},
  shouldStop: () => boolean = () => false
): Promise<string[]> {
  const mt = await pipe('translation', model, cacheDir, onProgress)
  const out: string[] = []
  onProgress({ stage: 'translate', fraction: 0 })
  for (let i = 0; i < texts.length; i++) {
    if (shouldStop()) throw new Error('cancelled')
    const text = texts[i]
    // Each line of a subtitle is translated on its own, so line breaks survive.
    const lines = text.split('\n')
    const done: string[] = []
    for (const line of lines) {
      if (!line.trim()) {
        done.push(line)
        continue
      }
      const r = await mt(line, { src_lang: from, tgt_lang: to, max_new_tokens: Math.min(512, 32 + line.length * 4) })
      done.push(String(r[0]?.translation_text ?? '').trim())
    }
    out.push(done.join('\n'))
    onProgress({ stage: 'translate', fraction: (i + 1) / texts.length })
  }
  return out
}
