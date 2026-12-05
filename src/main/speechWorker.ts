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

// The speech process: runs the models (speechEngine.ts) away from the main process, which stays free to
// answer the window. Started by speech.ts as an Electron utility process; stopping a job ends the process.
import { detectLanguage, expectDownload, readSamples, transcribe, translate } from './speechEngine'
import type { SpeechWorkerReply, SpeechWorkerRequest } from './speech'

const port = (process as unknown as { parentPort: { on: (e: 'message', cb: (m: { data: SpeechWorkerRequest }) => void) => void; postMessage: (m: SpeechWorkerReply) => void } }).parentPort

port.on('message', ({ data: req }) => {
  const progress = (p: { stage: string; fraction: number | null }) => port.postMessage({ id: req.id, progress: p })
  expectDownload(req.model, req.expectBytes)
  const run = async (): Promise<unknown> => {
    switch (req.op) {
      case 'detect':
        return detectLanguage(readSamples(req.audio), req.model, req.cacheDir, progress)
      case 'transcribe':
        return transcribe(readSamples(req.audio), req.model, req.cacheDir, { language: req.language, task: req.task }, progress)
      case 'translate':
        return translate(req.texts, req.from, req.to, req.model, req.cacheDir, progress)
    }
  }
  run().then(
    (result) => port.postMessage({ id: req.id, result }),
    (err: Error) => port.postMessage({ id: req.id, error: err?.message ?? String(err) })
  )
})
