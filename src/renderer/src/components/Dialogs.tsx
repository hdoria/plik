// Small windows over the app (a channel's members and settings) and the
// right-click menu. Which window is open lives in the store, so the sidebar's
// menu and the channel's header open the same ones.
import { L } from '../../../shared/lang'
import { Fragment, useCallback, useLayoutEffect, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as KeyEvent, type ReactNode } from 'react'
import { pairOther, personName, openPair, conversationRevision, conversationTitle, agentById, amAdmin, reportAdmin, archiveAgent, canEditChannel, completoStart, deleteAgent, initials, isReleased, isTeam, keepsChannel, leaveChannel, passChannel, roleLabel, setChannelPeople, makeWithTuca, openThread, openTuca, createChannel, finishConnectorAuth, getState, navigate, openDialog, openDm, saveChannel, setChannelMembers, shortcut, teamMode, threadsChoice, useStore, type Agent, type Conversation, type State, type View } from '../store'
import { AgentAvatar, Icon, MeAvatar, type IconName } from './ui'
import { followEnter, isHeldOrComposing } from '../held-enter'
import { itemsOf, stepInMenu } from '../menu-keys'
import { searchClosed, used } from '../usage'
import { WorkspaceManager } from './WorkspaceManager'
import { WorkspacePage } from './WorkspacePage'
import { Modal, takeEsc, takeKeyboard } from './Modal'
import { CallPreview } from './CallPreview'
import { NewAgentDialog } from './NewAgent'
import { AgentArchiveDialog } from './AgentArchive'
import { talkTo } from './PostgresAgents'
import { answeringIn, ChannelAnswerWarning, ChannelAnswersField, saveAnswering } from './ChannelAnswers'
import type { Answering } from './ChannelAnswers'
import { LoginHost } from './LoginTerminal'
import { FeedbackDialog } from './Feedback'
import { STORE } from '../../../shared/store'
import { useDesktopLayout } from './DesktopBar'
import { onPostgres, serves } from '../served'
import { useChoice, useNextKeeper, usePeopleChoice, useSwitch, useText } from '../channel-choice'
import { call } from '../rpc'
import { isLongEnough, searchServed, startSearch } from '../search-results'
import { radioKeys } from '../radio-keys'
import { isRepeat, ownClick } from '../repeat-click'
import { answerQuestion, confirmDialog, onQuestion, questionNow } from '../confirm'
import type { Ask } from '../confirm'
import { SEARCH_LIMITS } from '../../../shared/search-results'
import type { MessageHit, Person } from '../../../shared/types'

export { confirmDialog } from '../confirm'

const message = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking.*?: /, '') : String(e))

export function Dialogs(): ReactNode {
  return (
    <>
      <DialogBody />
      <ConfirmHost />
      <LoginHost />
    </>
  )
}

// ---------- asking before something is deleted, archived or removed (confirm.ts) ----------
function ConfirmHost(): ReactNode {
  const ask = useSyncExternalStore(onQuestion, questionNow)
  if (!ask) return null
  // Each one is another window, also with the same title: what was typed in one doesn't confirm the next, nor does the
  // Enter still held down since it answered the one before.
  return <ConfirmBody key={ask.id} ask={ask} />
}

function ConfirmBody({ ask }: { ask: Ask }): ReactNode {
  const [typed, setTyped] = useState('')
  const wanted = ask.typeToConfirm?.trim()
  const blocked = wanted !== undefined && (!wanted || typed.trim().toLowerCase() !== wanted.toLowerCase())
  const answer = (ok: boolean): void => answerQuestion(ask, ok)
  // The window closes on this very key and gives the focus back: without preventDefault the same Enter would press the
  // button that opened it, and ask again.
  const enter = (e: KeyEvent): void => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || blocked) return
    e.preventDefault()
    answer(true)
  }
  return (
    <Modal usage="confirm" title={ask.title} onClose={() => answer(false)}>
      {ask.body?.split('\n\n').map((p, i) => (
        <p key={i} className="small modal__lead">
          {p}
        </p>
      ))}
      {wanted && (
        <label className="field">
          <span className="small">{L('ui.dialogs.typeTypetoconfirmToConfirm', { typeToConfirm: wanted })}</span>
          <input autoFocus value={typed} spellCheck={false} onChange={(e) => setTyped(e.target.value)} onKeyDown={enter} />
        </label>
      )}
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" autoFocus={ask.danger && !wanted} onClick={() => answer(false)}>
          {L('ui.dialogs.cancel')}
        </button>
        <button className={`btn btn--sm ${ask.danger ? 'btn--danger' : 'btn--primary'}`} autoFocus={!ask.danger} disabled={blocked} onClick={ownClick(() => answer(true))}>
          {ask.confirm}
        </button>
      </footer>
    </Modal>
  )
}

const idOf = (dialog: State['dialog']): string | undefined => (dialog && 'id' in dialog ? dialog.id : undefined)

function DialogBody(): ReactNode {
  const dialog = useStore((s) => s.dialog)
  const dialogAsks = useStore((s) => s.dialogAsks)
  const conv = useStore((s) => (s.dialog && 'id' in s.dialog ? s.conversations.find((c) => c.id === idOf(s.dialog)) : undefined))
  // Its own window only: it may be asked for by an answer that comes once another one has its place.
  const close = (): void => {
    const now = getState().dialog
    if (now?.kind === dialog?.kind && idOf(now) === idOf(dialog)) {
      openDialog(null)
    }
  }
  if (dialog?.kind === 'workspaces') {
    const { edit, copy } = dialog
    if (edit) return <WorkspacePage key={edit} id={edit} onClose={close} />
    // Not copying after all goes back to the workspace it was asked from.
    return <WorkspaceManager onClose={copy ? () => openDialog({ kind: 'workspaces', edit: copy }) : close} create={dialog.create} copy={copy} />
  }
  if (dialog?.kind === 'shortcuts') return <Shortcuts onClose={close} />
  // Each time it is asked for, it starts over, also in the same conversation: its limit may have been taken off.
  if (dialog?.kind === 'search') return <Search key={dialogAsks} conversationId={dialog.conversationId} onClose={close} />
  if (dialog?.kind === 'archived') return <Archived onClose={close} />
  if (dialog?.kind === 'oauth') return <OAuthDialog id={dialog.id} url={dialog.url} onClose={close} />
  if (dialog?.kind === 'feedback') return <FeedbackDialog {...(dialog.image ? { image: dialog.image } : {})} {...(dialog.draft ? { draft: dialog.draft } : {})} {...(dialog.from ? { from: dialog.from } : {})} onClose={close} />
  // The one that asked for the channel, and not one more opened before the answer.
  if (dialog?.kind === 'new-channel') return serves('createChannel') ? <SettingsDialog onClose={() => { if (getState().dialog === dialog) { close() } }} /> : null
  if (dialog?.kind === 'new-agent') {
    return serves('createAgent', 'updateAgent') ? <NewAgentDialog onClose={close} /> : null
  }
  if (dialog?.kind === 'agent-archive') {
    return <AgentArchiveDialog key={dialog.agentId} id={dialog.agentId} onClose={close} />
  }
  if (!dialog || !conv) return null
  if (dialog.kind === 'members') return <MembersDialog conv={conv} onClose={close} />
  if (dialog.kind === 'channel-people') return <ChannelPeopleDialog conv={conv} onClose={close} />
  if (dialog.kind === 'call') {
    return <CallPreview key={conv.id} conversation={conv} onClose={close} />
  }
  // A conversation between two people has no settings of its own.
  if (conv.pair) return null
  // By its channel: what was typed in it is of no other, nor of a new one.
  return <SettingsDialog key={conv.id} conv={conv} onClose={close} />
}

