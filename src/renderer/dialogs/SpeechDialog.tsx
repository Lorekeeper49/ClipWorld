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

// Progress of an automatic transcription or translation, and the questions it asks on the way.
import { Btn, Modal } from '../components/ui'
import { useT } from '../i18n'
import { cancelSpeech } from '../state/speech'
import { useStore } from '../state/store'

export function SpeechDialog() {
  const t = useT()
  const job = useStore((s) => s.speech)
  if (!job) return null
  const q = job.question
  const pct = job.fraction === null ? null : Math.round(job.fraction * 100)
  return (
    <Modal title={job.title} width={480} onClose={cancelSpeech}
      footer={q
        ? q.buttons.map((b) => (
          <Btn key={b.id} primary={b.primary} onClick={() => q.answer(b.id)} testId={`speech-answer-${b.id}`}>{b.label}</Btn>
        ))
        : <Btn onClick={cancelSpeech} testId="speech-cancel">{t('common.cancel')}</Btn>}>
      <div className="speech-job" data-testid="speech-dialog" data-stage={job.stage}>
        {job.step && <p className="speech-step">{job.step}</p>}
        {q ? (
          <p className="speech-question" data-testid="speech-question">{q.text}</p>
        ) : (
          <>
            <p className="dim">{t(`speech.stages.${job.stage}`)}{pct !== null ? ` ${pct}%` : ''}</p>
            <div className={`progress${pct === null ? ' indeterminate' : ''}`}>
              <div className="progress-fill" style={{ width: `${pct ?? 100}%` }} />
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
