// Team history in People and roles. Names come only from the people this reader sees now, the
// suspended accounts and the last 30 days of departures. No old id stands in for a missing name.
// The server sends only the details an entry may show.
// While it is asked again who reads them (`confirmed`), none of that is on the page nor kept: Cards goes with all it has.
// What stays is what the reader chose, how far down they had read, where the keyboard was, and whose data they deleted, to
// say so once their name comes back.
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { AI_CATALOG, isAiProvider } from '../../../shared/ai-providers'
import { L, locale } from '../../../shared/lang'
import type { PersonView } from '../../../shared/people-view'
import type { Result } from '../../../shared/rpc'
import type { ActivityEntry } from '../../../shared/types'
import { productName } from '../brand'
import { readAgain } from '../read-again'
import { call } from '../rpc'
import { NoAnswer } from '../rpc-errors'
import { roomSize } from '../room-size'
import { serves } from '../served'
import { roleLabel, useStore } from '../store'
import { NO_ACTIVITY_YET, readActivity } from '../team-activity'
import type { ActivityChoice, ActivityReader, ActivityShown } from '../team-activity'
import { NoAnswerCame, useLeaving, WhatCame } from './agent-answer'
import { Kept, useKeptPlace } from './kept-place'
import type { KeptPlace } from './kept-place'
import { Modal } from './Modal'
import { Card } from './Pages'
import { tokens } from './ui'

