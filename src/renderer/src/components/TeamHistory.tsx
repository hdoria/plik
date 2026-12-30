// Team history in People and roles. Names come only from the people this reader sees now, the
// suspended accounts and the last 30 days of departures. No old id stands in for a missing name.
// The server sends only the details an entry may show.
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { ACTIVITY_PAGE_SIZE } from '../../../shared/administration'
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
import { NoAnswerCame, useLeaving, WhatCame } from './agent-answer'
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
function connectorChange(kind: `connector.${string}`, { name, ...d }: { agent: string; before: string; edited: string; level: string; name: string; outcome: string; routine: string; tool: string; was: string }): string {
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
    case 'connector.used': {
      return L(d.routine === '' ? 'ui.teamHistory.usedService' : 'ui.teamHistory.routineUsedService', { agent: d.agent, name, tool: d.tool })
    }
    case 'connector.action': {
      const what = L('ui.teamHistory.serviceAction', { agent: d.agent, name, outcome: d.outcome, tool: d.tool })
      const how = d.edited === '' ? what : L('ui.teamHistory.withOwnWords', { what })
      const from = d.routine === '' ? how : L('ui.teamHistory.fromRoutine', { what: how })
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
    case 'connector.used':
    case 'connector.action': {
      return name === undefined ? L('ui.teamHistory.updated') : connectorChange(e.kind, { agent: text('agent') ?? '', before: text('before') ?? '', edited: text('edited') ?? '', level: text('level') ?? '', name, outcome: text('outcome') ?? '', routine: text('routine') ?? '', tool: text('tool') ?? '', was: text('was') ?? '' })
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
function Cards({ children }: { children: ReactNode }): ReactNode {
  const leaving = useLeaving()
  return <div ref={leaving} style={{ display: 'contents' }}>{children}</div>
}

type Lost = 'read' | 'purge' | null

// `children`: what the reader may do about each person. `doubts`: how many deletions got no answer. `waits`: the list is
// being read.
function WhoLeft({ children, doubts, lead, list, lost, retry, waits }: { children: (p: Departed) => ReactNode; doubts: number; lead: string; list: Departed[] | null; lost: Lost; retry: () => void; waits: boolean }): ReactNode {
  const title = L('ui.leve.team.people.whoLeft')
  const place = useRef<HTMLParagraphElement>(null)
  // It is said above the list: whoever asked from the end of a long one is taken there, and nobody with the focus
  // elsewhere. A click leaves it nowhere in Safari. What scrolls is the notice: `place` is out of the page's flow.
  useEffect(() => {
    if (lost === 'purge' && (document.activeElement ?? document.body).contains(place.current)) {
      place.current?.nextElementSibling?.scrollIntoView({ block: 'nearest' })
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each doubt is said anew
  }, [lost, doubts])
  return (
    <Card title={title} lead={lead}>
      <WhatCame lost={lost ? 1 : 0} name={title} place={place} waits={waits}>
        {lost === 'read' && <NoAnswerCame lost={1} onRetry={retry} text={L('ui.peopleRoles.couldntLoad')} />}
        {lost === 'purge' && <NoAnswerCame key={doubts} lost={1} onRetry={retry} text={L('ui.personExit.purgeFailed')} tryAgain={L('ui.panel.reload')} />}
        {(waits || (!lost && list?.length === 0)) && <Status busy={waits} />}
        {list !== null && list.length > 0 && (
          <div role="list" aria-label={title} aria-busy={waits} className="table">
            {list.map((p) => (
              <div role="listitem" key={p.id} className="table__row people-roles__person" style={{ overflowWrap: 'anywhere' }}>
                <div className="grow person-row__who" style={{ flexBasis: '10rem' }}>
                  <strong>{p.name}</strong>
                  <When at={p.removedAt} />
                  {!unpurged(p) && <span className="muted small">{L('ui.personExit.erased')}</span>}
                </div>
                <span className="tag">{roleLabel(p.role)}</span>
                {children(p)}
              </div>
            ))}
          </div>
        )}
      </WhatCame>
    </Card>
  )
}

// How each card's first read ended since the page opened, or since a refusal took both away: true when it came.
interface Opened { activity?: boolean; departures?: boolean }

export function TeamHistory({ people, suspended, owner }: { people: PersonView[]; suspended: PersonView[]; owner: boolean }): ReactNode {
  const departures = serves('removedPeople')
  const activity = serves('activity')
  const canPurge = owner && serves('purgePerson')
  const [refused, setRefused] = useState<Lost>(null)
  const [opened, setOpened] = useState<Opened>({})
  // The last list that came stays while it is read again, and when no answer comes.
  const [removed, setRemoved] = useState<Departed[] | null>(null)
  const [fresh, setFresh] = useState(false)
  const [lost, setLost] = useState<Lost>(null)
  // Whose deletion got no answer: it may have been made, so it is only offered again once the list says it wasn't.
  const [doubts, setDoubts] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const [deletions, setDeletions] = useState(0)

  const opens = (card: keyof Opened, came: boolean): void => {
    setOpened((now) => (now[card] === undefined ? { ...now, [card]: came } : now))
  }
  // It can mean the reader lost access. Clear both cards, including already loaded pages.
  const refuse = (what: NonNullable<Lost>): void => {
    setRefused(what)
    setRemoved(null)
    setFresh(false)
    setDoubts([])
  }
  const came = useEffectEvent((list: Departed[]): void => {
    // One of those was made after all: the activity has it too.
    if (doubts.some((id) => !list.some((p) => p.id === id && unpurged(p)))) {
      setDeletions((n) => n + 1)
    }
    setDoubts((ids) => ids.filter((id) => !doubts.includes(id)))
    setRemoved(list)
    setFresh(true)
    opens('departures', true)
  })
  useEffect(() => {
    if (!departures || refused || lost) return
    return readAgain(async () => await call('removedPeople', canPurge ? { includeUnpurged: true } : undefined), (list) => { came(list) }, (again, _before, reason) => {
      if (again) {
        return
      }
      if (reason instanceof NoAnswer) {
        setLost('read')
        opens('departures', false)
      } else {
        refuse('read')
      }
    })
  }, [departures, refused, lost, revision, canPurge])

  const reread = (): void => {
    setFresh(false)
    setLost(null)
  }
  const purged = (id: string): void => {
    setRemoved((list) => list?.map((p) => (p.id === id ? { ...p, purgedAt: Date.now() } : p)) ?? null)
    reread()
    setRevision((n) => n + 1)
    setDeletions((n) => n + 1)
  }
  const purgeFailed = (id: string, reason: unknown): void => {
    if (reason instanceof NoAnswer) {
      setDoubts((ids) => [...ids, id])
      setFresh(false)
      setLost('purge')
    } else {
      refuse('purge')
    }
  }
  const retry = (): void => {
    setOpened({})
    setLost(null)
    setRefused(null)
  }

  const names = new Map([...people, ...suspended].map((p) => [p.id, p.name]))
  if (departures) for (const p of removed ?? []) names.set(p.id, p.name)
  // A card that got no answer says by itself what comes of it.
  const loaded = [...(opened.departures === true ? [L('ui.leve.team.people.whoLeft')] : []), ...(opened.activity === true ? [L('ui.people.activity')] : [])]
  const opening = (departures && opened.departures === undefined) || (activity && opened.activity === undefined)
  return (
    <WhatCame lost={refused ? 1 : 0} name={new Intl.ListFormat(locale(), { type: 'conjunction' }).format(loaded)} waits={opening || loaded.length === 0}>
      {refused && <NoAnswerCame lost={1} onRetry={retry} text={refused === 'purge' ? L('ui.personExit.purgeFailed') : L('ui.peopleRoles.couldntLoad')} />}
      {!refused && (
        <Cards>
          {departures && (
            <WhoLeft lead={canPurge ? L('ui.teamHistory.includingPending') : L('ui.teamHistory.recent')} doubts={doubts.length} list={removed} lost={lost} retry={reread} waits={!fresh && !lost}>
              {(p) => canPurge && unpurged(p) && !doubts.includes(p.id) && (
                <ExitButton kind="purge" person={p} onPurged={() => { purged(p.id) }} onFailure={(reason) => { purgeFailed(p.id, reason) }} />
              )}
            </WhoLeft>
          )}
          {activity && <Activity names={names} revision={deletions} onOpened={(it) => { opens('activity', it) }} onRefused={() => { refuse('read') }} />}
        </Cards>
      )}
    </WhatCame>
  )
}

function OlderButton({ busy, onClick }: { busy: boolean; onClick: () => void }): ReactNode {
  const leaving = useLeaving()
  // It keeps the focus while they come, which a disabled one would drop.
  return (
    <button ref={leaving} type="button" className="btn btn--ghost btn--sm" aria-disabled={busy} onClick={() => { if (!busy) { onClick() } }}>
      {busy ? L('ui.account.loading') : L('ui.people.older')}
    </button>
  )
}

function Activity({ names, revision, onOpened, onRefused }: { names: Map<string, string>; revision: number; onOpened: (came: boolean) => void; onRefused: () => void }): ReactNode {
  const invites = useStore((s) => s.invitesRev)
  const agents = useStore((s) => s.agents)
  const [personId, setPersonId] = useState('')
  const [kind, setKind] = useState('')
  // What came, with the choice it answers: under another one it isn't shown. It stays while the same is read again.
  const choice = JSON.stringify([personId, kind])
  const [found, setFound] = useState<{ choice: string; entries: ActivityEntry[]; more: boolean } | null>(null)
  const { entries, more } = found?.choice === choice ? found : { entries: [], more: false }
  const [busy, setBusy] = useState(true)
  const [lost, setLost] = useState<'first' | 'older' | null>(null)
  const stop = useRef<(() => void) | null>(null)

  const load = (last?: ActivityEntry): void => {
    stop.current?.()
    setBusy(true)
    setLost(null)
    stop.current = readAgain(async () => await call('activity', {
      ...(personId ? { personId } : {}),
      ...(kind ? { kind } : {}),
      ...(last ? { before: last.at, beforeId: last.id } : {})
    }), (page) => {
      setFound((before) => ({ choice, entries: last && before ? [...before.entries, ...page] : page, more: page.length === ACTIVITY_PAGE_SIZE }))
      setBusy(false)
      onOpened(true)
    }, (again, _before, reason) => {
      if (again) {
        return
      }
      if (reason instanceof NoAnswer) {
        setBusy(false)
        setLost(last ? 'older' : 'first')
        onOpened(false)
      } else {
        onRefused()
      }
    })
  }
  useEffect(() => {
    load()
    return () => {
      // Ignore a late page after a filter change, refresh or demotion.
      stop.current?.()
    }
  }, [personId, kind, invites, agents, revision])

  const title = L('ui.people.activity')
  return (
    <Card title={title} lead={L('ui.people.whoDidWhatInThisTucanoWhats')}>
      <div className="row row--wrap activity-filters">
        <select className="truncate" style={{ maxWidth: '100%' }} aria-label={L('ui.people.person')} value={personId} onChange={(e) => setPersonId(e.target.value)}>
          <option value="">{L('ui.people.everyone')}</option>
          {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select className="truncate" style={{ maxWidth: '100%' }} aria-label={L('ui.people.kind')} value={kind} onChange={(e) => setKind(e.target.value)}>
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
        <div className="table activity-list" role="list" aria-label={title} aria-busy={busy} aria-live="polite">
          {entries.map((e) => (
            <div key={e.id} className="table__row" role="listitem">
              <div className="grow person-row__who">
                <span><strong>{e.personId ? names.get(e.personId) ?? L('ui.people.someone2') : productName()}</strong> {change(e, names)}</span>
                <When at={e.at} />
              </div>
            </div>
          ))}
        </div>
      )}
      {/* After the rows, where the older ones are asked for: whoever asked goes on from there. */}
      <WhatCame lost={lost ? 1 : 0} name={title} waits={busy}>
        {lost && <NoAnswerCame lost={1} onRetry={() => { load(lost === 'older' ? entries.at(-1) : undefined) }} text={L('ui.peopleRoles.couldntLoad')} />}
        {!lost && more && <OlderButton busy={busy} onClick={() => { load(entries.at(-1)) }} />}
        {!lost && !more && (busy || entries.length === 0) && <Status busy={busy} />}
      </WhatCame>
    </Card>
  )
}
