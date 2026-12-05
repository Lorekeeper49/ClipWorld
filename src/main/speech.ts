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

// Automatic transcription and translation, main-process side: renders a recording's sound exactly as the
// timeline plays it, runs the models in the speech process (speechWorker.ts), and keeps the models folder.
import { type UtilityProcess, app, ipcMain, utilityProcess } from 'electron'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Caps } from '@shared/filtergraph'
import { defaultExportSettings } from '@shared/formats'
import type { SpeechModelsInfo, SpeechPrepareReply } from '@shared/ipc'
import type { Project } from '@shared/model'
import { type HeardChunk, MODEL_FILES, SPEECH_MODELS, type SpeechUnit, TRANSLATION_MODEL, speechProject, speechSupportedOn } from '@shared/speech'
import { runExport } from './export'
import { ffmpeg } from './ffmpeg'
import { t } from '@shared/i18n'
import { pluginFiltersFor } from './plugins'

export type SpeechWorkerRequest = { id: number; cacheDir: string; model: string; expectBytes?: number } & (
  | { op: 'detect'; audio: string }
  | { op: 'transcribe'; audio: string; language: string; task: 'transcribe' | 'translate' }
  | { op: 'translate'; texts: string[]; from: string; to: string }
)
export type SpeechWorkerReply =
  | { id: number; progress: { stage: string; fraction: number | null } }
  | { id: number; result: unknown }
  | { id: number; error: string }

/** Where models are kept: the user's app data folder, or CW_MODEL_DIR (tests). */
export const modelsDir = (): string => process.env.CW_MODEL_DIR || join(app.getPath('userData'), 'models')

const modelReady = (id: string): boolean => MODEL_FILES.every((f) => existsSync(join(modelsDir(), id, f)))

function folderBytes(dir: string): number {
  if (!existsSync(dir)) return 0
  let n = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    n += e.isDirectory() ? folderBytes(p) : statSync(p).size
  }
  return n
}

export function speechModelsInfo(): SpeechModelsInfo {
  return {
    speech: Object.fromEntries(Object.entries(SPEECH_MODELS).map(([q, m]) => [q, modelReady(m.id)])) as SpeechModelsInfo['speech'],
    translation: modelReady(TRANSLATION_MODEL.id),
    bytes: folderBytes(modelsDir()),
    dir: modelsDir()
  }
}

// ---------------------------------------------------------------- the speech process

let worker: UtilityProcess | null = null
let nextId = 1
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
let onProgress: (p: { stage: string; fraction: number | null }) => void = () => {}

/** Removes what downloads stopped part-way left behind (each file downloads to "<name>.tmp.<pid>.<random>"). */
function removePartialDownloads(dir = modelsDir()): void {
  if (!existsSync(dir)) return
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) removePartialDownloads(p)
    else if (/\.tmp\.\d+\.[a-z0-9]+$/i.test(e.name)) rmSync(p, { force: true })
  }
}

function startWorker(): UtilityProcess {
  if (worker) return worker
  // The window never offers it here, but plugins or old settings could still ask.
  if (!speechSupportedOn(process.platform, process.arch)) throw new Error(t('speech.unsupported'))
  // No speech process is running, so nothing is downloading.
  removePartialDownloads()
  const w = utilityProcess.fork(join(__dirname, 'speechWorker.js'), [], { serviceName: 'ClipWorld speech', stdio: 'pipe' })
  w.stderr?.on('data', (d: Buffer) => console.error('[speech]', d.toString().trimEnd()))
  w.on('message', (m: SpeechWorkerReply) => {
    if ('progress' in m) return onProgress(m.progress)
    const p = pending.get(m.id)
    if (!p) return
    pending.delete(m.id)
    if ('error' in m) p.reject(new Error(m.error))
    else p.resolve(m.result)
  })
  w.on('exit', () => {
    if (worker === w) worker = null
    for (const p of pending.values()) p.reject(new Error(t('errors.cancelled')))
    pending.clear()
  })
  worker = w
  return w
}

type Without<T> = T extends unknown ? Omit<T, 'id' | 'cacheDir'> : never
function ask<T>(req: Without<SpeechWorkerRequest>): Promise<T> {
  const w = startWorker()
  const id = nextId++
  mkdirSync(modelsDir(), { recursive: true })
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    const known = [...Object.values(SPEECH_MODELS), TRANSLATION_MODEL].find((m) => m.id === req.model)
    w.postMessage({ ...req, id, cacheDir: modelsDir(), expectBytes: known ? known.mb * 1e6 : undefined } as SpeechWorkerRequest)
  })
}