// A channel's name, topic and where its agents answer; a DM's, only where. Without `conv`, a new channel.
function SettingsDialog({ conv, onClose }: { conv?: Conversation; onClose: () => void }): ReactNode {
  const dmName = useStore((s) => (conv?.kind === 'dm' && conv.members[0] ? agentById(s, conv.members[0])?.name : undefined))
  const channel = conv?.kind !== 'dm'
  // A channel's name and topic are its maker's and the admins'; anyone else only sees them.
  // Where a DM's agent answers is up to whoever is in it.
  const editable = useStore((s) => !conv || conv.kind === 'dm' || canEditChannel(s, conv))
  const where = useStore((s) => threadsChoice(s, conv))
  const name = useText(conv?.name ?? '')
  const keepsLabel = channel && onPostgres() && (!conv || serves('renameChannel'))
  const label = useText(conv?.label ?? '')
  const topic = useText(conv?.topic ?? '')
  const threads = useSwitch(!!conv?.threads)
  const answersNow = useStore((s) => (conv?.kind === 'channel' && editable && onPostgres() && serves('setChannelAnswers') ? answeringIn(s, conv) : undefined))
  const [answering, setAnswering] = useState<Answering>()
  const [error, setError] = useState<string | null>(null)
  // On PostgreSQL a new channel says who reads it as it is made, so a closed one is never anyone else's news.
  const whoReads = !conv && onPostgres()
  // Some servers support a topic before they support choosing where agents answer.
  const keepsTopic = serves('setTopic')
  const keepsThreads = serves('setThreads')
  const everyonePresent = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const others = whoReads ? everyonePresent.filter((p) => p.id !== you) : []
  const [everyone, setEveryone] = useState(true)
  const [picked, setPicked] = useState<string[]>([])
  const toggle = (id: string): void => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
  // Saving with no name: the field shakes and goes red, instead of nothing happening.
  const [invalid, setInvalid] = useState(false)
  const [shaking, setShaking] = useState(false)
  // Who answers goes after these, and may be refused alone: saving again then sends none of them once more.
  const taken = (): void => {
    for (const field of [name, label, topic, threads]) {
      field.taken()
    }
  }
  const save = (): void => {
    if (channel && !name.value.trim()) return void (setInvalid(true), setShaking(true))
    const picksThreads = keepsThreads && where === 'pick'
    const changedLabel = keepsLabel && editable && label.next !== (conv?.label ?? '') ? { label: label.next } : {}
    const done = !conv
      ? createChannel(name.value, {
          ...changedLabel,
          ...(whoReads ? { ...(everyone ? {} : { people: picked }), ...(keepsTopic ? { topic: topic.value } : {}) } : {}),
          ...(picksThreads && threads.on ? { threads: true } : {})
        })
      : saveAnswering(conv, answering, saveChannel(conv, {
          ...(channel && editable ? { name: name.next } : {}),
          ...changedLabel,
          ...(channel && editable && keepsTopic ? { topic: topic.next } : {}),
          ...(picksThreads ? { threads: threads.on } : {})
        }).then(taken))
    done.then(onClose, (e: unknown) => setError(message(e)))
  }
  // The Enter that ends a character being composed is the keyboard's.
  const enter = (e: KeyEvent): void => void (e.key === 'Enter' && !e.nativeEvent.isComposing && save())
  const choices = [
    { on: false, label: L('ui.dialogs.inTheConversationLikeAChat'), about: L('ui.dialogs.answersComeRightBelowThe') },
    { on: true, label: L('ui.dialogs.inThreadsOnePerMessage'), about: L('ui.dialogs.eachMessageOpensAThreadOn') }
  ]
  const title = !conv ? L('ui.dialogs.newChannel') : channel ? L('ui.dialogs.nameSettings', { name: conv.name }) : L('ui.dialogs.conversationWithTheAgent', { dmName, hasDmName: dmName != null })
  return (
    <Modal usage="channel" title={title} onClose={onClose}>
      {channel && (
        <label className="field">
          <span className="field__label">{L('ui.dialogs.name')}</span>
          <span className={`row row--center modal__input ${invalid ? 'is-invalid' : ''} ${shaking ? 'is-shaking' : ''}`} onAnimationEnd={() => setShaking(false)}>
            <span className="muted">#</span>
            <input autoFocus className="grow" value={name.value} readOnly={!editable} onChange={(e) => (name.type(e.target.value), setInvalid(false))} onKeyDown={enter} />
          </span>
          <span className="hint">
            {conv
              ? editable || keepsTopic
                ? L('ui.dialogs.lowercaseAndHyphensAppLaunch')
                : L('ui.dialogs.nameTopicAndAgentsAreChanged')
              : whoReads
                ? L('ui.dialogs.lowercaseAndHyphensNameOnly')
                : L('ui.dialogs.lowercaseAndHyphensPayments')}
          </span>
        </label>
      )}
      {keepsLabel && (
        <label className="field">
          <span className="field__label">{L('ui.dialogs.channelLabel')}</span>
          <span className="row row--center modal__input">
            <input className="grow" type="text" aria-label={L('ui.dialogs.channelLabel')} maxLength={200} value={label.value} readOnly={!editable} onChange={(e) => label.type(e.target.value)} onKeyDown={enter} />
          </span>
        </label>
      )}
      {channel && keepsTopic && (conv || whoReads) && (
        <label className="field">
          <span className="field__label">{L('ui.dialogs.topic')}</span>
          <span className="row row--center modal__input">
            <input className="grow" maxLength={500} value={topic.value} readOnly={!editable} onChange={(e) => topic.type(e.target.value)} onKeyDown={enter} />
          </span>
          <span className="hint">
            {editable
              ? L('ui.dialogs.oneLineChannelDescription')
              : L('ui.dialogs.nameTopicAndAgentsAreChanged')}
          </span>
        </label>
      )}
      {whoReads && (
        <div className="field">
          <span className="field__label" id="who-reads">
            {L('ui.dialogs.whoReadsIt')}
          </span>
          <span className="hint">{everyone ? L('ui.dialogs.wholeTeamReadsItUncheckToPick') : L('ui.dialogs.onlyYouAndThePeoplePicked')}</span>
          <div className="member-list" role="group" aria-labelledby="who-reads">
            <button type="button" className={`member ${everyone ? 'is-on' : ''}`} aria-pressed={everyone} onClick={() => setEveryone(!everyone)}>
              <Icon name="users" size={18} />
              <span className="member__text grow">
                <strong>{L('ui.dialogs.wholeTeam')}</strong>
              </span>
              <span className="member__check">{everyone && <Icon name="check" size={13} />}</span>
            </button>
            {others.map((p) => {
              const on = everyone || picked.includes(p.id)
              return (
                <button type="button" key={p.id} className={`member ${on ? 'is-on' : ''}`} aria-pressed={on} disabled={everyone} onClick={() => toggle(p.id)}>
                  <MeAvatar initials={initials(p.name)} picture={p.picture} size={28} />
                  <span className="member__text grow">
                    <strong>{p.name}</strong>
                    <span className="muted small">{roleLabel(p.role)}</span>
                  </span>
                  <span className="member__check">{on && <Icon name="check" size={13} />}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {keepsThreads && where === 'hint' && (
        <div className="field">
          <span className="field__label">{L('ui.dialogs.whereTheAgentsAnswer')}</span>
          <span className="hint">{L(answersNow ? 'ui.channelAnswers.where' : 'ui.dialogs.withMoreThanOnePersonInThe')}</span>
        </div>
      )}
      {keepsThreads && where === 'pick' && <div className="field">
        <span className="field__label" id="answers-where">
          {L('ui.dialogs.whereTheAgentsAnswer')}
        </span>
        <div className="choices" role="radiogroup" {...radioKeys('picks')} aria-labelledby="answers-where">
          {choices.map((c) => (
            <button key={String(c.on)} type="button" role="radio" aria-checked={threads.on === c.on} className={`choice ${threads.on === c.on ? 'is-on' : ''}`} onClick={() => threads.turn(c.on)}>
              <b>{c.label}</b>
              <small>{c.about}</small>
            </button>
          ))}
        </div>
        <span className="hint">{L('ui.dialogs.youCanOpenAThreadOnAMessage')}</span>
      </div>}
      {conv && answersNow && <ChannelAnswersField conv={conv} now={answersNow} picked={answering} onChange={setAnswering} />}
      {error && <p className="field__error">{error}</p>}
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {L('ui.dialogs.cancel')}
        </button>
        <button className="btn btn--primary btn--sm" disabled={channel && !name.value.trim()} onClick={save}>
          {conv ? L('ui.dialogs.save') : L('ui.dialogs.createChannel')}
        </button>
      </footer>
    </Modal>
  )
}

// Who is in the channel: a row per agent, on or off, saved together.
// Who reads a channel: everyone, or only the people picked (the owner and the admins too, unless they are in
// it). Whoever looks after it changes this; anyone in a closed one may leave, and its keeper says who looks
// after it next, or hands it to them and stays. The same rules Leve's groups have (components/leve/team/Group.tsx).
// Leaving and handing over show only where the server answers them (served.ts).
function ChannelPeopleDialog({ conv, onClose }: { conv: Conversation; onClose: () => void }): ReactNode {
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const mayEdit = useStore((s) => canEditChannel(s, conv))
  const keeper = useStore((s) => keepsChannel(s, conv))
  const keptBy = conv.createdBy ?? people.find((p) => p.role === 'owner')?.id
  const others = people.filter((p) => p.id !== you)
  const inIt = conv.people?.map((p) => p.id) ?? []
  const { change, everyone, has, locked, setEveryone, turn } = usePeopleChoice(conv, you)
  const { next, pick } = useNextKeeper(conv, you)
  const [error, setError] = useState<string | null>(null)
  const fail = (e: unknown): void => setError(message(e))
  const save = (): void => (change ? void setChannelPeople(conv.id, change).then(onClose, fail) : onClose())
  const rest = inIt.filter((p) => p !== you)
  // On PostgreSQL a channel is set aside only by its keeper: anyone else leaves it, even when they see no one else in it.
  const aside = rest.length === 0 && (keeper || !onPostgres())
  const leaves = serves('leaveChannel')
  const passes = keeper && rest.length > 0 && serves('passChannel')
  const pass = (): void => void passChannel(conv.id, next).then(onClose, fail)
  const leave = (): void =>
    void leaveChannel(conv.id, keeper && rest.length ? next : undefined).then(() => {
      onClose()
      if (!aside) navigate(completoStart(getState()))
    }, fail)
  return (
    <Modal usage="channel_people" title={L('ui.dialogs.whoReadsName', { name: conv.name })} onClose={onClose}>
      <p className="muted small modal__lead">
        {conv.people
          ? L('ui.dialogs.onlyThePeoplePickedReadThis')
          : L('ui.dialogs.wholeTeamReadsThisChannel')}
      </p>
      <div className="member-list">
        {mayEdit && (
          <button className={`member ${everyone ? 'is-on' : ''}`} disabled={locked} onClick={() => setEveryone(!everyone)}>
            <Icon name="users" size={18} />
            <span className="member__text grow">
              <strong>{L('ui.dialogs.wholeTeam')}</strong>
              {locked && <span className="muted small">{L('ui.dialogs.closedChannelThatHadOther')}</span>}
            </span>
            <span className="member__check">{everyone && <Icon name="check" size={13} />}</span>
          </button>
        )}
        {(mayEdit ? others : people.filter((p) => inIt.includes(p.id))).map((p) => {
          const on = mayEdit ? everyone || has(p.id) : true
          return (
            <button key={p.id} className={`member ${on ? 'is-on' : ''}`} disabled={!mayEdit || everyone} onClick={() => turn(p.id, !on)}>
              <MeAvatar initials={initials(p.name)} picture={p.picture} size={28} />
              <span className="member__text grow">
                <strong>{p.id === you ? L('ui.dialogs.you') : p.name}</strong>
                <span className="muted small">{[roleLabel(p.role), conv.people && p.id === keptBy ? L('ui.dialogs.looksAfterTheChannel') : ''].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="member__check">{on && <Icon name="check" size={13} />}</span>
            </button>
          )
        })}
      </div>
      {conv.people && inIt.includes(you) && (leaves || passes) && (
        <div className="field">
          {keeper && rest.length > 0 && (
            <label className="field">
              <span className="muted small">{L('ui.dialogs.chooseChannelKeeper')}</span>
              <select value={next} onChange={(e) => pick(e.target.value)}>
                {rest.map((p) => (
                  <option key={p} value={p}>
                    {people.find((x) => x.id === p)?.name ?? p}
                  </option>
                ))}
              </select>
            </label>
          )}
          {passes && (
            <button className="btn btn--ghost btn--sm" disabled={!next} onClick={pass}>
              {L('ui.leve.team.group.passItToChosen', { chosen: people.find((x) => x.id === next)?.name ?? '' })}
            </button>
          )}
          {leaves && aside && <span className="muted small">{L('ui.dialogs.onlyYouAreHereLeavingSets')}</span>}
        </div>
      )}
      {error && <p className="field__error">{error}</p>}
      <footer className="modal__foot">
        {conv.people && inIt.includes(you) && leaves && (
          <button className="btn btn--ghost btn--sm" style={{ color: 'var(--danger)' }} onClick={leave}>
            {aside ? L('ui.dialogs.setTheChannelAside') : L('ui.dialogs.leaveTheChannel')}
          </button>
        )}
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {mayEdit ? L('ui.dialogs.cancel') : L('ui.dialogs.close')}
        </button>
        {mayEdit && (
          <button className="btn btn--primary btn--sm" onClick={save}>
            {L('ui.dialogs.save')}
          </button>
        )}
      </footer>
    </Modal>
  )
}

function MembersDialog({ conv, onClose }: { conv: Conversation; onClose: () => void }): ReactNode {
  const { id, name, members } = conv
  const agents = useStore((s) => s.agents.filter(isReleased))
  const { change, has, turn } = useChoice(members)
  const [error, setError] = useState<string | null>(null)
  // Archived agents can't be shown, so they don't show up in the count either (they stay in the channel).
  const inRoom = agents.filter((a) => has(a.id))
  return (
    <Modal usage="channel_agents" title={L('ui.dialogs.agentsInName', { name })} onClose={onClose}>
      <p className="muted small modal__lead">{L('ui.dialogs.whoeverIsInTheChannelReads')}</p>
      <div className="member-list">
        {agents.map((a) => {
          const on = has(a.id)
          return (
            <button key={a.id} className={`member ${on ? 'is-on' : ''}`} aria-pressed={on} onClick={() => turn(a.id, !on)}>
              <AgentAvatar agent={a} size={28} />
              <span className="member__text grow">
                <strong>{a.name}</strong>
                <span className="muted small">
                  @{a.handle}
                  {a.role ? ` · ${a.role}` : ''}
                </span>
              </span>
              <span className="member__check">{on && <Icon name="check" size={13} />}</span>
            </button>
          )
        })}
      </div>
      <ChannelAnswerWarning conv={conv} has={has} />
      {error && <p className="field__error">{error}</p>}
      <footer className="modal__foot">
        <span className="muted small">
          {inRoom.length} {inRoom.length === 1 ? L('ui.dialogs.agent') : L('ui.dialogs.agents')}
        </span>
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {L('ui.dialogs.cancel')}
        </button>
        <button className="btn btn--primary btn--sm" disabled={!change} onClick={() => change && setChannelMembers(id, change).then(onClose, (e: unknown) => setError(message(e)))}>
          {L('ui.dialogs.save')}
        </button>
      </footer>
    </Modal>
  )
}

// Signing a connector in on a server: the authorization page opens here, and its
// last stop (the server's loopback, which this browser can't reach) is pasted back.
function OAuthDialog({ id, url, onClose }: { id: string; url: string; onClose: () => void }): ReactNode {
  const name = useStore((s) => s.connectors.find((c) => c.id === id)?.name ?? L('ui.dialogs.connector'))
  // Connected some other way (the callback reached the server after all): nothing left to paste.
  // On a connector that is each person's, it is my own account that connects: the connector itself has none.
  const connected = useStore((s) => {
    const c = s.connectors.find((x) => x.id === id)
    return (c?.scope === 'person' ? c.mine?.status : c?.status) === 'connected'
  })
  useEffect(() => {
    if (connected) onClose()
  }, [connected, onClose])
  const [pasted, setPasted] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A server on its https address gets the provider's answer itself (src/server's /oauth/callback):
  // nothing to paste, this closes when the connector is in.
  const automatic = (() => {
    try {
      return !!new URL(url).searchParams.get('redirect_uri')?.startsWith(`${location.origin}/oauth/callback`)
    } catch {
      return false
    }
  })()
  const finish = (): void => {
    if (!pasted.trim() || busy) return
    setBusy(true)
    setError(null)
    finishConnectorAuth(pasted).then(
      (ok) => (ok ? onClose() : (setError(L('ui.dialogs.thisAuthorizationRequest')), setBusy(false))),
      (e: unknown) => (setError(message(e)), setBusy(false))
    )
  }
  return (
    <Modal usage="sign_in" title={L('ui.dialogs.connectName', { name })} onClose={onClose}>
      <p className="small modal__lead">
        {L('ui.dialogs.n1OpenTheAuthorizationPage')}
      </p>
      <p>
        <a className="btn btn--primary btn--sm" href={url} target="_blank" rel="noopener noreferrer">
          {L('ui.dialogs.openTheAuthorizationPage')}
        </a>
      </p>
      {automatic ? (
        <p className="small muted">{L('ui.dialogs.n2OnceYouAllowItComeBackHere')}</p>
      ) : (
        <label className="field">
          <span className="field__label">{L('ui.dialogs.n2PasteTheAddressItEndedOn')}</span>
          <span className="row row--center modal__input">
            <input autoFocus className="grow" placeholder="http://127.0.0.1:…/oauth/callback?code=…" value={pasted} onChange={(e) => setPasted(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && finish()} />
          </span>
          <span className="hint">
            {L('ui.dialogs.afterYouAllowItA127001Page')}
          </span>
        </label>
      )}
      {error && <p className="field__error">{error}</p>}
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {L('ui.dialogs.cancel')}
        </button>
        {!automatic && (
          <button className="btn btn--primary btn--sm" disabled={!pasted.trim() || busy} onClick={finish}>
            {L('ui.dialogs.finish')}
          </button>
        )}
      </footer>
    </Modal>
  )
}

// Deleting an archived agent for good, asked with its name typed in: the agents page and the archived list both ask this.
// An imported agent can have no name: then its @handle, which every agent has, is shown and typed instead.
export function confirmDeleteAgent(agent: Pick<Agent, 'handle' | 'id' | 'name'>): Promise<boolean> {
  const handle = agent.handle.trim()
  const called = agent.name.trim() || (handle && `@${handle}`)
  const name = called || L('ui.pages.agent')
  return confirmDialog({
    title: L('ui.dialogs.deleteNameForGood', { name }),
    body: L('ui.dialogs.messagesWrittenByNameRemain', { name }),
    confirm: L('ui.dialogs.deleteName', { name }),
    danger: true,
    typeToConfirm: called
  }).then((ok) => {
    if (ok) void deleteAgent(agent.id)
    return ok
  })
}

// The agents taken out of the sidebar, to see, bring back or delete for good.
function Archived({ onClose }: { onClose: () => void }): ReactNode {
  const agents = useStore((s) => s.agents.filter((a) => a.archived && !a.deleted))
  const admin = useStore(amAdmin)
  return (
    <Modal usage="archived_agents" title={L('ui.dialogs.archivedAgents')} onClose={onClose}>
      <p className="muted small modal__lead">{L('ui.dialogs.theyDontReplyDontRunRoutines')}</p>
      {agents.length === 0 ? (
        <p className="muted small">{L('ui.dialogs.noArchivedAgents')}</p>
      ) : (
        <div className="member-list">
          {agents.map((a) => (
            <div key={a.id} className="member">
              <AgentAvatar agent={a} size={28} />
              <span className="member__text grow">
                <strong>{a.name}</strong>
                <span className="muted small">
                  @{a.handle}
                  {a.role ? ` · ${a.role}` : ''}
                </span>
              </span>
              <button
                className="btn btn--sm btn--ghost"
                onClick={() => {
                  onClose()
                  navigate({ kind: 'agent', id: a.id })
                }}
              >
                {L('ui.dialogs.see')}
              </button>
              <button className="btn btn--sm" onClick={ownClick(() => void archiveAgent(a.id, false))}>
                {L('ui.dialogs.reactivate')}
              </button>
              {admin && a.kind !== 'tuca' && (
                <button className="btn btn--sm btn--ghost member__delete" title={L('ui.dialogs.deleteForGood')} aria-label={L('ui.dialogs.deleteNameForGood2', { name: a.name })} onClick={() => void confirmDeleteAgent(a)}>
                  <Icon name="trash" size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

// ---------- ⌘K: go anywhere by typing ----------

// `group`: the heading over a run of hits (the messages found).
type Hit = { key: string; label: string; detail: string; icon?: IconName; agent?: string; person?: Person; go: () => void; group?: string }

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

// The report, the usage and the Loja are the admins' screens, as in the sidebar (the Loja, once it has something in it).
export const PAGES = (admin = !onPostgres() || reportAdmin(getState())): { label: string; view: View; icon: IconName }[] => {
  const settings = { label: L('ui.dialogs.settings'), view: { kind: 'settings' }, icon: 'gear' } as const
  if (onPostgres()) return [
    ...(serves('tasks', 'saveTask', 'removeTask') ? [{ label: L('ui.dialogs.board'), view: { kind: 'board' }, icon: 'board' } as const] : []),
    ...(serves('addMemory') ? [{ label: L('ui.dialogs.memory'), view: { kind: 'memory' }, icon: 'book' } as const] : []),
    ...(serves('wiki') ? [{ label: 'Wiki', view: { kind: 'wiki' }, icon: 'layers' } as const] : []),
    ...(serves('saveSkill') ? [{ label: 'Skills', view: { kind: 'skills' }, icon: 'layers' } as const] : []),
    ...(serves('docs') ? [{ label: L('ui.dialogs.documents'), view: { kind: 'documents' }, icon: 'folder' } as const] : []),
    ...(serves('listRoutines') ? [{ label: L('ui.dialogs.routines'), view: { kind: 'routines' }, icon: 'clock' } as const] : []),
    ...(admin && serves('report') ? [{ label: L('ui.dialogs.report'), view: { kind: 'report' }, icon: 'report' } as const] : []),
    ...(admin && serves('usage') ? [{ label: L('ui.usage.usage'), view: { kind: 'usage' }, icon: 'chart' } as const] : []),
    ...(admin && serves('usage', 'executions') ? [{ label: L('ui.executions.executions'), view: { kind: 'usage', executions: {} }, icon: 'clock' } as const] : []),
    ...(serves('updateSettings') ? [settings] : [])
  ]
  return [
    { label: L('ui.dialogs.approvals'), view: { kind: 'approvals' }, icon: 'shield' },
    { label: L('ui.dialogs.board'), view: { kind: 'board' }, icon: 'board' },
    { label: L('ui.dialogs.memory'), view: { kind: 'memory' }, icon: 'book' },
    { label: 'Wiki', view: { kind: 'wiki' }, icon: 'layers' },
    { label: L('ui.dialogs.routines'), view: { kind: 'routines' }, icon: 'clock' },
    { label: 'Skills', view: { kind: 'skills' }, icon: 'layers' },
    { label: L('ui.dialogs.documents'), view: { kind: 'documents' }, icon: 'folder' },
    { label: L('ui.dialogs.team'), view: { kind: 'org' }, icon: 'users' },
    ...(admin
      ? ([
          { label: L('ui.dialogs.report'), view: { kind: 'report' }, icon: 'report' },
          { label: L('ui.dialogs.usageAndLimits'), view: { kind: 'usage' }, icon: 'chart' },
          ...(STORE.length ? ([{ label: L('ui.dialogs.store'), view: { kind: 'store' }, icon: 'store' }] as const) : [])
        ] as const)
      : []),
    { label: L('ui.dialogs.connectors'), view: { kind: 'connectors' }, icon: 'plug' },
    { label: L('ui.dialogs.vault'), view: { kind: 'vault' }, icon: 'key' },
    settings
  ]
}

const ABOUT_SHOWN = 60
function hits(s: State): Hit[] {
  const agents = serves('openDm') ? s.agents.filter(isTeam) : []
  return [
    ...s.conversations.filter((c) => c.kind === 'channel' && !c.pair && !c.archived).map((c): Hit => ({
      key: c.id, label: onPostgres() && c.label ? `#${c.name} · ${c.label}` : `#${c.name}`,
      detail: c.topic ?? L('ui.dialogs.channel'), icon: 'hash', go: () => navigate({ kind: 'conversation', id: c.id })
    })),
    ...agents.map((a): Hit => ({ key: `dm-${a.id}`, label: a.name, detail: `${L('ui.dialogs.conversation')}${a.role ? ` · ${a.role}` : ''}`, agent: a.id, go: () => talkTo(a.id) })),
    // In a team, everyone else here: our conversation, made the first time.
    ...s.people.filter((p) => p.id !== s.you && (serves('openPair') || s.conversations.some((c) => pairOther(s, c) === p.id))).map((p): Hit => ({ key: `person-${p.id}`, label: p.name, detail: [L('ui.dialogs.conversation'), p.about.split('\n')[0]!.slice(0, ABOUT_SHOWN)].filter(Boolean).join(' · '), person: p, go: () => void openPair(p.id) })),
    // And what was said with someone no longer here, to read.
    ...s.conversations
      .filter((c) => c.pair && !s.people.some((p) => p.id === pairOther(s, c)))
      .map((c): Hit => ({ key: c.id, label: personName(s, pairOther(s, c) ?? ''), detail: L('ui.dialogs.conversation'), icon: 'user', go: () => navigate({ kind: 'conversation', id: c.id }) })),
    ...(serves('saveAgent') ? agents : []).map((a): Hit => ({ key: `agent-${a.id}`, label: L('ui.dialogs.nameSettings2', { name: a.name }), detail: `@${a.handle}`, icon: 'edit', go: () => navigate({ kind: 'agent', id: a.id }) })),
    ...PAGES(reportAdmin(s)).map((p): Hit => ({ key: p.label, label: p.label, detail: L('ui.dialogs.page'), icon: p.icon, go: () => navigate(p.view) })),
    // Making agents is the admins'.
    ...(amAdmin(s) && serves('ensureTuca', 'saveAgent')
      ? [
          { key: 'tuca-ask', label: L('ui.dialogs.tucaAskForSomething'), detail: L('ui.dialogs.conversation'), icon: 'ask' as const, go: openTuca },
          { key: 'tuca', label: L('ui.dialogs.tucaBuildAnAgent'), detail: L('ui.dialogs.conversation'), icon: 'plus' as const, go: makeWithTuca },
          { key: 'new-agent', label: L('ui.dialogs.newAgentForm'), detail: L('ui.dialogs.action'), icon: 'plus' as const, go: () => navigate({ kind: 'new-agent' }) }
        ]
      : [])
  ]
}

// Wiki pages, documents and messages I see, by their words: the core's own searches, asked a moment after the
// last key (the core takes one message search per person every 250 ms, so the wait is longer than that). What's
// in the trash stays out. What a search that fails would have brought is `missing`, never taken for nothing found, and
// the rest of the list still shows. One held back ('busy': someone else's search was running) is asked again once. Hits
// are kept with the words they answer, so a quick Enter after more typing never opens what an older search found.
const FOUND_EACH = 6
const MESSAGES_SHOWN = 8
const FIND_WAIT_MS = 300
const messagesFor = async (q: string, conversationId?: string): Promise<MessageHit[]> => {
  const ask = (): Promise<MessageHit[]> => call('searchMessages', { q, ...(conversationId && { conversationId }) })
  try {
    return await ask()
  } catch (e) {
    if (!(e instanceof Error && /busy/.test(e.message))) {
      throw e
    }
    await new Promise((done) => { setTimeout(done, 600) })
    return await ask()
  }
}
function searchRevision(s: State, id?: string): string | null {
  if (!id) return s.docsRev + '/' + s.wikiRev + '/' + s.messagesRev
  if (onPostgres() && !s.conversations.some(c => c.id === id)) return null
  return id + '/' + conversationRevision(id) + '/' + s.messagesRev
}
const noList = (): undefined => undefined
// What each search brought. One that failed has no list.
interface Came { wiki?: Hit[]; docs?: Hit[]; messages?: Hit[] }
// `missing`: a search failed. It stays until one ends without a failure, for the notice not to come and go with each
// letter. `retry` asks for the same words again, and what had come stays meanwhile.
export function useFoundHits(q: string, conversationId?: string): { hits: Hit[]; pending: boolean; missing: boolean; retry: () => void } {
  // Invalidate results on a change of audience, even with the search box still open.
  const revision = useStore((s) => searchRevision(s, conversationId))
  const [tries, setTries] = useState(0)
  const [found, setFound] = useState<{ words: string; revision: string; tries: number; came: Came; missing: boolean }>({ words: '', revision: '', tries: 0, came: { wiki: [], docs: [], messages: [] }, missing: false })
  const words = q.trim()
  useEffect(() => {
    if (!words || revision === null) return
    let live = true
    const t = setTimeout(() => {
      void Promise.all([
        conversationId || !serves('wikiSearch') ? [] : call('wikiSearch', { q: words }).catch(noList),
        conversationId || !serves('docSearch') ? [] : call('docSearch', { q: words }).catch(noList),
        words.length >= 2 && serves('searchMessages') ? messagesFor(words, conversationId).catch(noList) : []
      ]).then(([pages, docs, messages]) => {
        if (!live) return
        const said = L('ui.dialogs.messages')
        const came: Came = {
          wiki: pages?.slice(0, FOUND_EACH).map((p): Hit => ({ key: `wiki-${p.title}`, label: p.title, detail: L('ui.dialogs.wikiPage'), icon: 'layers', go: () => navigate({ kind: 'wiki', title: p.title }) })),
          docs: docs
            ?.filter((h) => !h.doc.trashedAt)
            .slice(0, FOUND_EACH)
            .map((h): Hit => ({ key: `doc-${h.doc.id}`, label: h.doc.name, detail: L('ui.dialogs.document'), icon: 'folder', go: () => navigate({ kind: 'documents', folder: h.doc.folderId, doc: h.doc.id }) })),
          // A message opens its conversation on it; a reply in a thread opens the thread too.
          messages: messages?.filter(h => !onPostgres() || getState().conversations.some(c => c.id === h.conversationId)).slice(0, MESSAGES_SHOWN).map(
            (h): Hit => ({
              key: `msg-${h.messageId}`,
              group: said,
              label: h.snippet,
              detail: [h.author, h.where].filter(Boolean).join(' · '),
              icon: 'bubble',
              go: () => {
                if (revision !== searchRevision(getState(), conversationId)) return
                navigate({ kind: 'conversation', id: h.conversationId, message: h.threadId ?? h.messageId })
                if (h.threadId) openThread(h.threadId, h.messageId)
              }
            })
          )
        }
        setFound((was) => {
          // Asked again, a search that fails now leaves what it had brought before.
          const had = was.words === words && was.revision === revision ? was.came : {}
          return { words, revision, tries, missing: pages === undefined || docs === undefined || messages === undefined, came: { wiki: came.wiki ?? had.wiki, docs: came.docs ?? had.docs, messages: came.messages ?? had.messages } }
        })
      })
    }, FIND_WAIT_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [words, conversationId, revision, tries])
  const asking = !!words && revision !== null
  const these = asking && found.words === words && found.revision === revision
  const { wiki, docs, messages } = found.came
  return {
    hits: these ? [...(wiki ?? []), ...(docs ?? []), ...(messages ?? [])] : [],
    pending: asking && !(these && found.tries === tries),
    missing: asking && found.missing,
    retry: () => { setTries((n) => n + 1) }
  }
}

function Shortcuts({ onClose }: { onClose: () => void }): ReactNode {
  const platform = useStore((s) => s.platform)
  const groups = [
    {
      label: L('ui.desktop.navGroup'),
      keys: [
        ['K', L('ui.dialogs.goTo')],
        ['F', L('ui.desktop.find')],
        ['1–9', L('ui.desktop.number')],
        ['[ / ]', L('ui.desktop.history')]
      ] as const
    },
    {
      label: L('ui.desktop.workspaceGroup'),
      keys: [
        ['Shift+B', L('ui.desktop.collapse')],
        ['Shift+F', L('ui.desktop.focus')],
        ...(serves('createChannel') ? [['N', L('ui.dialogs.newChannel')]] as const : []),
        ...(serves('updateSettings') ? [[',', L('ui.dialogs.settings')]] as const : []),
        ['/', L('ui.desktop.keys')]
      ] as const
    }
  ]
  return (
    <Modal usage="shortcuts" title={L('ui.desktop.keys')} onClose={onClose}>
      <div className="desk-keys">
        {groups.map((g, gi) => (
          <section key={g.label} className="desk-keys__group">
            <h3 className="desk-keys__head">{g.label}</h3>
            {gi === 0 && (
              <div className="desk-key">
                <span>{L('ui.desktop.changeRecent')}</span>
                <kbd>Ctrl+Tab</kbd>
              </div>
            )}
            {g.keys.map(([key, title]) => (
              <div key={key} className="desk-key">
                <span>{title}</span>
                <kbd>{shortcut(platform, key)}</kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  )
}

function Search({ onClose, conversationId }: { onClose: () => void; conversationId?: string }): ReactNode {
  const all = useStore(hits)
  const desktop = useDesktopLayout()
  const state = useStore((s) => s)
  const [scopeId, setScopeId] = useState(conversationId)
  const [q, setQ] = useState('')
  const [on, setOn] = useState<string>()
  const { hits: found, pending, missing, retry } = useFoundHits(q, scopeId)
  const scopedConv = scopeId ? state.conversations.find((c) => c.id === scopeId) : undefined
  const scopedName = scopedConv ? conversationTitle(state, scopedConv) : undefined
  const active = state.view?.kind === 'conversation' ? state.view.id : undefined
  const quick: Hit[] = [
    ...(serves('createChannel') ? [{ key: 'new-channel', label: L('ui.dialogs.newChannel'), detail: shortcut(state.platform, 'N'), icon: 'plus' as const, go: () => openDialog({ kind: 'new-channel' }) }] : []),
    ...(active ? [{ key: 'find', label: L('ui.desktop.find'), detail: shortcut(state.platform, 'F'), icon: 'search' as IconName, go: () => openDialog({ kind: 'search', conversationId: active }) }] : []),
    ...(desktop ? [{ key: 'notices', label: L('ui.notices.notifications'), detail: '', icon: 'bell' as const, go: () => window.dispatchEvent(new CustomEvent('tucano:open-notices')) }] : []),
    { key: 'keys', label: L('ui.desktop.keys'), detail: shortcut(state.platform, '/'), icon: 'keyboard', go: () => openDialog({ kind: 'shortcuts' }) }
  ]
  const recent = state.recents.flatMap((id): Hit[] => {
    const c = state.conversations.find((v) => v.id === id && !v.archived)
    return !c ? [] : [{ key: 'recent-' + id, label: conversationTitle(state, c), detail: c.topic ?? '', icon: 'clock', group: L('ui.desktop.recent'), go: () => navigate({ kind: 'conversation', id }) }]
  })
  const query = fold(q.trim().replace(/^[#@]/, ''))
  const near = (query ? [...quick, ...all].filter((h) => fold(`${h.label} ${h.detail}`).includes(query)).sort((a, b) => Number(!fold(a.label).replace(/^#/, '').startsWith(query)) - Number(!fold(b.label).replace(/^#/, '').startsWith(query))) : [...recent.slice(0, 5), ...quick.map((h) => ({ ...h, group: L('ui.desktop.actions') })), ...all.filter((h) => !recent.some((r) => r.key === 'recent-' + h.key)).map((h) => ({ ...h, group: h.group ?? L('ui.dialogs.goTo') }))]).slice(0, query && found.length ? 8 : 12)
  const brought = scopeId ? found : query ? [...near, ...found] : near
  // Last, and only once the answers are in, or a quick click or Enter would take it for the first result: all that these
  // words find, and the filters, are on a page of their own.
  const words = q.trim().slice(0, SEARCH_LIMITS.words)
  const list: Hit[] = pending || !searchServed() || !isLongEnough(words) ? brought : [...brought, { key: 'all-results', label: L('ui.searchPage.all', { q: words }), detail: '', icon: 'search', go: () => {
    startSearch({ kind: 'search', q: words, ...(scopeId === undefined ? {} : { conversation: scopeId }) })
  } }]
  // By what it is and not by its place: what comes of trying again may go above it.
  const at = Math.max(0, list.findIndex((h) => h.key === on))
  const input = useRef<HTMLInputElement>(null)
  // Searched again by itself, as what can be seen changes, with the keyboard on the button that this takes away. React calls
  // it just before the button goes (keep-keyboard.ts).
  const backFrom = useCallback((button: HTMLButtonElement | null) => () => {
    if (button === document.activeElement) {
      input.current?.focus()
    }
  }, [])
  const close = useRef(onClose)
  useLayoutEffect(() => {
    close.current = onClose
  }, [onClose])
  useLayoutEffect(followEnter, [])
  // On the page, not in the field: a click on the list or beside the field takes the keyboard out of it.
  useLayoutEffect(
    () =>
      takeKeyboard(input.current, () => {
        close.current()
      }),
    []
  )
  useLayoutEffect(() => {
    document.getElementById('hit-' + at)?.scrollIntoView?.({ block: 'nearest' })
  }, [at, q, list.length])
  // How the search ended, once it does: led somewhere, matched nothing, or was given up on (usage.ts). One that failed
  // didn't tell whether anything matches.
  const ended = useRef<Parameters<typeof searchClosed>[0]>('empty')
  if (ended.current !== 'picked') ended.current = !q.trim() ? 'empty' : !brought.length && !pending && !missing ? 'nothing' : 'left'
  useEffect(() => {
    used('search_open')
    return () => searchClosed(ended.current)
  }, [])
  const pick = (h: Hit | undefined): void => {
    if (!h) return
    ended.current = 'picked'
    onClose()
    h.go()
  }
  return (
    <div className="modal modal--top app-search" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="search" role="dialog" aria-label={L('ui.dialogs.goTo')}>
        <div className="search__input">
          <Icon name={scopeId ? 'search' : 'spark'} size={16} />
          {scopedName && (
            <span className="desk-scope">
              <span>{scopedConv?.kind === 'channel' && !scopedConv.pair ? `#${scopedName}` : scopedName}</span>
              <button type="button" aria-label={L('ui.dialogs.goTo')} onClick={() => (setScopeId(undefined), input.current?.focus())}>
                <Icon name="x" size={11} />
              </button>
            </span>
          )}
          <input
            ref={input}
            role="combobox" aria-expanded="true" aria-controls="results" aria-activedescendant={list[at] ? 'hit-' + at : undefined}
            value={q}
            placeholder={scopeId ? L('ui.desktop.scope') : L('ui.dialogs.goToAChannelAgentPageWiki', { team: teamMode(state) })}
            onChange={(e) => {
              setQ(e.target.value)
              setOn(undefined)
            }}
            onKeyDown={(e) => {
              if (isHeldOrComposing(e.nativeEvent)) {
                return
              }
              if (e.key === 'Backspace' && !q && scopeId) setScopeId(undefined)
              else if (e.key === 'ArrowDown') setOn(list[Math.min(at + 1, list.length - 1)]?.key)
              else if (e.key === 'ArrowUp') setOn(list[Math.max(at - 1, 0)]?.key)
              else if (e.key === 'Enter') pick(list[at])
              else return
              e.preventDefault()
            }}
          />
          <kbd>esc</kbd>
        </div>
        {/* Out of the list, where only what can be picked goes. A click leaves the keyboard in the field, also the second of a
            double one, by when the button is gone. */}
        <div className="search__status" role="presentation" onMouseDown={(e) => { e.preventDefault() }}>
          {/* Always here, for a screen reader to hear what comes into it. */}
          <div role="status">
            {missing && (
              <p className="muted small search__missing">
                {pending ? (
                  L('ui.dialogs.searching')
                ) : (
                  <>
                    {L('ui.dialogs.someResultsDidntCome')}{' '}
                    <button
                      ref={backFrom}
                      type="button"
                      className="text-btn"
                      onClick={(e) => {
                        if (!isRepeat(e)) {
                          retry()
                          input.current?.focus()
                        }
                      }}
                    >
                      {L('ui.dialogs.tryAgain')}
                    </button>
                  </>
                )}
              </p>
            )}
          </div>
        </div>
        <div className="search__list" id="results" role="listbox">
          {brought.length === 0 && !missing && <p className="muted small search__none">{scopeId && !query ? L('ui.desktop.scope') : pending ? L('ui.dialogs.searching') : `${L('ui.dialogs.nothingMatching')} “${q}”.`}</p>}
          {list.map((h, i) => {
            const agent = h.agent ? agentById(state, h.agent) : undefined
            const head = h.group && h.group !== list[i - 1]?.group ? h.group : null
            return (
              <Fragment key={h.key}>
                {head && <div className="search__group">{head}</div>}
                {/* The second click of a double one may have been for "Try again", whose place this took. */}
                <button id={'hit-' + i} role="option" aria-selected={i === at} tabIndex={-1} className={`search__hit ${i === at ? 'is-on' : ''}`} onMouseEnter={() => setOn(h.key)} onMouseDown={(e) => { if (e.detail > 1) { e.preventDefault() } }} onClick={(e) => { if (!isRepeat(e)) { pick(h) } }}>
                  {agent ? <AgentAvatar agent={agent} size={18} /> : h.person ? <MeAvatar initials={initials(h.person.name)} picture={h.person.picture} size={18} /> : <Icon name={h.icon ?? 'hash'} size={15} />}
                  <span className="grow">{h.label}</span>
                  <span className="muted small">{h.detail}</span>
                </button>
              </Fragment>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// ---------- the right-click menu ----------

// `checked`: an on/off item, ticked while on.
export type MenuItem = { label: string; icon?: IconName; danger?: boolean; checked?: boolean; onClick: () => void } | 'separator'
// `head`: a few lines over the items, saying what they act on (an invite: whom for, when it was sent), and whose face.
// `from`: the button that opened it. The keyboard goes into the menu, and back to that button when it closes.
export type MenuState = { x: number; y: number; items: MenuItem[]; head?: { title: string; lines: string[]; picture?: ReactNode }; from?: HTMLElement } | null

export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  // Keep it on screen, from the first time it is drawn. By its own size: it is still growing as it opens.
  useLayoutEffect(() => {
    if (!menu) {
      return
    }
    const { offsetHeight = 200, offsetWidth = 220 } = ref.current ?? {}
    setPos({ x: Math.min(menu.x, window.innerWidth - offsetWidth - 8), y: Math.min(menu.y, window.innerHeight - offsetHeight - 8) })
  }, [menu])
  useEffect(() => {
    if (!menu) return
    used('context_menu')
    const close = (): void => onClose()
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu, onClose])
  // The one given last: each time the page is drawn, it may be another. Esc is taken once for each menu, and not again with
  // each of these: a window that opened over the menu would count as one from before.
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useEffect(() => (menu ? takeEsc(() => {
    menu.from?.focus()
    close.current()
  }) : undefined), [menu])
  // It stays on the page while closed.
  const isOpen = menu !== null
  useLayoutEffect(() => (isOpen ? followEnter() : undefined), [isOpen])
  // Apart from the above, which runs again with each `onClose`: the focus would go back to the first item.
  useEffect(() => {
    if (menu?.from) {
      itemsOf(ref.current)[0]?.focus({ preventScroll: true })
    }
  }, [menu])
  if (!menu) return null
  const onKeyDown = (e: KeyEvent<HTMLDivElement>): void => {
    if (!menu.from) {
      return
    }
    stepInMenu(e)
    if (e.key === 'Tab') {
      // From the button, the focus goes on to what comes after it.
      menu.from.focus()
      onClose()
    }
  }
  return (
    <div ref={ref} className="menu" role="menu" aria-label={menu.head === undefined ? undefined : [menu.head.title, ...menu.head.lines].join(', ')} style={{ left: pos?.x ?? menu.x, top: pos?.y ?? menu.y }} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      {menu.head && (
        <div className={`menu__head ${menu.head.picture === undefined ? '' : 'has-face'}`}>
          {menu.head.picture}
          <strong>{menu.head.title}</strong>
          {menu.head.lines.map((l, i) => (
            <span key={i} className="muted small">
              {l}
            </span>
          ))}
        </div>
      )}
      {menu.items.map((it, i) =>
        it === 'separator' ? (
          <div key={i} className="menu__sep" />
        ) : (
          <button
            key={i}
            role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={it.checked}
            className={`menu__item ${it.danger ? 'is-danger' : ''}`}
            onClick={() => {
              // Before what it does: a dialog gives the focus back to what had it, and this item is gone by then.
              menu.from?.focus()
              onClose()
              it.onClick()
            }}
          >
            {it.icon && <Icon name={it.icon} size={14} />}
            {it.label}
            {it.checked && (
              <span className="menu__check">
                <Icon name="check" size={13} />
              </span>
            )}
          </button>
        )
      )}
    </div>
  )
}
