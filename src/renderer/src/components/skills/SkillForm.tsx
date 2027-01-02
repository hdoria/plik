import { L } from '../../../../shared/lang'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { adminAnswerScope, getState, saveSkill, useStore } from '../../store'
import type { Skill, SkillInput } from '../../store'
import { choiceLabel, holdsFormDraft, leftOfSkill, saveForm, saveWarning, settledSkill, useSaveChoice, wordsOfSkill } from '../../form-drafts'
import type { SkillDraft } from '../../form-drafts'
import { onPostgres, serves } from '../../served'
import { RECOMMENDED_SKILL_BODY_LENGTH, skillLengthNote } from '../../../../shared/skills'
import { Card, Field } from '../Pages'
import { message } from '../Invite'
import { AgentPicker } from './SkillPeople'

export function SkillForm({ kept, onChange, onClose }: { kept: SkillDraft; onChange: (d: SkillDraft) => void; onClose: () => void }): ReactNode {
  const { changed, expectedAt, input: draft, sent } = kept
  const pg = onPostgres()
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // As the answer to a save finds it, which more may have been typed in by then.
  const latest = useRef(kept)
  useLayoutEffect(() => {
    latest.current = kept
  }, [kept])
  const set = (patch: Partial<SkillInput>): void => onChange({ ...kept, input: { ...draft, ...patch } })
  // What was typed since it went stays, as a change to what was saved. Drawn at once: a key pressed before that would put
  // what they had back in its place.
  const answered = (saved: Skill): void => {
    const left = leftOfSkill(latest.current, draft, saved)
    if (left === null) {
      onClose()
    } else {
      flushSync(() => {
        setSaving(false)
        onChange(left)
      })
    }
  }
  const words = wordsOfSkill(draft)
  const choice = useSaveChoice('skill', kept, words)
  const scope = useStore(adminAnswerScope)
  const busy = useRef(false)
  const current = (): boolean => scope !== null && adminAnswerScope(getState()) === scope && holdsFormDraft('skill', kept.key)
  const save = async (check = false): Promise<void> => {
    if (!current() || busy.current) { return }
    busy.current = true
    setError(null)
    setSaving(true)
    try {
      await saveForm({
        current, draft: kept, form: 'skill', words, intent: check ? 'check' : choice,
        latest: () => latest.current, settle: settledSkill, finish: answered,
        replace: (left) => { if (left === null) { onClose() } else { flushSync(() => { onChange(left) }) } },
        send: async (clientId) => await saveSkill(draft, expectedAt, clientId)
      })
    } catch (e) {
      if (current()) { setError(message(e)) }
    }
    busy.current = false
    if (current()) { setSaving(false) }
  }
  return (
    <div className="agent-form">
      <Card title={draft.id ? L('ui.skills.skillForm.editName', { name: draft.name }) : L('ui.skills.skillForm.newSkill')}>
        <div className="grid2">
          <Field label={L('ui.skills.skillForm.name')} hint={L('ui.skills.skillForm.shortBecomesSomethingLike')}>
            <input autoFocus value={draft.name} placeholder={L('ui.skills.skillForm.coreTests')} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={L('ui.skills.skillForm.whenToUse')} hint={pg ? undefined : L('ui.skills.skillForm.oneSentenceItGoesInEvery')}>
            <input value={draft.description} placeholder={L('ui.skills.skillForm.whenRunningOrFixingTheCore')} onChange={(e) => set({ description: e.target.value })} />
          </Field>
        </div>
        {draft.source ? (
          <p className="hint">
            {L('ui.skills.skillForm.linkedTo')} <span className="mono">{draft.source}</span>: {L('ui.skills.skillForm.recipeChangesThereAndAgents')}
          </p>
        ) : (
          <>
            <Field label={L('ui.skills.skillForm.instructions')} hint={L('ui.skills.skillForm.stepsInMarkdownExactCommands')}>
              <textarea rows={10} className="mono" value={draft.body} onChange={(e) => set({ body: e.target.value })} />
            </Field>
            {draft.body.length > RECOMMENDED_SKILL_BODY_LENGTH && <p className="hint hint--warn" role="status">{skillLengthNote(draft.body.length)}</p>}
          </>
        )}
        <Field group label={L('ui.skills.skillForm.assignedAgents')} hint={pg ? L('ui.skills.teamSharing') : undefined}>
          <AgentPicker value={draft.agents} onChange={(agents) => set({ agents })} />
        </Field>
        {!saving && sent.size > 0 && (
          <div className="hint hint--warn" role="status">
            {saveWarning(choice)}
            {choice !== 'check' && <button className="text-btn" disabled={scope === null} type="button" onClick={() => { void save(true) }}>{L('ui.formDrafts.check')}</button>}
          </div>
        )}
        {changed === true && <p className="hint hint--warn" role="status">{L('ui.skills.changedSinceOpened')}</p>}
        <div className="row row--between">
          <span className="hint">{draft.id && serves('skillVersions', 'restoreSkill') ? L('ui.skills.skillForm.currentVersionStaysInHistory') : ''}</span>
          <div className="row">
            {error && <span className="field__error" role="alert">{error}</span>}
            <button className="btn btn--sm btn--ghost" onClick={onClose}>
              {L('ui.skills.skillForm.cancel')}
            </button>
            <button className="btn btn--sm btn--primary" disabled={scope === null || saving || (choice !== 'check' && !draft.source && (!draft.name.trim() || !draft.description.trim() || !draft.body.trim()))} type="button" onClick={() => { void save() }}>
              {choiceLabel(choice, draft.id ? L('ui.skills.skillForm.save') : L('ui.skills.skillForm.createSkill'))}
            </button>
          </div>
        </div>
      </Card>
    </div>
  )
}
