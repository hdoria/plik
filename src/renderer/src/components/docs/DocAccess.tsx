// "Quem entra em <pasta>": who sees and who changes what is in a folder, people and agents, with the
// result said in plain words as it is picked. It shows the folder as it is now, with what was picked here on it, and
// saves only that. Only an owner or an admin gets here; the core checks again.
// On PostgreSQL agents only read a team folder, every agent or one by one, and nothing is said for a sector.
import { useMemo, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { accessInWords, effectiveAccess } from '../../../../shared/doc-access'
import { noAccess, type DocFolder, type DocsTree, type FolderAccess } from '../../../../shared/docs'
import { changeBetween } from '../../../../shared/folder-change'
import { headsOf, reportsOf, sectorName } from '../../../../shared/org'
import { useFolderMarks } from '../../folder-marks'
import { call } from '../../rpc'
import { onPostgres } from '../../served'
import { initials, isTeam, toast, useStore, type Agent } from '../../store'
import { message } from '../Invite'
import { stepOf, type AccessPick, type Step } from '../leve/team/shared-data'
import { Modal } from '../Modal'
import { AgentAvatar, Icon, MeAvatar } from '../ui'
import { AccessPill, type PillTone } from '../AccessPill'

// A choice of three (or two: no or read), the first one being "no": the level as a pill, the choices in its menu.
const TONES: PillTone[] = ['off', 'read', 'write']
const STEPS: Step[] = [0, 1, 2]
function Seg({ labels, value, onChange, floor = 0, label }: { labels: string[]; value: number; onChange: (step: Step) => void; floor?: number; label: string }): ReactNode {
  return <AccessPill value={String(value)} label={label} options={labels.map((l, i) => ({ value: String(i), label: l, tone: TONES[i]!, disabled: i < floor }))} onChange={(v) => onChange(STEPS.find((step) => String(step) === v) ?? 0)} />
}

const PEOPLE = (): [string, string, string] => [L('ui.docs.docAccess.cantSee'), L('ui.docs.docAccess.sees'), L('ui.docs.docAccess.edits')]
const AGENTS = (): string[] => (onPostgres() ? [L('ui.docs.docAccess.cantRead'), L('ui.docs.docAccess.reads')] : [L('ui.docs.docAccess.cantRead'), L('ui.docs.docAccess.reads'), L('ui.docs.docAccess.readsAndSaves')])

// What a folder gives an agent, its own row and the ones it comes under counted.
const agentIn = (access: FolderAccess, head: Agent | undefined, a: Agent): number => Math.max(a.testing ? 0 : stepOf(access.allAgents), stepOf(access.agents[a.id]), head ? stepOf(access.sectors[head.id]) : 0)

export function DocAccessDialog({ folder, tree, onClose }: { folder: DocFolder; tree: DocsTree; onClose: () => void }): ReactNode {
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const agents = useStore((s) => s.agents.filter(isTeam))
  const here = useMemo(() => effectiveAccess(tree.folders, folder.id), [tree, folder.id])
  const up = useMemo(() => (folder.parentId ? effectiveAccess(tree.folders, folder.parentId).access : noAccess()), [tree, folder.parentId])
  const follows = folder.access === null && !!folder.parentId
  const { draft, mark, clear } = useFolderMarks(here.access)
  const rows = changeBetween(here.access, draft)
  // What was picked for "the same access as the folder above", while it isn't what the folder does. Someone picked here
  // keeps the list open even if the folder starts to follow the one above meanwhile.
  const [asked, setAsked] = useState<boolean>()
  const inherit = asked ?? (follows && !rows)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inheritIs = (on: boolean): void => {
    if (on && follows) {
      clear()
    }
    setAsked(on === follows ? undefined : on)
  }
  const pick = (p: AccessPick, had?: number): void => (mark(p, had), setError(''))

  // A personal folder is never shared.
  if (here.privateTo)
    return (
      <Modal usage="document" title={L('ui.docs.docAccess.whoGetsIntoName', { name: folder.name })} onClose={onClose}>
        <p className="modal__lead">{L('ui.docs.docAccess.onlyYouCanSeeThisFolder')}</p>
        <footer className="modal__foot">
          <span className="grow" />
          <button className="btn btn--primary btn--sm" onClick={onClose}>
            {L('ui.docs.docAccess.gotIt')}
          </button>
        </footer>
      </Modal>
    )

  // PostgreSQL says nothing for a sector: every agent stands on its own there.
  const heads = onPostgres() ? [] : headsOf(agents)
  const sectors = heads.map((head) => ({ head, members: [head, ...reportsOf(agents, head.id)].filter(isTeam) }))
  const inSector = new Set(sectors.flatMap((s) => s.members.map((m) => m.id)))
  const loose = agents.filter((a) => !inSector.has(a.id))

  const members = people.filter((p) => p.role === 'member')
  const staff = people.filter((p) => p.role !== 'member')
  const everyone = stepOf(draft.everyone)
  const level = (id: string): number => Math.max(everyone, stepOf(draft.people[id]))
  const allAgents = stepOf(draft.allAgents)
  const agentLevel = (head: Agent | undefined, a: Agent): number => agentIn(draft, head, a)
  // What the folder gives now, without what was picked here.
  const now = here.access

  const shown = inherit ? up : draft
  const words = accessInWords(shown, { people, agents: agents.map((a) => ({ id: a.id, name: a.name, sectorName: heads.some((h) => h.id === a.id) ? a.sectorName : undefined })), me: you })
  // What Save sends: only the rows picked here. A folder that stops following the one above says its own from then on.
  const accessChange = inherit ? (follows ? undefined : { follows: true }) : follows ? { ...rows, follows: false } : rows

  const save = (): void => {
    if (!accessChange) {
      return
    }
    setBusy(true)
    call('docFolderSave', { id: folder.id, accessChange }).then(
      () => (toast(L('ui.docs.docAccess.accessSaved')), onClose()),
      (e: unknown) => (setError(message(e)), setBusy(false))
    )
  }

  const sectorRow = (head: Agent, list: Agent[]): ReactNode => {
    const names = list.filter((m) => m.id !== head.id).map((m) => m.name)
    const isOpen = open[head.id] ?? false
    return (
      <div key={head.id} className="dc-acc-sector">
        <div className="dc-acc">
          <AgentAvatar agent={head} size={26} still />
          <span className="dc-acc__who">
            {sectorName(head, L('ui.docs.docAccess.sectorOf'))}
            <span>{names.length ? L('ui.docs.docAccess.nameAndNamescountMore', { name: head.name, namesCount: names.length, names: (names.length === 1) ? names[0] : undefined }) : head.name}</span>
          </span>
          <Seg label={sectorName(head, L('ui.docs.docAccess.sectorOf'))} labels={AGENTS()} value={Math.max(allAgents, stepOf(draft.sectors[head.id]))} floor={allAgents} onChange={(step) => pick({ row: 'area', id: head.id, step }, Math.max(stepOf(now.allAgents), stepOf(now.sectors[head.id])))} />
        </div>
        {list.length > 1 && (
          <button type="button" className="text-btn dc-acc__more" aria-expanded={isOpen} onClick={() => setOpen({ ...open, [head.id]: !isOpen })}>
            {isOpen ? L('ui.docs.docAccess.close') : L('ui.docs.docAccess.pickAgentByAgent')}
          </button>
        )}
        {isOpen && list.map((a) => agentRow(head, a))}
      </div>
    )
  }
  const agentRow = (head: Agent | undefined, a: Agent): ReactNode => (
    <div key={a.id} className="dc-acc dc-acc--agent">
      <AgentAvatar agent={a} size={22} still />
      <span className="dc-acc__who">
        {a.name}
        {a.testing && agentLevel(head, a) < allAgents && <span className="dc-acc__why">{L('ui.docs.docAccess.inTest')}</span>}
      </span>
      <Seg label={a.name} labels={AGENTS()} value={agentLevel(head, a)} floor={head ? stepOf(draft.sectors[head.id]) : 0} onChange={(step) => pick({ row: 'agent', id: a.id, step }, agentIn(now, head, a))} />
    </div>
  )

  return (
    <Modal usage="document" title={L('ui.docs.docAccess.whoGetsIntoName', { name: folder.name })} onClose={onClose} className="dc-access">
      <p className="modal__lead">{L('ui.docs.docAccess.appliesToTheFolderAndEverything')}</p>

      {folder.parentId && (
        <label className="dc-inherit">
          <input type="checkbox" checked={inherit} onChange={(e) => inheritIs(e.target.checked)} />
          <span>
            <strong>{L('ui.docs.docAccess.useTheSameAccessAsTheFolder')}</strong>
            <span>{L('ui.docs.docAccess.ifTheOneAboveChangesThis')}</span>
          </span>
        </label>
      )}

      {!inherit && (
        <div className="dc-access__body">
          <h4 className="dc-eyebrow">{L('ui.docs.docAccess.people')}</h4>
          {staff.map((p) => (
            <div key={p.id} className="dc-acc">
              <MeAvatar initials={initials(p.name)} picture={p.picture} size={26} />
              <span className="dc-acc__who">
                {p.name}
                <span>{p.role === 'owner' ? L('ui.docs.docAccess.ownerAlwaysSeesEverything') : L('ui.docs.docAccess.adminAlwaysSeesEverything')}</span>
              </span>
              <span className="chip">{L('ui.docs.docAccess.everything')}</span>
            </div>
          ))}
          <div className="dc-acc">
            <span className="dc-acc__ico">
              <Icon name="users" size={14} />
            </span>
            <span className="dc-acc__who">
              {L('ui.docs.docAccess.wholeTeam')}
              <span>{L('ui.docs.docAccess.everyPersonAtOnce')}</span>
            </span>
            <Seg label={L('ui.docs.docAccess.wholeTeam')} labels={PEOPLE()} value={everyone} onChange={(step) => pick({ row: 'everyone', step })} />
          </div>
          {members.map((p) => (
            <div key={p.id} className="dc-acc">
              <MeAvatar initials={initials(p.name)} picture={p.picture} size={26} />
              <span className="dc-acc__who">{p.id === you ? L('ui.docs.docAccess.nameYou', { name: p.name }) : p.name}</span>
              <Seg label={p.name} labels={PEOPLE()} value={level(p.id)} floor={everyone} onChange={(step) => pick({ row: 'person', id: p.id, step }, Math.max(stepOf(now.everyone), stepOf(now.people[p.id])))} />
            </div>
          ))}

          <>
            <h4 className="dc-eyebrow">{L('ui.docs.docAccess.agents')}</h4>
            <div className="dc-acc">
              <span className="dc-acc__ico">
                <Icon name="zap" size={14} />
              </span>
              <span className="dc-acc__who">
                {L('ui.docs.docAccess.allAgents')}
                <span>{L('ui.docs.docAccess.alsoAppliesToAgentsCreated')}</span>
              </span>
              <Seg label={L('ui.docs.docAccess.allAgents')} labels={AGENTS()} value={allAgents} onChange={(step) => pick({ row: 'allAgents', step })} />
            </div>
            {sectors.length === 0 && loose.length === 0 && <p className="muted small">{L('ui.docs.docAccess.thereAreNoAgentsYetTheyShow')}</p>}
            {sectors.map(({ head, members: list }) => sectorRow(head, list))}
            {onPostgres() && loose.map((a) => agentRow(undefined, a))}
            {loose.length > 0 && !onPostgres() && (
              <div className="dc-acc-sector">
                <button type="button" className="text-btn dc-acc__more" aria-expanded={open['_loose'] ?? false} onClick={() => setOpen({ ...open, _loose: !open['_loose'] })}>
                  {open['_loose'] ? L('ui.docs.docAccess.closeTheOtherAgents') : L('ui.docs.docAccess.otherAgentsLoosecount', { looseCount: loose.length })}
                </button>
                {open['_loose'] && loose.map((a) => agentRow(undefined, a))}
              </div>
            )}
          </>
        </div>
      )}

      <div className="dc-plain" aria-live="polite">
        <Icon name="eye" size={14} />
        <span>
          {inherit && L('ui.docs.docAccess.itWillFollowTheFolderAbove')}
          {words}
          {!inherit && <> {L('ui.docs.docAccess.whoeverIsLeftOutCantFind')}</>}
        </span>
      </div>
      {error && <p className="note note--error">{error}</p>}
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {L('ui.docs.docAccess.cancel')}
        </button>
        <button className="btn btn--primary btn--sm" disabled={busy || !accessChange} onClick={save}>
          {busy ? L('ui.docs.docAccess.saving') : L('ui.docs.docAccess.save')}
        </button>
      </footer>
    </Modal>
  )
}
