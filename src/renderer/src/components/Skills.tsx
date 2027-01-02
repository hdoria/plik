// Skills (spec §18): recipes the agents follow, kept like pages to read. Agents
// propose; I approve, edit, and undo any change from the history.
import { L } from '../../../shared/lang'
import { MAX_SERVER_SKILL_BYTES } from '../../../shared/skills'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  archiveSkill,
  getState,
  archiveSkills,
  selectSkills,
  importSkill,
  subscribe,
  toast,
  loadReport,
  removeSkill,
  useStore,
  type Skill,
  type SkillInput,
  type SkillReport,
  reportAdmin
} from '../store'
import { answerQuestion, questionNow } from '../confirm'
import type { Question } from '../confirm'
import { openedSkill, useFormDraft } from '../form-drafts'
import { closeByItself, useKeyboardPastRole } from '../keep-keyboard'
import { ownClick } from '../repeat-click'
import { onPostgres, serves } from '../served'
import { message } from './Invite'
import { Sheet } from './Pages'
import { AdminOnly } from './People'
import { confirmDialog } from './Dialogs'
import { Icon } from './ui'
import { Modal } from './Modal'
import { result, from, SkillPage } from './skills/SkillPage'
import { Who } from './skills/SkillPeople'
import { BatchPicker } from './skills/BatchPicker'
import { AddFromTerminal } from './skills/SkillImport'
import { Proposal } from './skills/SkillProposal'
import { SkillForm } from './skills/SkillForm'

type Place = { kind: 'list' } | { kind: 'skill'; id: string } | { kind: 'review' }

// Skills are the admins': a member reads them (what the agents follow), changes nothing.
export function SkillsPage({ id }: { id?: string }): ReactNode {
  const admin = useStore(reportAdmin)
  // Here, as the `key` below draws the whole list again, and not only what goes.
  useKeyboardPastRole(admin)
  if (!serves('saveSkill')) return null
  // Discard any draft, archived list and version history on loss of access.
  return <Skills key={admin ? 'manage' : 'read'} admin={admin} at={id} />
}

// What this page asks is for who manages to answer. As someone else takes that role from who is here, it closes with nothing
// done, and the keyboard that was in it goes to the page: also to another one, if they left this one with it open. What
// something else asks by then stays.
async function confirmManaging(question: Question): Promise<boolean> {
  const answer = confirmDialog(question)
  const asked = questionNow()
  const stop = subscribe(() => {
    if (asked !== null && asked === questionNow() && !reportAdmin(getState())) {
      closeByItself(() => { answerQuestion(asked, false) })
    }
  })
  try {
    return await answer
  } finally {
    stop()
  }
}

