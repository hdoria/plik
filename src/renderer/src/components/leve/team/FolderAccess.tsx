// "Quem entra em <pasta>": who sees and who changes what is in a folder, as Leve asks it. People one by
// one (and the whole company at once), colleagues by area, and whether what a colleague keeps there waits
// for a yes. The same rule as Completo's dialog (components/docs/DocAccess.tsx, src/shared/doc-access.ts);
// what this sheet doesn't show (a colleague picked alone) is kept as it was. It shows the folder as it is now, with the
// marks made here on it, and saves only those. Only whoever looks after the Tucano gets here, and the core checks
// again. Here too: a new folder.
import { useMemo, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { approvalNeeded, effectiveAccess } from '../../../../../shared/doc-access'
import { noAccess, type DocFolder } from '../../../../../shared/docs'
import { changeBetween } from '../../../../../shared/folder-change'
import { isTeam } from '../../../../../shared/types'
import { createFolderOnce } from '../../../made-once'
import { call } from '../../../rpc'
import { toast, useStore } from '../../../store'
import { useFolderMarks } from '../../../folder-marks'
import { radioKeys } from '../../../radio-keys'
import { message as errorText } from '../../Invite'
import { Toggle } from '../../Pages'
import { Icon } from '../../ui'
import { useNextFocus } from '../use-next-focus'
import { PersonFace, Sheet, firstName, personLine } from './bits'
import { accessRows, accessToSave, areasOf, type AccessPick, type Step } from './shared-data'

const PEOPLE = (): [string, string, string] => [L('ui.leve.team.folderAccess.cantSee'), L('ui.leve.team.folderAccess.sees'), L('ui.leve.team.folderAccess.edits')]
const COLLEAGUES = (): [string, string, string] => [L('ui.leve.team.folderAccess.cantRead'), L('ui.leve.team.folderAccess.reads'), L('ui.leve.team.folderAccess.readsAndKeeps')]

// One of three, picked with a click. What the row above already gives can't be taken away here. The arrows only move:
// who gets into a folder is a permission.
function Steps({ labels, value, floor = 0, label, onChange }: { labels: [string, string, string]; value: Step; floor?: Step; label: string; onChange: (step: Step) => void }): ReactNode {
  return (
    <span className="lvt-seg" role="radiogroup" {...radioKeys('moves')} aria-label={label}>
      {labels.map((text, i) => (
        <button key={i} type="button" role="radio" aria-checked={i === value} disabled={i < floor} className={i === value ? 'is-on' : ''} onClick={() => onChange(i as Step)}>
          {text}
        </button>
      ))}
    </span>
  )
}

const list = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} ${L('ui.leve.team.folderAccess.and')} ${xs[xs.length - 1]}`)

export function FolderAccessSheet({ folder: opened, folders, onClose }: { folder: DocFolder; folders: DocFolder[]; onClose: () => void }): ReactNode {
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const agents = useStore((s) => s.agents)
  const areas = useMemo(() => areasOf(agents), [agents])
  // As it is now: someone else may change it while the sheet is open.
  const folder = folders.find((f) => f.id === opened.id) ?? opened
  const parent = folder.parentId ? folders.find((f) => f.id === folder.parentId) : undefined
  const here = useMemo(() => effectiveAccess(folders, folder.id).access, [folders, folder.id])
  const above = useMemo(() => (folder.parentId ? effectiveAccess(folders, folder.parentId).access : noAccess()), [folders, folder.parentId])
  const follows = folder.access === null && !!folder.parentId
  // "Follow again" was picked: the marks begin from what the folder above says.
  const [again, setAgain] = useState(false)
  const from = again ? above : here
  const { draft, mark, clear } = useFolderMarks(from)
  // What Done saves. A folder inside another follows the one above until something changes here, and again once it is
  // changed back: it is said on the sheet as it will be saved.
  const rowsChanged = changeBetween(from, accessToSave(draft, from))
  const follow = (again || follows) && !rowsChanged
  const accessChange = again && !follows ? { ...rowsChanged, follows: true } : rowsChanged
  // A folder above that asks for approval asks for it here too: this one can't switch it off.
  const forced = !!folder.parentId && approvalNeeded(folders, folder.parentId)
  const [asks, setAsks] = useState<boolean>()
  const approval = asks ?? folder.needsApproval
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const next = useNextFocus()

  const rows = accessRows(draft, people, areas)
  const pick = (p: AccessPick): void => {
    const now = accessRows(from, people, areas)
    const had = p.row === 'person' ? now.people : now.areas
    mark(p, 'id' in p ? had.find((r) => r.id === p.id)?.step : undefined)
    setError('')
  }
  const person = (id: string): (typeof people)[number] | undefined => people.find((p) => p.id === id)
  const staff = people.filter((p) => p.role !== 'member').sort((a, b) => Number(b.id === you) - Number(a.id === you))
  const always = list(staff.map((p) => (p.id === you ? L('ui.leve.team.folderAccess.you') : firstName(p.name))))
  const inArea = new Set(areas.flatMap((a) => a.members.map((m) => m.id)))
  const loose = agents.filter((a) => isTeam(a) && !inArea.has(a.id)).length

  const save = (): void => {
    if (busy) return
    const approvalChanged = approval !== folder.needsApproval
    if (!accessChange && !approvalChanged) return onClose()
    setBusy(true)
    call('docFolderSave', { id: folder.id, ...(accessChange ? { accessChange } : {}), ...(approvalChanged ? { needsApproval: approval } : {}) }).then(
      () => {
        toast(L('ui.leve.team.folderAccess.doneTheFolderNameNowWorks', { name: folder.name }))
        onClose()
      },
      (e: unknown) => {
        setError(errorText(e))
        setBusy(false)
      }
    )
  }

  return (
    <Sheet
      id="lvt-folder-access"
      title={L('ui.leve.team.folderAccess.whoGetsIntoName', { name: folder.name })}
      lead={L('ui.leve.team.folderAccess.itHoldsForTheFolderAndEverything', { hasAlways: !!always, always })}
      onClose={onClose}
    >
      {parent && (
        <p className="lvt-acc__follow">
          {follow ? (
            <span ref={next} tabIndex={-1}>
              {L('ui.leve.team.folderAccess.todayItFollowsTheFolderAbove', { name: parent.name })}
            </span>
          ) : (
            <>
              {L('ui.leve.team.folderAccess.thisFolderHasItsOwnRule')}{' '}
              <button
                ref={next}
                type="button"
                className="lv-link"
                onClick={() => {
                  clear()
                  setAgain(!follows)
                }}
              >
                {L('ui.leve.team.folderAccess.followNameAgain', { name: parent.name })}
              </button>
            </>
          )}
        </p>
      )}

      <section className="lvt-acc">
        <h3 className="lvt-acc__title">{L('ui.leve.team.folderAccess.people')}</h3>
        <div className="lvt-acc__list">
          <div className="lvt-acc__row">
            <span className="lvt-face lvt-acc__all" aria-hidden>
              {people.length}
            </span>
            <span className="lvt-acc__who">
              <strong>{L('ui.leve.team.folderAccess.wholeCompany')}</strong>
              <span>{L('ui.leve.team.folderAccess.holdsForWhoeverIsNotOnThe')}</span>
            </span>
            <Steps label={L('ui.leve.team.folderAccess.wholeCompany')} labels={PEOPLE()} value={rows.everyone} onChange={(step) => pick({ row: 'everyone', step })} />
          </div>
          {rows.people.map((r) => {
            const p = person(r.id)
            if (!p) return null
            return (
              <div key={r.id} className="lvt-acc__row">
                <PersonFace id={p.id} name={p.name} size={30} />
                <span className="lvt-acc__who">
                  <strong>{p.name}</strong>
                  <span>{personLine(p)}</span>
                </span>
                <Steps label={p.name} labels={PEOPLE()} value={r.step} floor={r.floor} onChange={(step) => pick({ row: 'person', id: r.id, step })} />
              </div>
            )
          })}
        </div>
      </section>

      <section className="lvt-acc">
        <h3 className="lvt-acc__title">{L('ui.leve.team.folderAccess.colleaguesByArea')}</h3>
        <div className="lvt-acc__list">
          <div className="lvt-acc__row">
            <span className="lvt-acc__who">
              <strong>{L('ui.leve.team.folderAccess.everyColleague')}</strong>
              <span>{L('ui.leve.team.folderAccess.alsoHoldsForWhoeverComes')}</span>
            </span>
            <Steps label={L('ui.leve.team.folderAccess.everyColleague')} labels={COLLEAGUES()} value={rows.allAgents} onChange={(step) => pick({ row: 'allAgents', step })} />
          </div>
          {rows.areas.map((r) => {
            const area = areas.find((a) => a.id === r.id)
            if (!area) return null
            return (
              <div key={r.id} className="lvt-acc__row">
                <span className="lvt-acc__who">
                  <strong>{area.name}</strong>
                  <span>{list(area.members.map((m) => m.name))}</span>
                </span>
                <Steps label={L('ui.leve.team.folderAccess.colleaguesOfName', { name: area.name })} labels={COLLEAGUES()} value={r.step} floor={r.floor} onChange={(step) => pick({ row: 'area', id: r.id, step })} />
              </div>
            )
          })}
        </div>
        <span className="lvt-acc__hint">
          {L('ui.leve.team.folderAccess.colleagueWorkingForSomeone')}
          {loose > 0 && ` ${L('ui.leve.team.folderAccess.colleagueInNoAreaGetsInOnly')}`}
        </span>
      </section>

      <label className="lvt-acc__approval lvt-switch">
        <span className="lvt-acc__who">
          <strong>{L('ui.leve.team.folderAccess.askForApprovalInThisFolder')}</strong>
          <span>
            {forced
              ? L('ui.leve.team.folderAccess.folderAboveAlreadyAsksWhat')
              : approval
                ? L('ui.leve.team.folderAccess.whatAColleagueKeepsHereWaits')
                : L('ui.leve.team.folderAccess.whatAColleagueKeepsHereHolds')}
          </span>
        </span>
        <Toggle on={forced || approval} disabled={forced} onChange={(on) => { setAsks(on === folder.needsApproval ? undefined : on) }} label={L('ui.leve.team.folderAccess.askForApprovalInThisFolder')} />
      </label>

      {error && <p className="lv-field__bad">{error}</p>}
      <div className="lvt-acc__foot">
        <span className="lvt-acc__out">
          <Icon name="lock" size={13} /> {L('ui.leve.team.folderAccess.whoeverIsLeftOutCantFind')}
        </span>
        <button type="button" className="lv-btn lv-btn--go lv-btn--tall" disabled={busy} onClick={save}>
          {busy ? L('ui.leve.team.folderAccess.saving') : L('ui.leve.team.folderAccess.done')}
        </button>
      </div>
    </Sheet>
  )
}

// A new folder at the top: it starts closed (only whoever looks after the Tucano sees it), and the next
// thing asked is who gets in.
export function FolderNewSheet({ onClose, onMade }: { onClose: () => void; onMade: (folder: DocFolder) => void }): ReactNode {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const make = (): void => {
    if (!name.trim() || busy) return
    setBusy(true)
    createFolderOnce(null, name.trim()).then(
      (f) => onMade(f),
      (e: unknown) => {
        setError(errorText(e))
        setBusy(false)
      }
    )
  }
  return (
    <Sheet id="lvt-folder-new" title={L('ui.leve.team.folderAccess.newFolder')} lead={L('ui.leve.team.folderAccess.itStartsClosedOnlyWhoLooks')} onClose={onClose} form={make}>
      <label className="lv-field">
        <span>{L('ui.leve.team.folderAccess.folderName')}</span>
        <input autoFocus value={name} maxLength={80} placeholder={L('ui.leve.team.folderAccess.eGFinance')} onChange={(e) => (setName(e.target.value), setError(''))} />
      </label>
      {error && <p className="lv-field__bad">{error}</p>}
      <div className="lv-sheet__actions">
        <button type="button" className="lv-btn lv-btn--tall" onClick={onClose}>
          {L('ui.leve.team.folderAccess.notNow')}
        </button>
        <button type="submit" className="lv-btn lv-btn--go lv-btn--tall" disabled={!name.trim() || busy}>
          {L('ui.leve.team.folderAccess.makeTheFolder')}
        </button>
      </div>
    </Sheet>
  )
}