function When({ at }: { at: number }): ReactNode {
  const date = new Date(at)
  return (
    <time className="muted small" dateTime={date.toISOString()}>
      {date.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  )
}

function Status({ busy }: { busy: boolean }): ReactNode {
  return <p role="status" className="muted small">{busy ? L('ui.account.loading') : L('ui.people.nothingHereYet')}</p>
}

// What someone approved of an agent, by the tool it proposed.
const APPROVED: Record<string, string> = {
  create_document: 'ui.teamHistory.approvedDocument',
  create_wiki_page: 'ui.teamHistory.approvedPage',
  edit_wiki_page: 'ui.teamHistory.approvedPageEdit',
  remember: 'ui.teamHistory.approvedMemory',
  use_network: 'ui.teamHistory.approvedNetwork'
}

// Why the link for several people stopped, when nobody asked for that alone: what the person of the entry did.
const SHARED_INVITE_CLOSED: Record<string, string> = {
  maker: 'ui.teamHistory.sharedInviteStoppedMaker',
  'person-gone': 'ui.teamHistory.sharedInviteStoppedPersonGone',
  replaced: 'ui.teamHistory.sharedInviteReplaced'
}

// Its name and the agent's are kept with the entry: either may be gone since.
function connectorChange(kind: `connector.${string}`, { name, ...d }: { agent: string; before: string; edited: string; level: string; name: string; on: string; origin: string; outcome: string; routine: string; screen: string; tool: string; was: string }): string {
  switch (kind) {
    case 'connector.connected': {
      return L('ui.teamHistory.connectedService', { name })
    }
    case 'connector.reconnected': {
      return L('ui.teamHistory.reconnectedService', { name })
    }
    case 'connector.updated': {
      return L('ui.teamHistory.updatedService', { name })
    }
    case 'connector.checked': {
      return L('ui.teamHistory.checkedService', { name })
    }
    case 'connector.renamed': {
      return L('ui.teamHistory.renamedService', { name, was: d.was })
    }
    case 'connector.removed': {
      return L('ui.teamHistory.removedService', { name })
    }
    case 'connector.screens': {
      return d.on === 'yes' ? L('ui.teamHistory.allowedScreens', { name, origin: d.origin }) : L('ui.teamHistory.stoppedScreens', { name })
    }
    case 'connector.used': {
      if (d.screen !== '') {
        return L('ui.teamHistory.usedScreen', { agent: d.agent, name, tool: d.tool })
      }
      return L(d.routine === '' ? 'ui.teamHistory.usedService' : 'ui.teamHistory.routineUsedService', { agent: d.agent, name, tool: d.tool })
    }
    case 'connector.action': {
      const what = L('ui.teamHistory.serviceAction', { agent: d.agent, name, outcome: d.outcome, tool: d.tool })
      const how = d.edited === '' ? what : L('ui.teamHistory.withOwnWords', { what })
      const from = d.routine === '' ? how : L('ui.teamHistory.fromRoutine', { what: how })
      if (d.screen !== '') {
        return L('ui.teamHistory.fromScreen', { what: from })
      }
      return d.before === '' ? from : L('ui.teamHistory.cameBefore', { before: d.before, what: from })
    }
    default: {
      return L('ui.teamHistory.serviceAccess', { agent: d.agent, level: d.level, name })
    }
  }
}

// As a service's: both names are kept with the entry.
function browserChange(kind: `browser.${string}`, { agent, name, self }: { agent: string; name: string; self: string }): string {
  switch (kind) {
    case 'browser.created': {
      return L('ui.teamHistory.createdBrowser', { agent, name })
    }
    case 'browser.access': {
      return L('ui.teamHistory.browserAccess', { agent, name, self })
    }
    case 'browser.removed': {
      return L('ui.teamHistory.removedBrowser', { agent, name })
    }
    case 'browser.taken': {
      return L('ui.teamHistory.tookBrowser', { agent, name })
    }
    default: {
      return L('ui.teamHistory.changedBrowser', { agent, name })
    }
  }
}

const DESK_WORDS = {
  'desk.opened': 'ui.teamHistory.openedDesk',
  'desk.taken': 'ui.teamHistory.tookDesk',
  'desk.erased': 'ui.teamHistory.erasedDesk',
  'desk.watched': 'ui.teamHistory.watchedDesk'
} as const

// Undefined when the entry lacks a name it is about.
function computerChange(kind: string, { agent, level, name, network }: { agent: string | undefined; level: string | undefined; name: string | undefined; network: string | undefined }): string | undefined {
  if (kind === 'computer.access') {
    return agent === undefined ? undefined : L('ui.teamHistory.computerAccess', { agent, level: level ?? '' })
  }
  if (name === undefined) {
    return undefined
  }
  if (kind === 'computer.used') {
    return agent === undefined ? undefined : L(network === undefined ? 'ui.teamHistory.usedComputer' : 'ui.teamHistory.usedComputerOnline', { agent, name })
  }
  return kind === 'computer.connected' ? L('ui.teamHistory.connectedComputer', { name }) : L('ui.teamHistory.removedComputer', { name })
}

function change(e: ActivityEntry, names: Map<string, string>): string {
  const who = (e.target && names.get(e.target)) || L('ui.people.someone')
  const base = e.kind === 'person.role' ? e.detail?.to : e.detail?.role
  const role = base === 'admin' || base === 'member' ? roleLabel(base).toLowerCase() : undefined
  const text = (key: string): string | undefined => (typeof e.detail?.[key] === 'string' ? (e.detail[key] as string) : undefined)
  const [name, folder] = [text('name'), text('folder')]
  const shared = e.detail?.scope === 'channel'
  const provider = text('provider')
  const aiProvider = isAiProvider(provider) ? AI_CATALOG[provider].name : ''
  switch (e.kind) {
    case 'person.joined':
      if (role !== undefined && e.detail?.shared === true) {
        return L('ui.teamHistory.joinedBySharedInvite', { role })
      }
      return role ? L('ui.people.joinedAsRole', { role }) : L('ui.leve.team.sharedData.joinedTucano')
    case 'person.removed':
      return L('ui.people.removedNamed', { named: who })
    case 'person.suspended':
      return L('ui.teamHistory.suspended', { who })
    case 'person.reactivated':
      return L('ui.teamHistory.reactivated', { who })
    case 'person.left':
      return L('ui.teamHistory.left')
    case 'person.purged':
      return L('ui.teamHistory.purged', { who })
    case 'person.renamed':
      return L('ui.teamHistory.renamed', { who })
    case 'person.email': {
      return L('ui.teamHistory.email')
    }
    case 'person.company_linked': {
      return L('ui.teamHistory.companyLinked')
    }
    case 'person.company_unlinked': {
      return L('ui.teamHistory.companyUnlinked')
    }
    case 'company.connected': {
      return L('ui.teamHistory.companyConnected', { issuer: text('issuer') ?? '' })
    }
    case 'company.disconnected': {
      return L('ui.teamHistory.companyDisconnected')
    }
    case 'person.role':
      return role ? L('ui.people.changedWhoSRoleToRole', { who, role }) : L('ui.teamHistory.updated')
    case 'person.roles':
      return L('ui.teamHistory.changedRoles', { who })
    case 'person.access':
      return L('ui.teamHistory.changedAccess', { who })
    case 'role.created':
      return L('ui.teamHistory.createdRole')
    case 'role.updated':
      return L('ui.teamHistory.changedRole')
    case 'role.deleted':
      return L('ui.teamHistory.deletedRole')
    case 'members.permissions':
      return L('ui.teamHistory.defaults')
    case 'invite.created':
      return role ? L('ui.people.createdARoleInvite', { role }) : L('ui.teamHistory.updated')
    case 'invite.revoked':
      return L('ui.people.revokedAnInvite')
    case 'invite.renewed':
      return L('ui.teamHistory.renewed')
    case 'shared_invite.created': {
      return L('ui.teamHistory.sharedInviteCreated')
    }
    case 'shared_invite.closed': {
      return L(SHARED_INVITE_CLOSED[text('reason') ?? ''] ?? 'ui.teamHistory.sharedInviteClosed')
    }
    case 'agent.created':
      return `${L('ui.people.created')} ${L('ui.people.agent')}`
    case 'agent.updated':
      return `${L('ui.people.changed')} ${L('ui.people.agent')}`
    case 'agent.archived':
      return `${L('ui.people.archived')} ${L('ui.people.agent')}`
    case 'agent.deleted':
      return `${L('ui.people.deleted')} ${L('ui.people.agent')}`
    case 'agent.restored':
      return `${L('ui.people.restored')} ${L('ui.people.agent')}`
    case 'agent.released': {
      return L('ui.teamHistory.releasedAgent')
    }
    case 'agent.paused': {
      return L('ui.teamHistory.pausedAgents')
    }
    case 'agent.resumed': {
      return L('ui.teamHistory.resumedAgents')
    }
    case 'agent.proposal': {
      const what = L(APPROVED[text('tool') ?? ''] ?? 'ui.teamHistory.approvedTask', { agent: text('agent') ?? L('ui.people.agent') })
      const how = text('edited') === undefined ? what : L('ui.teamHistory.withOwnWords', { what })
      return text('routine') === undefined ? how : L('ui.teamHistory.fromRoutine', { what: how })
    }
    case 'document.folder_access':
      return name ? L('ui.people.changedWhoSeesTheFolderNamed', { named: name }) : L('ui.people.changedWhoSeesAFolderInDocuments')
    case 'document.to_personal':
      return folder ? L('ui.people.tookADocumentFromFolder', { folder }) : L('ui.people.tookADocumentToTheirPersonal')
    case 'document.deleted':
      return name ? L('ui.people.deletedTheDocumentNamedFor', { named: name, hasFolder: !!folder, folder }) : L('ui.people.deletedADocumentForGood')
    case 'routine.created':
      return shared ? L('ui.people.createdAChannelRoutine') : L('ui.people.createdAPersonalRoutine')
    case 'routine.updated':
      return shared ? L('ui.people.changedAChannelRoutine') : L('ui.people.changedAPersonalRoutine')
    case 'routine.removed':
      return shared ? L('ui.people.deletedAChannelRoutine') : L('ui.people.deletedAPersonalRoutine')
    case 'team.created':
      return L('ui.teamHistory.createdTeam')
    case 'team.renamed':
      return L('ui.teamHistory.renamedTeam')
    case 'team.deleted':
      return L('ui.teamHistory.deletedTeam')
    case 'team.people':
      return L('ui.teamHistory.changedTeamPeople')
    case 'team.managers':
      return L('ui.teamHistory.changedTeamManagers')
    case 'team.grants':
      return L('ui.teamHistory.changedTeamGrants')
    case 'ai.connected': {
      return L('ui.teamHistory.connectedAi', { provider: aiProvider })
    }
    case 'ai.replaced': {
      return L('ui.teamHistory.replacedAiKey', { provider: aiProvider })
    }
    case 'ai.checked': {
      return L('ui.teamHistory.checkedAiKey', { provider: aiProvider })
    }
    case 'ai.removed': {
      return L('ui.teamHistory.removedAi', { provider: aiProvider })
    }
    case 'ai.default': {
      return L('ui.teamHistory.changedDefaultAi')
    }
    case 'ai.fallbacks': {
      return L('ui.aiFallbacks.changed')
    }
    case 'ai.limit': {
      const { tokens: limit, was } = e.detail ?? {}
      if (typeof limit !== 'number') {
        return L('ui.teamHistory.removedAiLimit')
      }
      return typeof was === 'number' ? L('ui.teamHistory.changedAiLimit', { limit: tokens(limit), was: tokens(was) }) : L('ui.teamHistory.setAiLimit', { limit: tokens(limit) })
    }
    case 'ai.agent_limit': {
      const { agent, tokens: limit, was } = e.detail ?? {}
      if (typeof agent !== 'string') {
        return L('ui.teamHistory.updated')
      }
      if (typeof limit !== 'number') {
        return L('ui.teamHistory.removedAgentAiLimit', { agent })
      }
      return typeof was === 'number'
        ? L('ui.teamHistory.changedAgentAiLimit', { agent, limit: tokens(limit), was: tokens(was) })
        : L('ui.teamHistory.setAgentAiLimit', { agent, limit: tokens(limit) })
    }
    case 'person.ai_limit': {
      const { tokens: limit, was } = e.detail ?? {}
      if (typeof limit !== 'number') {
        return L('ui.teamHistory.removedPersonAiLimit', { who })
      }
      return typeof was === 'number'
        ? L('ui.teamHistory.changedPersonAiLimit', { limit: tokens(limit), was: tokens(was), who })
        : L('ui.teamHistory.setPersonAiLimit', { limit: tokens(limit), who })
    }
    case 'files.removed':
    case 'person.files_removed': {
      const { bytes, files } = e.detail ?? {}
      if (typeof bytes !== 'number' || typeof files !== 'number') {
        return L('ui.teamHistory.updated')
      }
      return e.kind === 'files.removed'
        ? L('ui.teamHistory.freedTeamFiles', { count: files, size: roomSize(bytes) })
        : L('ui.teamHistory.freedPersonFiles', { count: files, size: roomSize(bytes), who })
    }
    case 'ai.account_connected': {
      return name === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.connectedAiAccount', { name })
    }
    case 'ai.account_signed_in': {
      return name === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.signedInAiAccount', { name })
    }
    case 'ai.account_sign_in_undone': {
      return name === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.undoneAiAccount', { name })
    }
    case 'ai.account_removed': {
      return name === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.removedAiAccount', { name })
    }
    case 'ai.account_renamed': {
      const was = text('was')
      return name === undefined || was === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.renamedAiAccount', { name, was })
    }
    case 'ai.account_audience': {
      if (name === undefined) {
        return L('ui.teamHistory.updated')
      }
      return text('audience') === 'everyone' ? L('ui.teamHistory.aiAccountForEveryone', { name }) : L('ui.teamHistory.aiAccountForOwner', { name })
    }
    case 'connector.connected':
    case 'connector.reconnected':
    case 'connector.updated':
    case 'connector.checked':
    case 'connector.renamed':
    case 'connector.removed':
    case 'connector.access':
    case 'connector.screens':
    case 'connector.used':
    case 'connector.action': {
      return name === undefined ? L('ui.teamHistory.updated') : connectorChange(e.kind, { agent: text('agent') ?? '', before: text('before') ?? '', edited: text('edited') ?? '', level: text('level') ?? '', name, on: text('on') ?? '', origin: text('origin') ?? '', outcome: text('outcome') ?? '', routine: text('routine') ?? '', screen: text('screen') ?? '', tool: text('tool') ?? '', was: text('was') ?? '' })
    }
    case 'computer.connected':
    case 'computer.removed':
    case 'computer.access':
    case 'computer.used': {
      return computerChange(e.kind, { agent: text('agent'), level: text('level'), name, network: text('network') }) ?? L('ui.teamHistory.updated')
    }
    case 'desk.opened':
    case 'desk.watched':
    case 'desk.taken':
    case 'desk.erased': {
      const agent = text('agent')
      return agent === undefined ? L('ui.teamHistory.updated') : L(DESK_WORDS[e.kind], { agent })
    }
    case 'destination.changed': {
      const [mode, added, removed] = [text('mode'), text('added'), text('removed')]
      return mode === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.destinations', { added: added ?? '', hasAdded: added !== undefined, hasRemoved: removed !== undefined, mode, removed: removed ?? '' })
    }
    case 'destination.refused': {
      const [agent, destination] = [text('agent'), text('destination')]
      const inAnswer = text('routine') === undefined ? 'agent' : 'routine'
      return destination === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.destinationRefused', { agent: agent ?? '', by: agent === undefined ? 'person' : inAnswer, destination, hasService: name !== undefined, service: name ?? '' })
    }
    case 'web.read': {
      const [agent, destination] = [text('agent'), text('destination')]
      return agent === undefined || destination === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.webRead', { agent, destination })
    }
    case 'web.search': {
      const agent = text('agent')
      return agent === undefined || name === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.webSearch', { agent, service: name })
    }
    case 'web.key_connected':
    case 'web.key_replaced':
    case 'web.key_checked':
    case 'web.key_removed': {
      return name === undefined ? L('ui.teamHistory.updated') : L('ui.teamHistory.webSearchKey', { change: e.kind.slice('web.key_'.length), service: name })
    }
    case 'browser.created':
    case 'browser.changed':
    case 'browser.access':
    case 'browser.removed':
    case 'browser.taken': {
      const agent = text('agent')
      return name === undefined || agent === undefined ? L('ui.teamHistory.updated') : browserChange(e.kind, { agent, name, self: text('self') ?? '' })
    }
    default:
      return L('ui.teamHistory.updated')
  }
}

type ExitAction = { kind: 'leave' } | { kind: 'purge'; person: PersonView; onPurged: () => void; onFailure: (reason: unknown) => void }

// Keep this confirmation inside the access check. Losing access also closes the dialog and hides the name.
export function ExitButton(action: ExitAction): ReactNode {
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle')
  const leaving = useLeaving()
  // It keeps the focus while the deletion is under way, which a disabled one would drop.
  const purging = action.kind === 'purge' && phase === 'pending'
  const close = (): void => setPhase('idle')
  const confirm = (): void => {
    setPhase('pending')
    if (action.kind === 'purge') {
      void call('purgePerson', { id: action.person.id }).then(action.onPurged, action.onFailure)
    } else {
      // A successful departure closes this page along with every other sign-in.
      void call('leave').catch(() => setPhase('failed'))
    }
  }
  return (
    <>
      <button ref={leaving} className="btn btn--ghost btn--sm" disabled={phase === 'pending' && !purging} aria-disabled={purging} onClick={() => setPhase((now) => (now === 'pending' ? now : 'confirm'))}>
        {action.kind === 'leave' ? L('ui.personExit.leave') : L('ui.personExit.purge')}
      </button>
      {(phase === 'confirm' || phase === 'failed') && (
        <Modal title={action.kind === 'leave' ? L('ui.personExit.leaveTitle') : L('ui.personExit.purgeTitle', { name: action.person.name })} onClose={close}>
          <p className="small modal__lead">{action.kind === 'leave' ? L('ui.personExit.leaveBody') : L('ui.personExit.purgeBody', { name: action.person.name })}</p>
          <p className="small modal__lead">{L('ui.personExit.deleted')}</p>
          <p className="small modal__lead">{L('ui.personExit.retained')}</p>
          {phase === 'failed' && <p role="alert" className="note note--error">{L('ui.personExit.leaveFailed')}</p>}
          <footer className="modal__foot row--wrap">
            <span className="grow" />
            <button className="btn btn--ghost btn--sm" autoFocus onClick={close}>{L('ui.dialogs.cancel')}</button>
            <button className="btn btn--danger btn--sm" onClick={confirm}>
              {action.kind === 'leave' ? L('ui.personExit.leaveConfirm') : L('ui.people.deleteNow')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}

type Departed = Result<'removedPeople'>[number]
const unpurged = (p: Departed): boolean => p.purgedAt === undefined

// Around both cards, which leave the page together with whatever has the focus in them.
function Both({ children }: { children: ReactNode }): ReactNode {
  const leaving = useLeaving()
  return <div ref={leaving} style={{ display: 'contents' }}>{children}</div>
}

// Around one of them, so the focus can come back to it (kept-place.tsx).
function Spots({ card, children }: { card: 'activity' | 'left'; children: ReactNode }): ReactNode {
  return <div data-spots={card} style={{ display: 'contents' }}>{children}</div>
}

// With the focus on it when it leaves the list, the card has it then (WhatCame).
function DepartedRow({ back, children, person: p }: { back: boolean; children: ReactNode; person: Departed }): ReactNode {
  const leaving = useLeaving()
  return (
    <div ref={leaving} role="listitem" className={`table__row people-roles__person ${back ? 'is-back' : ''}`} data-person-id={p.id} tabIndex={-1} style={{ overflowWrap: 'anywhere' }}>
      <div className="grow person-row__who" style={{ flexBasis: '10rem' }}>
        <strong>{p.name}</strong>
        <When at={p.removedAt} />
        {!unpurged(p) && <span className="muted small">{L('ui.personExit.erased')}</span>}
      </div>
      <span className="tag">{roleLabel(p.role)}</span>
      {children}
    </div>
  )
}

type Lost = 'read' | 'purge' | null

// `back`: the list was here before. `children`: what the reader may do about each person. `doubts`: whose deletion got no
// answer. `toldRef`: the ones the reader was taken to the notice for. `waits`: the list is being read.
function WhoLeft({ back, children, doubts, kept, lead, list, lost, retry, toldRef, waits }: { back: boolean; children: (p: Departed) => ReactNode; doubts: string[]; kept: KeptPlace; lead: string; list: Departed[] | null; lost: Lost; retry: () => void; toldRef: RefObject<string[]>; waits: boolean }): ReactNode {
  const title = L('ui.leve.team.people.whoLeft')
  const place = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => { kept.back('left', place, !waits) })
  // It is said above the list: whoever asked from the end of a long one is taken there, and nobody with the focus
  // elsewhere. A click leaves it nowhere in Safari. What scrolls is the notice: `place` is out of the page's flow. Once for
  // each doubt: the same notice comes back with the cards each time the team changes.
  useEffect(() => {
    const anew = lost === 'purge' && doubts.some((id) => !toldRef.current.includes(id))
    if (anew && (document.activeElement ?? document.body).contains(place.current)) {
      place.current?.nextElementSibling?.scrollIntoView({ block: 'nearest' })
    }
    if (anew || doubts.length === 0) {
      toldRef.current = doubts
    }
  }, [lost, doubts, toldRef])
  return (
    <Card title={title} lead={lead}>
      <WhatCame lost={lost ? 1 : 0} name={title} place={place} waits={waits}>
        {lost === 'read' && <NoAnswerCame lost={1} onRetry={retry} text={L('ui.peopleRoles.couldntLoad')} />}
        {lost === 'purge' && <NoAnswerCame key={doubts.length} lost={1} onRetry={retry} text={L('ui.personExit.purgeFailed')} tryAgain={L('ui.panel.reload')} />}
        {(waits || (!lost && list?.length === 0)) && <Status busy={waits} />}
        {list !== null && list.length > 0 && (
          <div role="list" aria-label={title} aria-busy={waits} className="table">
            {list.map((p) => <DepartedRow key={p.id} back={back} person={p}>{children(p)}</DepartedRow>)}
          </div>
        )}
      </WhatCame>
    </Card>
  )
}

// How each card's first read ended since the page opened, or since a refusal took both away: true when it came.
interface Opened { activity?: boolean; departures?: boolean }

const EVERYTHING: ActivityChoice = { kind: '', personId: '' }
// How many entries a choice had when they left the page.
type Rows = { choice: ActivityChoice; count: number } | null

// What a screen reader hears of those deletions. Who left long ago isn't in the list any more: then only that they were made.
const erasedWords = (ids: string[], list: Departed[]): string => {
  const names = ids.flatMap((id) => list.find((p) => p.id === id)?.name ?? [])
  const whose = new Intl.ListFormat(locale(), { type: 'conjunction' }).format(names)
  return [...(names.length > 0 ? [whose] : []), L('ui.personExit.erased')].join('. ')
}
const namesOf = (...lists: { id: string; name: string }[][]): Map<string, string> => new Map(lists.flat().map((p) => [p.id, p.name]))
// A card that got no answer says by itself what comes of it.
const openedNames = ({ activity, departures }: Opened): string =>
  new Intl.ListFormat(locale(), { type: 'conjunction' }).format([...(departures === true ? [L('ui.leve.team.people.whoLeft')] : []), ...(activity === true ? [L('ui.people.activity')] : [])])

const refusal = (declined: boolean, unreadable: boolean): Lost => {
  if (declined) {
    return 'purge'
  }
  return unreadable ? 'read' : null
}

interface CardsOf {
  choice: ActivityChoice
  choose: (part: Partial<ActivityChoice>) => void
  // The server refused a deletion, and the reader hasn't asked again since.
  declined: boolean
  // How many deletions were made, for the activity to have them.
  deletions: number
  // Whose deletion got no answer: it may have been made, so it is only offered again once the list says it wasn't.
  doubts: string[]
  // Whose data the reader deleted, until it is said.
  erased: string[]
  kept: KeptPlace
  // The list of who left was on the page already, also before the cards left it.
  listedRef: RefObject<boolean>
  onDoubt: (id: string) => void
  // It is said, or known that it wasn't made after all. `doubted`: one of those without an answer was made.
  onKnown: (ids: string[], doubted: boolean) => void
  onPurged: (id: string) => void
  onRefused: (what: NonNullable<Lost>) => void
  onRetry: () => void
  owner: boolean
  people: PersonView[]
  revision: number
  rows: RefObject<Rows>
  suspended: PersonView[]
  toldRef: RefObject<string[]>
}

// Here only while the server says who reads: names, entries and what is said of them go when it is asked again.
function Cards({ choice, choose, declined, deletions, doubts, erased, kept, listedRef, onDoubt, onKnown, onPurged, onRefused, onRetry, owner, people, revision, rows, suspended, toldRef }: CardsOf): ReactNode {
  const departures = serves('removedPeople')
  const activity = serves('activity')
  const canPurge = owner && serves('purgePerson')
  const [unreadable, setUnreadable] = useState(false)
  const refused = refusal(declined, unreadable)
  const [opened, setOpened] = useState<Opened>({})
  // The last list that came stays while it is read again, and when no answer comes.
  const [removed, setRemoved] = useState<Departed[] | null>(null)
  const [back, setBack] = useState(false)
  const [fresh, setFresh] = useState(false)
  const [unread, setUnread] = useState(false)
  // The doubts the reader was told of, and asked about.
  const [asked, setAsked] = useState<string[]>([])
  const [said, setSaid] = useState('')
  // A list may still come right after a refusal.
  const heard = refused === null ? said : ''
  useLayoutEffect(() => kept.says(heard), [heard, kept])

  const pending = (id: string): boolean => removed?.some((p) => p.id === id && unpurged(p)) === true
  // The list may have come before word that a deletion got no answer, and say already that it was made.
  const doubted = fresh && doubts.some(pending) ? 'purge' : null
  const failed: Lost = unread ? 'read' : doubted

  const opens = (card: keyof Opened, came: boolean): void => {
    setOpened((now) => (now[card] === undefined ? { ...now, [card]: came } : now))
  }
  const clear = (): void => {
    setRemoved(null)
    setFresh(false)
    setSaid('')
  }
  // It can mean the reader lost access. Clear both cards, including already loaded pages.
  const refuse = (what: NonNullable<Lost>): void => {
    setUnreadable(what === 'read')
    clear()
    onRefused(what)
  }
  const came = useEffectEvent((list: Departed[]): void => {
    const gone = (id: string): boolean => !list.some((p) => p.id === id && unpurged(p))
    const made = [...new Set([...erased, ...doubts])].filter(gone)
    if (made.length > 0) {
      setSaid(erasedWords(made, list))
    }
    onKnown([...made, ...asked], doubts.some(gone))
    setAsked([])
    setUnread(false)
    setRemoved(list)
    setBack(listedRef.current)
    listedRef.current = true
    setFresh(true)
    opens('departures', true)
  })
  useEffect(() => {
    if (!departures || refused || failed) return
    return readAgain(async () => await call('removedPeople', canPurge ? { includeUnpurged: true } : undefined), (list) => { came(list) }, (again, _before, reason) => {
      if (again) {
        return
      }
      if (reason instanceof NoAnswer) {
        setUnread(true)
        opens('departures', false)
      } else {
        refuse('read')
      }
    })
  }, [departures, refused, failed, revision, canPurge])

  const reread = (): void => {
    if (failed === 'purge') {
      setAsked(doubts)
    }
    setFresh(false)
    setUnread(false)
  }
  const purged = (id: string): void => {
    kept.staysIn(id)
    setSaid('')
    setRemoved((list) => list?.map((p) => (p.id === id ? { ...p, purgedAt: Date.now() } : p)) ?? null)
    setFresh(false)
    setUnread(false)
    onPurged(id)
  }
  const purgeFailed = (id: string, reason: unknown): void => {
    if (reason instanceof NoAnswer) {
      onDoubt(id)
    } else {
      refuse('purge')
    }
  }
  const retry = (): void => {
    clear()
    setOpened({})
    setUnread(false)
    setUnreadable(false)
    onRetry()
  }

  const names = namesOf(people, suspended, removed ?? [])
  const loaded = openedNames(opened)
  const opening = (departures && opened.departures === undefined) || (activity && opened.activity === undefined)
  useLayoutEffect(() => {
    if (!opening || refused !== null) {
      kept.arrived()
    }
  }, [kept, opening, refused])
  return (
    <WhatCame lost={refused ? 1 : 0} name={loaded} waits={opening || loaded === ''}>
      {refused && <NoAnswerCame lost={1} onRetry={retry} text={refused === 'purge' ? L('ui.personExit.purgeFailed') : L('ui.peopleRoles.couldntLoad')} />}
      {!refused && (
        <Both>
          {departures && (
            <Spots card="left">
              <WhoLeft back={back} kept={kept} lead={canPurge ? L('ui.teamHistory.includingPending') : L('ui.teamHistory.recent')} doubts={doubts} list={removed} lost={failed} retry={reread} toldRef={toldRef} waits={!fresh && !failed}>
                {(p) => canPurge && unpurged(p) && !doubts.includes(p.id) && (
                  <ExitButton kind="purge" person={p} onPurged={() => { purged(p.id) }} onFailure={(reason) => { purgeFailed(p.id, reason) }} />
                )}
              </WhoLeft>
            </Spots>
          )}
          {activity && (
            <Spots card="activity">
              <Activity choice={choice} choose={choose} kept={kept} names={names} revision={deletions} rows={rows} onOpened={(it) => { opens('activity', it) }} onRefused={() => { refuse('read') }} />
            </Spots>
          )}
        </Both>
      )}
    </WhatCame>
  )
}

// Of one reader with one role: another one gets another of these (PeopleRoles.tsx). `over`: no answer said who reads, and the page asks no more by itself.
export function TeamHistory({ confirmed, over = false, people, suspended, owner }: { confirmed: boolean; over?: boolean; people: PersonView[]; suspended: PersonView[]; owner: boolean }): ReactNode {
  const [choice, setChoice] = useState(EVERYTHING)
  const rows = useRef<Rows>(null)
  const kept = useKeptPlace()
  // By id alone: an answer about one may come while the cards are away.
  const [erased, setErased] = useState<string[]>([])
  const [doubts, setDoubts] = useState<string[]>([])
  const [deletions, setDeletions] = useState(0)
  const [declined, setDeclined] = useState(false)
  const [revision, setRevision] = useState(0)
  const toldRef = useRef<string[]>([])
  const listedRef = useRef(false)
  // Their place stays as tall while an answer may still come by itself, and no longer: nobody knows if it ever does.
  useLayoutEffect(() => {
    if (!confirmed && over) {
      kept.arrived()
    }
  }, [confirmed, kept, over])
  return (
    <Kept className="people-roles__history" place={kept} shown={confirmed}>
      <Cards
        choice={choice}
        choose={(part) => { setChoice((now) => ({ ...now, ...part })) }}
        declined={declined}
        deletions={deletions}
        doubts={doubts}
        erased={erased}
        kept={kept}
        listedRef={listedRef}
        onDoubt={(id) => {
          setDoubts((ids) => [...ids, id])
          setRevision((n) => n + 1)
        }}
        onKnown={(ids, doubted) => {
          setErased((now) => now.filter((id) => !ids.includes(id)))
          setDoubts((now) => now.filter((id) => !ids.includes(id)))
          if (doubted) {
            setDeletions((n) => n + 1)
          }
        }}
        onPurged={(id) => {
          setErased((ids) => [...ids, id])
          setRevision((n) => n + 1)
          setDeletions((n) => n + 1)
        }}
        onRefused={(what) => {
          setDeclined(what === 'purge')
          setErased([])
          setDoubts([])
          setChoice({ ...EVERYTHING })
          kept.forget()
        }}
        onRetry={() => { setDeclined(false) }}
        owner={owner}
        people={people}
        revision={revision}
        rows={rows}
        suspended={suspended}
        toldRef={toldRef}
      />
    </Kept>
  )
}

function OlderButton({ busy, onClick }: { busy: boolean; onClick: () => void }): ReactNode {
  const leaving = useLeaving()
  // It keeps the focus while they come, which a disabled one would drop.
  return (
    <button ref={leaving} type="button" className="btn btn--ghost btn--sm" data-spot="older" aria-disabled={busy} onClick={() => { if (!busy) { onClick() } }}>
      {busy ? L('ui.account.loading') : L('ui.people.older')}
    </button>
  )
}

interface ActivityOf {
  choice: ActivityChoice
  revision: number
  // How many entries were here, for as many to come back with the choice that was made.
  rows: RefObject<Rows>
  onOpened: (came: boolean) => void
  onRefused: () => void
}

function useActivity({ choice, revision, rows, onOpened, onRefused }: ActivityOf): { reader: RefObject<ActivityReader | null>; shown: ActivityShown } {
  const invites = useStore((s) => s.invitesRev)
  const agents = useStore((s) => s.agents)
  const reader = useRef<ActivityReader | null>(null)
  // What came, with the choice it answers: under another one it isn't shown. It stays while the same is read again.
  const [found, setFound] = useState<{ choice: ActivityChoice; shown: ActivityShown } | null>(null)
  const refused = useEffectEvent(onRefused)
  useEffect(() => {
    const reads = readActivity({
      choice,
      onChange: (now) => { setFound({ choice, shown: now }) },
      onRefused: () => { refused() },
      rows: rows.current?.choice === choice ? rows.current.count : 0
    })
    reader.current = reads
    // Ignore a late page after a filter change or demotion.
    return () => {
      rows.current = { choice, count: reads.rows() }
      reads.stop()
    }
  }, [choice, rows])
  const last = useRef({ agents, invites, revision })
  useEffect(() => {
    if (last.current.agents !== agents || last.current.invites !== invites || last.current.revision !== revision) {
      last.current = { agents, invites, revision }
      reader.current?.news()
    }
  }, [agents, invites, revision])
  const shown = found?.choice === choice ? found.shown : NO_ACTIVITY_YET
  const { lost, waits } = shown
  const opened = useEffectEvent(onOpened)
  useEffect(() => {
    if (!waits) {
      opened(!lost)
    }
  }, [lost, waits])
  return { reader, shown }
}

function Activity({ choose, kept, names, ...of }: ActivityOf & { choose: (part: Partial<ActivityChoice>) => void; kept: KeptPlace; names: Map<string, string> }): ReactNode {
  const { kind, personId } = of.choice
  const { reader, shown: { back, entries, lost, more, news, quiet, waits } } = useActivity(of)
  const place = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => { kept.back('activity', place, !waits) })

  const title = L('ui.people.activity')
  return (
    <Card title={title} lead={L('ui.people.whoDidWhatInThisTucanoWhats')}>
      <div className="row row--wrap activity-filters">
        <select className="truncate" style={{ maxWidth: '100%' }} aria-label={L('ui.people.person')} data-spot="person" value={personId} onChange={(e) => choose({ personId: e.target.value })}>
          <option value="">{L('ui.people.everyone')}</option>
          {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          {/* As in the entries: the list with the name is on its way, or has it no more. */}
          {personId !== '' && !names.has(personId) && <option value={personId}>{L('ui.people.someone2')}</option>}
        </select>
        <select className="truncate" style={{ maxWidth: '100%' }} aria-label={L('ui.people.kind')} data-spot="kind" value={kind} onChange={(e) => choose({ kind: e.target.value })}>
          <option value="">{L('ui.people.everything')}</option>
          <option value="person">{L('ui.people.people')}</option>
          <option value="invite">{L('ui.people.invites')}</option>
          <option value="role">{L('ui.peopleRoles.customRoles')}</option>
          {serves('teams') && <option value="team">{L('ui.teams.title')}</option>}
          <option value="members">{L('ui.peopleRoles.memberDefaults')}</option>
          <option value="agent">{L('ui.people.agents')}</option>
          {serves('aiSettings') && <option value="ai">{L('ui.aiProviders.title')}</option>}
          {serves('connections') && <option value="connector">{L('ui.connections.title')}</option>}
          {serves('setDestinations') && <option value="destination">{L('ui.destinations.title')}</option>}
          {serves('agentComputers') && <option value="computer">{L('ui.computers.title')}</option>}
          <option value="document">{L('ui.people.documents')}</option>
          <option value="routine">{L('ui.people.routines')}</option>
        </select>
      </div>
      {entries.length > 0 && (
        <div className="table activity-list" role="list" aria-label={title} aria-busy={waits || news} aria-live={quiet ? 'off' : 'polite'}>
          {entries.map((e) => (
            <div key={e.id} className={`table__row ${back.has(e.id) ? 'is-back' : ''}`} role="listitem">
              <div className="grow person-row__who">
                <span><strong>{e.personId ? names.get(e.personId) ?? L('ui.people.someone2') : productName()}</strong> {change(e, names)}</span>
                <When at={e.at} />
              </div>
            </div>
          ))}
        </div>
      )}
      {/* After the rows, where the older ones are asked for: whoever asked goes on from there. */}
      <WhatCame lost={lost ? 1 : 0} name={title} place={place} waits={waits || news}>
        {lost && <NoAnswerCame lost={1} onRetry={() => { reader.current?.retry() }} text={L('ui.peopleRoles.couldntLoad')} />}
        {!lost && more && <OlderButton busy={waits} onClick={() => { reader.current?.older() }} />}
        {!lost && !more && (waits || entries.length === 0) && <Status busy={waits} />}
      </WhatCame>
    </Card>
  )
}