function Skills({ admin, at }: { admin: boolean; at: string | undefined }): ReactNode {
  const pg = onPostgres()
  const { skills, selected, phase } = useStore((s) => ({
    skills: s.skills, selected: s.selectedSkills, phase: s.skillArchive?.phase
  }))
  const [place, setPlace] = useState<Place>(at === undefined ? { kind: 'list' } : { kind: 'skill', id: at })
  const [requested, setRequested] = useState(at)
  if (requested !== at) {
    setRequested(at)
    if (at !== undefined) { setPlace({ kind: 'skill', id: at }) }
  }
  const [draft, setDraft] = useFormDraft('skill')
  // It is kept outside this page, so the `key` above isn't enough.
  if (!admin && draft) {
    setDraft(null)
  }
  const [adding, setAdding] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [stats, setStats] = useState<SkillReport[]>([])
  useEffect(() => {
    if (admin && !pg) void loadReport().then((r) => setStats(r.skills), () => {})
  }, [skills.length, admin, pg])

  const pending = admin && serves('decideSkill') ? skills.filter((k) => k.state === 'pending') : []
  const active = skills.filter((k) => k.state === 'active')
  const archived = skills.filter((k) => k.state === 'archived')
  const batches = admin && serves('archiveSkill')
  const count = selected.size
  const allSelected = count > 0 && count === active.length
  const busy = !!phase
  const archiving = phase === 'archiving'
  useEffect(() => {
    if (all.current) all.current.indeterminate = count > 0 && !allSelected
  })
  const toggle = (id: string): void => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selectSkills(next)
  }
  const archiveSelection = (): Promise<void> => archiveSkills((count) => confirmManaging({
    title: L('ui.skills.archiveTitle', { count }),
    body: L('ui.skills.archiveBody'),
    confirm: L('ui.skills.archiveSelected')
  }))

  const open = place.kind === 'skill' ? active.find((k) => k.id === place.id) : undefined
  const write = (input: SkillInput, expectedAt?: number): void => {
    setDraft(openedSkill(input, expectedAt))
  }
  const edit = (k: Skill): void => write(
    { id: k.id, name: k.name, description: k.description, body: k.body, agents: k.agents, ...(!pg && k.source ? { source: k.source } : {}) },
    pg ? k.updatedAt : undefined
  )
  const toList = (): void => setPlace({ kind: 'list' })
  const picker = useRef<HTMLInputElement>(null)
  const all = useRef<HTMLInputElement>(null)
  // A server import activates the recipe for everyone before its editor opens.
  const importFile = async (f: File): Promise<void> => {
    if (pg) {
      if (f.name !== 'SKILL.md' || !f.size || f.size > MAX_SERVER_SKILL_BYTES) return toast(L('shared.skills.markdownOnly'))
      const label = L('ui.skills.importMarkdown')
      const ok = await confirmManaging({ title: label, body: L('ui.skills.importEveryone') + '\n\n' + L('ui.skills.teamSharing'), confirm: label })
      if (!ok) return
    }
    const r = new FileReader()
    r.onerror = () => toast(L('ui.fileViewer.iCouldntOpenThisFile'))
    r.onload = () => {
      if (!reportAdmin(getState()) || !serves('importSkill')) return
      void importSkill(f.name, String(r.result).split(',')[1] ?? '').then(edit, (e: unknown) => toast(message(e)))
    }
    r.readAsDataURL(f)
  }
  const remove = async (k: Skill): Promise<void> => {
    const ok = await confirmManaging({
      title: L('ui.skills.deleteTheSkillName', { name: k.name }),
      body: L('ui.skills.itLeavesTheListAndNoAgent'),
      confirm: L('ui.skills.deleteName', { name: k.name }),
      danger: true
    })
    if (ok && reportAdmin(getState()) && serves('removeSkill')) removeSkill(k.id, pg ? k.updatedAt : undefined)
  }

  const form = admin && draft && (
    <Modal usage="skill" title={draft.input.id ? L('ui.skills.editSkill') : L('ui.skills.newSkill')} variant="form" onClose={() => setDraft(null)}>
      <SkillForm key={draft.key} kept={draft} onChange={setDraft} onClose={() => setDraft(null)} />
    </Modal>
  )

  // The form has one place, whatever page is behind it: news of the team takes the skills away until they are read again,
  // and a form drawn somewhere else would start over, with the keyboard on the name.
  const over = (page: ReactNode): ReactNode => (
    <>
      {page}
      {form}
    </>
  )

  if (open)
    return over(<SkillPage skill={open} admin={admin} stat={stats.find((x) => x.skillId === open.id)} onBack={toList} onEdit={() => edit(open)} />)

  if (place.kind === 'review' && pending.length > 0)
    return over(
      <Sheet back={{ label: 'Skills', onClick: toList }} title={L('ui.skills.proposals')} lede={L('ui.skills.proposedByTheAgentsTheyre')}>
        {pending.map((k) => (
          <Proposal key={k.id} proposal={k} />
        ))}
      </Sheet>
    )

  return over(
    <Sheet
      title="Skills"
      lede={L('ui.skills.reusableInstructionsForSpecific')}
      actions={
        admin && (
          <>
            {pg && serves('importSkills') ? <BatchPicker /> : serves('importSkill') && (
              <>
                <input
                  ref={picker}
                  type="file"
                  accept={pg ? '.md' : '.skill,.zip,.md'}
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void importFile(f)
                  }}
                />
                <button className="text-btn" onClick={() => picker.current?.click()}>
                  {pg ? L('ui.skills.importMarkdown') : L('ui.skills.importSkill')}
                </button>
              </>
            )}
            {!pg && (
              <button className="text-btn" onClick={() => setAdding(true)}>
                {L('ui.skills.findExistingSkills')}
              </button>
            )}
            <button className="btn btn--primary btn--sm" onClick={() => write({ name: '', description: '', body: '', agents: [] })}>
              <Icon name="plus" size={14} /> {L('ui.skills.newSkill')}
            </button>
          </>
        )
      }
    >
      {pg && <p className="hint">{L('ui.skills.teamSharing')}</p>}
      {!admin && !pg && <AdminOnly>{L('ui.skills.onlyAnAdminCreatesApproves')}</AdminOnly>}
      {admin && pending.length > 0 && (
        <div className="notice-line">
          <span>
            <b>{pending.length}</b> {pending.length === 1 ? L('ui.skills.proposalFromTheAgentsWaiting') : L('ui.skills.proposalsFromTheAgentsWaiting')}
          </span>
          <button onClick={() => setPlace({ kind: 'review' })}>{L('ui.skills.review')}</button>
        </div>
      )}

      {active.length === 0 ? (
        <div className="read-empty">
          <p>{L('ui.skills.noSkillsInUseYet')}</p>
          {!pg && <p>{L('ui.skills.createASkillImportOneFrom')}</p>}
        </div>
      ) : (
        <section className="read-group">
          <h2>{L('ui.skills.inUse')}</h2>
          {batches && (
            <div className={`skill-selection ${count ? 'is-on' : ''}`}>
              <label>
                <input
                  type="checkbox"
                  data-use="skills_select_all"
                  aria-label={L('ui.skills.selectAll')}
                  checked={allSelected}
                  ref={all}
                  disabled={busy}
                  onChange={() => selectSkills(new Set(allSelected ? [] : active.map((k) => k.id)))}
                />
                {!count && L('ui.skills.selectAll')}
              </label>
              <span className="skill-selection__count" role="status">
                {archiving ? L('ui.skills.archiving') : count > 0 && L('ui.skills.selectedCount', { count })}
              </span>
              {count > 0 && (
                <>
                  <button className="text-btn" disabled={busy} onClick={() => (selectSkills(new Set()), all.current?.focus())}>
                    {L('ui.skills.clearSelection')}
                  </button>
                  <button className="btn btn--sm" disabled={busy} aria-busy={archiving} onClick={() => void archiveSelection()}>
                    {L('ui.skills.archiveSelected')}
                  </button>
                </>
              )}
            </div>
          )}
          {active.map((k) => (
            <div className="skill-row" key={k.id}>
              {batches && (
                <label className="skill-row__pick">
                  <input
                    type="checkbox"
                    data-use="skills_select"
                    aria-label={L('ui.skills.selectSkill', { name: k.name })}
                    checked={selected.has(k.id)}
                    disabled={busy}
                    onChange={() => toggle(k.id)}
                  />
                </label>
              )}
              <button className="skill-line" onClick={() => setPlace({ kind: 'skill', id: k.id })}>
                <span className="skill-line__body">
                  <strong>{k.name}</strong>
                  <span className="skill-line__desc">{k.description}</span>
                  <span className="skill-line__meta">
                    <Who ids={k.agents} />
                    {!pg && <> · {result(stats.find((x) => x.skillId === k.id))}</>} · {from(k)}
                  </span>
                </span>
                <Icon name="chevron" size={14} />
              </button>
            </div>
          ))}
        </section>
      )}

      {admin && archived.length > 0 && (
        <section className="read-group">
          <h2>
            <button onClick={() => setShowArchived(!showArchived)}>
              {L('ui.skills.archived')} ({archived.length}) {showArchived ? '▾' : '▸'}
            </button>
          </h2>
          {showArchived &&
            archived.map((k) => (
              <div key={k.id} className="skill-line skill-line--off">
                <span className="skill-line__body">
                  <strong>{k.name}</strong>
                  <span className="skill-line__desc">{k.description}</span>
                </span>
                {serves('archiveSkill') && (
                  <button className="text-btn" onClick={ownClick(() => archiveSkill(k.id, false, pg ? k.updatedAt : undefined))}>
                    {L('ui.skills.reactivate')}
                  </button>
                )}
                {serves('removeSkill') && (
                  <button className="text-btn" onClick={() => void remove(k)}>
                    {L('ui.skills.delete')}
                  </button>
                )}
              </div>
            ))}
        </section>
      )}

      {adding && !pg && <AddFromTerminal onClose={() => setAdding(false)} />}
    </Sheet>
  )
}