export function stopSpeech(): void {
  worker?.kill()
  worker = null
}

/** A download that failed part-way leaves temporary files; a model whose files are unreadable is removed. */
function friendlyError(err: Error, model: string): Error {
  const m = err.message || ''
  if (/fetch failed|ENOTFOUND|ECONNRESET|EAI_AGAIN|getaddrinfo|network/i.test(m)) return new Error(t('errors.modelDownloadFailed'))
  if (/protobuf|Load model|failed to load|invalid model|Unexpected end of JSON/i.test(m)) {
    rmSync(join(modelsDir(), model), { recursive: true, force: true })
    return new Error(t('errors.modelDamaged'))
  }
  return err
}

// ---------------------------------------------------------------- sound of a recording

const audioFiles = new Map<string, { file: string; dir: string }>()
let renderAbort: AbortController | null = null

/** Renders one recording's sound (as exported) to 16 kHz mono samples for the speech model. */
async function prepare(project: Project, unit: SpeechUnit, caps: Caps): Promise<SpeechPrepareReply> {
  const id = `a${Date.now().toString(36)}${nextId++}`
  const dir = join(app.getPath('temp'), `clipworld-speech-${id}`)
  mkdirSync(dir, { recursive: true })
  renderAbort = new AbortController()
  try {
    const mini = speechProject(project, unit)
    const wav = join(dir, 'sound.wav')
    const settings = { ...defaultExportSettings(), container: 'wav', audioCodec: 'pcm', audioMode: 'mix' as const }
    const pluginFilters = await pluginFiltersFor(mini, mini.settings)
    await runExport({ project: mini, settings, outPath: wav, tmpDir: join(dir, 'export'), caps, assets: { pluginFilters }, signal: renderAbort.signal })
    const raw = join(dir, 'sound.f32')
    await ffmpeg(['-y', '-i', wav, '-ac', '1', '-ar', '16000', '-f', 'f32le', raw], { signal: renderAbort.signal })
    rmSync(wav, { force: true })
    audioFiles.set(id, { file: raw, dir })
    return { audioId: id, duration: statSync(raw).size / 4 / 16000 }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true })
    throw err
  } finally {
    renderAbort = null
  }
}

function audioPath(id: string): string {
  const a = audioFiles.get(id)
  if (!a) throw new Error(t('errors.cancelled'))
  return a.file
}

function release(id: string): void {
  const a = audioFiles.get(id)
  if (a) rmSync(a.dir, { recursive: true, force: true })
  audioFiles.delete(id)
}

export function releaseAllSpeechAudio(): void {
  for (const id of [...audioFiles.keys()]) release(id)
}

// ---------------------------------------------------------------- IPC

export function registerSpeechIpc(getWin: () => Electron.BrowserWindow | null, getCaps: () => Caps): void {
  onProgress = (p) => getWin()?.webContents.send('speech:progress', p)
  ipcMain.handle('speech:models', () => speechModelsInfo())
  ipcMain.handle('speech:deleteModels', () => {
    stopSpeech()
    rmSync(modelsDir(), { recursive: true, force: true })
    return speechModelsInfo()
  })
  ipcMain.handle('speech:prepare', (_e, project: Project, unit: SpeechUnit) => prepare(project, unit, getCaps()))
  ipcMain.handle('speech:release', (_e, id: string) => release(id))
  ipcMain.handle('speech:detect', (_e, audioId: string, model: string) =>
    ask<{ language: string; confidence: number }>({ op: 'detect', audio: audioPath(audioId), model }).catch((err: Error) => {
      throw friendlyError(err, model)
    })
  )
  ipcMain.handle('speech:transcribe', (_e, audioId: string, model: string, language: string, task: 'transcribe' | 'translate') =>
    ask<HeardChunk[]>({ op: 'transcribe', audio: audioPath(audioId), model, language, task }).catch((err: Error) => {
      throw friendlyError(err, model)
    })
  )
  ipcMain.handle('speech:translate', (_e, texts: string[], from: string, to: string) =>
    ask<string[]>({ op: 'translate', texts, from, to, model: TRANSLATION_MODEL.id }).catch((err: Error) => {
      throw friendlyError(err, TRANSLATION_MODEL.id)
    })
  )
  ipcMain.handle('speech:cancel', () => {
    renderAbort?.abort()
    stopSpeech()
  })
}
