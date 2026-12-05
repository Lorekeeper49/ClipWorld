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

import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

const alias = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    // Transformers.js is bundled into the speech process; only ONNX Runtime's native files ship as a package.
    resolve: { alias: { ...alias, sharp: resolve('src/main/sharpStub.ts') } },
    // The speech process (automatic transcription) is a second entry, started as a utility process.
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts'), speechWorker: resolve('src/main/speechWorker.ts') },
        // Transformers.js checks import.meta, which a CommonJS build doesn't have; it falls back to __filename.
        onwarn(warning, warn) {
          if (warning.code !== 'EMPTY_IMPORT_META') warn(warning)
        }
      }
    }
  },
  preload: { resolve: { alias } },
  renderer: { resolve: { alias }, plugins: [react()] }
})
