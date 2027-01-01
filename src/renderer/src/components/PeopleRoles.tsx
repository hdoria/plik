// People and roles on PostgreSQL (#34): my picture, my name and what I do, my theme and language, my devices, what I may do now, who is here with
// their base and custom roles, invites, custom roles and what every member holds. The whole settings screen stays off there:
// this page asks only for what the server serves on PostgreSQL (src/server/postgres-people.ts), and offers each action
// only while the reader's permissions, role and access allow it. A member with invite_members may invite if their
// own access is unrestricted. Every change is decided again by the server, and
// every page it touches reads its part again when the people or the invites change (the 'people' and 'invites'
// events), without reloading.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { accessSummary, restricted, withTeams } from '../../../shared/access'
import { L } from '../../../shared/lang'
import { type AccessView, MAX_ROLE_NAME, PERMISSIONS, type PendingInvite, type Permission, type RoleView, SENSITIVE } from '../../../shared/administration'
import { cleanName } from '../../../shared/names'
import { abilities, mayAct, mayChangeBaseRole, oversees, type PeopleAndRoles, type PersonView } from '../../../shared/people-view'
import type { Person } from '../../../shared/types'
import { readAgain } from '../read-again'
import { FailedError, NoAnswer, RpcRejection } from '../rpc-errors'
import { call } from '../rpc'
import { initials, inviteLink, openDialog, roleLabel, setMyLanguage, setMySkin, setMyTheme, setMyTyping, toast, useStore, youPerson } from '../store'
import { onPostgres, serves } from '../served'
import { productName } from '../brand'
import { usePersonRemoval } from '../person-removal'
import { radioKeys } from '../radio-keys'
import { AccessOriginsButton, LoadFailed } from './AccessOrigins'
import { AgentComputersCard } from './AgentComputers'
import { MyAiAccountsCard } from './AiAccounts'
import { MyAiUse, PersonAiLimitDialog, readsAiLimits, setsAiLimits } from './AiLimitOf'
import { AiProvidersCard } from './AiProviders'
import { MyFileRoom } from './AttachmentRoom'
import { CompanySignInCard, MyCompanyAccountRow } from './CompanySignIn'
import { ConnectionsCard } from './Connections'
import { confirmDialog } from './Dialogs'
import { message } from './Invite'
import { aboutEmail, emailTrouble, InviteEmailDialog, InviteEmailField } from './InviteEmail'
import { inviteDates } from './InviteFlow'
import { InviteTeamsField, useInviteTeams } from './InviteTeams'
import { inTeams, readyInvite, useKeptInvite } from './ready-invite'
import { MemberAccessButton, MemberAccessFields, useMemberAccess } from './MemberAccess'
import { Modal } from './Modal'
import { MyEmailRow } from './MyEmail'
import { MyNameForm } from './MyNameForm'
import { MyPictureRow } from './MyPictureRow'
import { MyDevices } from './People'
import { Card, LanguagePicker, Page, ServerPictureRow, Toggle } from './Pages'
import { PersonAvatar } from './PersonPicture'
import { PushCard } from './PushCard'
import { RowAction } from './RowAction'
import { InviteKind, SharedInviteForm, SharedInviteStatus, useSharedInvite } from './SharedInvite'
import type { SharedLink } from './SharedInvite'
import { SkinPicker } from './SkinPicker'
import { suspend, SuspendedCard, suspends } from './Suspension'
import { ExitButton, TeamHistory } from './TeamHistory'
import { TeamsCard } from './Teams'
import { TeamWhatsApp } from './WhatsApp'
import { WebSearchCard } from './WebSearchKey'
import { Icon } from './ui'
import '../people-roles.css'

const PERMISSION_LABEL: Record<Permission, () => string> = {
  post: () => L('ui.peopleRoles.permPost'),
  talk_to_agents: () => L('ui.peopleRoles.permTalkToAgents'),
  dm_agents: () => L('ui.peopleRoles.permDmAgents'),
  create_channels: () => L('ui.peopleRoles.permCreateChannels'),
  use_computers: () => L('ui.peopleRoles.permUseComputers'),
  invite_members: () => L('ui.peopleRoles.permInviteMembers'),
  manage_agents: () => L('ui.peopleRoles.permManageAgents'),
  manage_members: () => L('ui.peopleRoles.permManageMembers'),
  manage_roles: () => L('ui.peopleRoles.permManageRoles')
}
const permissionLabel = (p: Permission): string => PERMISSION_LABEL[p]()

const failed = (e: unknown): void => toast(message(e))

// The invites as last read, null until they come, and how many times they could not be read since.
interface Invites { list: PendingInvite[] | null; lost: number }
const NO_INVITES_YET: Invites = { list: null, lost: 0 }

// How many answers about who reads were lost since one came. `over`: the page asks no more by itself.
const NOTHING_LOST = { over: false, times: 0 }

export function PeopleRolesPage(): ReactNode {
  // Both change with the events a committed change sends: this page reads its part again then.
  const people = useStore((s) => s.people)
  const invitesRev = useStore((s) => s.invitesRev)
  // A people event may be a demotion. Empty the history and close access editors until this list is verified.
  // `ask`: which time of asking brought it. `asks` counts them, the ones that got no answer too.
  const [loaded, setLoaded] = useState<{ view: PeopleAndRoles; people: typeof people; ask: number } | null>(null)
  const asks = useRef(0)
  const view = loaded?.view
  const access = view?.access
  const [invites, setInvites] = useState(NO_INVITES_YET)
  const [invitesTries, setInvitesTries] = useState(0)
  const [lost, setLost] = useState(NOTHING_LOST)
  const [tries, setTries] = useState(0)
  // How many times the server refused to say who reads: what the reader chose in the history goes then.
  const [refusals, setRefusals] = useState(0)

  useEffect(() => readAgain(async () => {
    asks.current += 1
    const ask = asks.current
    return { view: await call('peopleAndRoles'), ask }
  }, ({ view, ask }) => {
    setLoaded({ view, people, ask })
    setLost(NOTHING_LOST)
  }, (again, _before, reason) => {
    if (!(reason instanceof NoAnswer)) {
      setRefusals((n) => n + 1)
    }
    // Without an answer the last list stays, and any window open over it, unless the reader's role changed.
    setLoaded((last) => (last && people.some((p) => p.id === last.view.access.id && p.role === last.view.access.role) ? last : null))
    setLost(({ times }) => ({ over: !again, times: times + 1 }))
  }), [people, tries])

  // Suspending or reactivating moves a row to the other list, so the focus follows it there.
  const [landing, setLanding] = useState<{ list: 'people' | 'suspended'; id: string } | null>(null)
  useEffect(() => {
    const row = landing && [...document.querySelectorAll<HTMLElement>(`.people-roles__${landing.list} [data-person-id]`)].find((r) => r.dataset['personId'] === landing.id)
    if (!row) return
    if (!document.activeElement || document.activeElement === document.body) row.focus()
    setLanding(null)
  }, [landing, view])

  const me = useStore(youPerson)
  const down = useStore((s) => s.coreDown)
  const verified = loaded?.people === people && !!me && me.id === access?.id && me.role === access.role
  const admin = verified && (me.role === 'owner' || me.role === 'admin')
  // While the list is read again, what everyone saw in the last one; a demotion empties it at once.
  const seen = loaded && me?.id === access?.id && me?.role === access?.role && access?.role !== 'member' ? loaded.people : []
  // Stays through that reading, with the key someone may be typing: the news itself says each person's role.
  const connects = me?.id === access?.id && me?.role === access?.role && (me?.role === 'owner' || me?.role === 'admin')
  const mayScope = admin && serves('setPersonAccess')
  const mayInvite = !!access && abilities(access).invite && serves('openInvites')
  useEffect(() => {
    if (!mayInvite) return void setInvites(NO_INVITES_YET)
    return readAgain(async () => await call('openInvites'), (list) => {
      setInvites({ list, lost: 0 })
    }, (again, before, reason) => {
      // The first one lost is not worth a word: the next is on its way. The list that came before stays, unless the
      // server refused it: the reader may no longer invite.
      setInvites((last) => ({ list: reason instanceof NoAnswer ? last.list : null, lost: last.lost + (before > 0 || !again ? 1 : 0) }))
    })
  }, [mayInvite, invitesRev, people, invitesTries])
  useKeptInvite(invites.list)
  const shared = useSharedInvite(mayInvite && admin && serves('sharedInvite'))
  const removal = usePersonRemoval(access?.role === 'owner' || access?.role === 'admin')

  return (
    <Page title={L('ui.peopleRoles.title')}>
      <div className="people-roles">
        <ProfileCard />
        <AppearanceCard />
        <DevicesCard />
        <PushCard />
        {admin && !down && onPostgres() && serves('setWorkspacePicture') && (
          <Card title={L('ui.pages.workspace')}>
            <ServerPictureRow key={me.id} />
          </Card>
        )}
        {connects && !down && onPostgres() && serves('aiSettings') && <AiProvidersCard key={`ai-${me?.id}`} />}
        {me?.role === 'member' && !down && onPostgres() && serves('myAiAccounts') && <MyAiAccountsCard key={`my-ai-${me.id}`} />}
        {connects && !down && onPostgres() && serves('connections') && <ConnectionsCard key={`connections-${me?.id}`} />}
        {connects && !down && onPostgres() && serves('webSearch') && <WebSearchCard key={`web-search-${me?.id}`} />}
        {connects && !down && onPostgres() && serves('agentComputers') && <AgentComputersCard key={`computers-${me?.id}`} />}
        {connects && me?.role === 'owner' && !down && onPostgres() && serves('companySignIn') && <CompanySignInCard key={`company-${me.id}`} />}
        {admin && !down && onPostgres() && serves('whatsappState') && <TeamWhatsApp key={me.id} />}
        {removal.dialog}
        <LoadFailed lost={lost.times} name={L('ui.peopleRoles.title')} retry={() => { setTries((n) => n + 1) }} />
        {access && (
          <>
            <YouCard access={access} canLeave={loaded?.people === people && access.role !== 'owner' && serves('leave')} />
            <PeopleCard access={access} view={view} profiles={mayScope ? people : []} seen={seen} remove={removal.remove} onSuspended={(id) => setLanding({ list: 'suspended', id })} />
            {suspends() && <SuspendedCard key={`suspended-${access.id}`} access={access} people={view.suspended ?? []} remove={removal.remove} onOpen={(id) => setLanding({ list: 'people', id })} />}
            {onPostgres() && serves('teams') && <TeamsCard key={access.id} access={access} people={view.people} />}
            {mayInvite && <InvitesCard access={access} invites={invites} retry={() => { setInvitesTries((n) => n + 1) }} shared={shared} people={view.people} canIssue={verified && !restricted(me)} mayScope={mayScope} />}
            {(abilities(access).editRoles || view.roles.length > 0) && <RolesCard access={access} view={view} />}
            {loaded && (oversees(access) || abilities(access).editDefaults) && <DefaultsCard access={access} members={view.members} ask={loaded.ask} asks={asks} askAgain={() => { setTries((n) => n + 1) }} />}
            {(access.role === 'owner' || access.role === 'admin') && access.permissions.includes('manage_members') && (
              // One for each reader and role, as the last answer says and as the news say: what was chosen as another goes with it.
              <TeamHistory key={['history', access.id, access.role, me?.id, me?.role, refusals].join(' ')} confirmed={loaded?.people === people} over={lost.over} people={view.people} suspended={view.suspended ?? []} owner={access.role === 'owner'} />
            )}
          </>
        )}
      </div>
    </Page>
  )
}

// ---------- when I am writing ----------

// Whether the others see when I am writing (docs/postgres-typing.md).
function TypingRow(): ReactNode {
  const shown = useStore((s) => s.settings.typingHidden !== true)
  return (
    <div className="key-row">
      <Icon name="edit" />
      <div className="grow">
        <strong>{L('ui.typingLine.showMine')}</strong>
        <p className="muted small">{L('ui.typingLine.showMineLead')}</p>
      </div>
      <Toggle label={L('ui.typingLine.showMine')} on={shown} onChange={(on) => { setMyTyping(!on) }} />
    </div>
  )
}

// ---------- my name ----------

// The profile's own picture and form (MyPictureRow, MyNameForm), each while this server answers it.
function ProfileCard(): ReactNode {
  const me = useStore(youPerson)
  const picture = serves('setMyPicture')
  const name = serves('setMyName')
  if (!me || (!picture && !name)) return null
  return (
    <Card title={L('ui.people.you2')}>
      {picture && <MyPictureRow name={me.name} />}
      {name && <MyNameForm me={me} />}
      {serves('myEmail', 'askMyEmail', 'confirmMyEmail') && <MyEmailRow key={me.id} personId={me.id} />}
      {serves('myCompanyAccount', 'linkCompanyAccount', 'unlinkCompanyAccount') && onPostgres() && <MyCompanyAccountRow key={`company-${me.id}`} />}
      {serves('typing', 'setMyTyping') && <TypingRow />}
    </Card>
  )
}

// ---------- my theme, look and language ----------

function AppearanceCard(): ReactNode {
  const theme = useStore((s) => s.settings.theme ?? 'system')
  return (
    <Card title={L('ui.pages.appearance')} lead={L('ui.pages.tucanosAppearanceForYouOnly', { product: productName() })}>
      <div className="key-row people-roles__theme">
        <Icon name="sun" />
        <div className="grow">
          <strong>{L('ui.pages.theme')}</strong>
          <p className="muted small">{L('ui.pages.systemFollowsTheComputers')}</p>
        </div>
        <div className="segmented" role="radiogroup" {...radioKeys('moves')} aria-label={L('ui.pages.theme')}>
          {(['system', 'light', 'dark'] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={theme === t} className={theme === t ? 'is-active' : ''} onClick={() => setMyTheme(t)}>
              {t === 'system' ? L('ui.pages.system') : t === 'light' ? L('ui.pages.light') : L('ui.pages.dark')}
            </button>
          ))}
        </div>
      </div>
      {serves('setMySkin') && <SkinPicker onPick={setMySkin} />}
      {onPostgres() && serves('setMyLanguage') && (
        <div className="key-row people-roles__theme">
          <Icon name="globe" />
          <strong className="grow">{L('ui.settingsStructure.language')}</strong>
          <LanguagePicker onChange={setMyLanguage} />
        </div>
      )}
    </Card>
  )
}

// ---------- my devices ----------

// Where I am signed in (docs/postgres-devices.md), each one disconnectable, as Settings lists them on SQLite
// (MyDevices): only while this server answers both, and read again when the people change.
function DevicesCard(): ReactNode {
  const people = useStore((s) => s.people)
  if (!serves('myDevices', 'removeDevice')) return null
  return (
    <Card title={L('ui.leve.team.sharedDevices.yourDevices')}>
      <MyDevices count={0} lead={L('ui.leve.team.sharedDevices.whereYouAreSignedInADevice')} refresh={people} />
    </Card>
  )
}

// ---------- what I may do ----------

function YouCard({ access, canLeave }: { access: AccessView; canLeave: boolean }): ReactNode {
  return (
    <Card title={L('ui.peopleRoles.yourAccess')} lead={L('ui.peopleRoles.whatYouCanDoHereNow')} action={canLeave && <ExitButton kind="leave" />}>
      <div className="people-roles__you" data-testid="my-access">
        <p className="people-roles__line">
          <span className="muted small">{L('ui.peopleRoles.baseRole')}</span>
          <span className={`tag ${access.role === 'owner' ? 'tag--agent' : ''}`}>{roleLabel(access.role)}</span>
          {access.roles.map((r) => (
            <span key={r.id} className="tag people-roles__role">
              {r.name}
            </span>
          ))}
        </p>
        <Permissions list={access.permissions} />
        {readsAiLimits() && <MyAiUse key={access.id} id={access.id} />}
        {serves('myAttachmentRoom') && <MyFileRoom />}
      </div>
    </Card>
  )
}

function Permissions({ list }: { list: readonly Permission[] }): ReactNode {
  if (!list.length) return <p className="muted small">{L('ui.peopleRoles.noPermissions')}</p>
  return (
    <ul className="people-roles__perms" aria-label={L('ui.peopleRoles.permissions')}>
      {list.map((p) => (
        <li key={p} data-permission={p}>
          {permissionLabel(p)}
        </li>
      ))}
    </ul>
  )
}

// ---------- people ----------

// `profiles`: the people whose selection this reader may edit. `seen`: those whose access the server sent them.
function PeopleCard({ access, view, profiles, seen, remove, onSuspended }: { access: AccessView; view: PeopleAndRoles; profiles: Person[]; seen: Person[]; remove: (p: PersonView) => void; onSuspended: (id: string) => void }): ReactNode {
  const [editing, setEditing] = useState<string | null>(null)
  const [limiting, setLimiting] = useState<string | null>(null)
  const limits = (access.role === 'owner' || access.role === 'admin') && setsAiLimits()
  const limited = limits ? view.people.find((p) => p.id === limiting) : undefined
  const members = new Map(profiles.filter((p) => p.role === 'member').map((p) => [p.id, p]))
  const roleName = (id: string): string | undefined => view.roles.find((r) => r.id === id)?.name
  const target = view.people.find((p) => p.id === editing)
  return (
    <Card title={L('ui.peopleRoles.people')} lead={L('ui.peopleRoles.whoHasAccessNow')}>
      <div className="table people-roles__people">
        {view.people.map((p) => {
          const roles = (p.roles ?? []).map(roleName).filter((n): n is string => !!n)
          const editRoles = p.role === 'member' && mayAct(access, p, 'manage_roles') && view.roles.length > 0
          const member = p.role === 'member' && mayAct(access, p, 'manage_members') && members.get(p.id)
          return (
            <div key={p.id} className="table__row people-roles__person" data-person={p.name} data-person-id={p.id} role="group" aria-label={p.name} tabIndex={-1}>
              <PersonAvatar id={p.id} initials={initials(p.name)} size={30} />
              <div className="grow person-row__who">
                <span>
                  <strong>{p.name}</strong>
                  {p.id === access.id && <span className="muted"> {L('ui.people.you')}</span>}
                </span>
                {roles.length > 0 && <span className="muted small">{roles.join(' · ')}</span>}
                <SeenLine person={p} self={p.id === access.id} seen={seen.find((x) => x.id === p.id)} reads={access.permissions.includes('manage_members')} />
                {p.permissions && p.id !== access.id && <span className="muted small people-roles__effective">{p.permissions.length ? p.permissions.map(permissionLabel).join(' · ') : L('ui.peopleRoles.noPermissions')}</span>}
              </div>
              <div className="people-roles__actions">
                {mayChangeBaseRole(access, p) ? (
                  <select className="person-row__role" aria-label={L('ui.people.nameSRole', { name: p.name })} value={p.role} onChange={(e) => void call('setRole', { id: p.id, role: e.target.value as 'admin' | 'member' }).catch(failed)}>
                    <option value="member">{roleLabel('member')}</option>
                    <option value="admin">{roleLabel('admin')}</option>
                  </select>
                ) : (
                  <span className={`tag ${p.role === 'owner' ? 'tag--agent' : ''}`}>{roleLabel(p.role)}</span>
                )}
                {member && <MemberAccessButton person={member} />}
                {editRoles && <RowAction icon="shield" label={L('ui.peopleRoles.editRoles')} name={L('ui.peopleRoles.editRolesOf', { name: p.name })} onClick={() => setEditing(p.id)} />}
                {limits && <RowAction icon="gauge" label={L('ui.aiLimit.person')} name={L('ui.aiLimit.personOf', { name: p.name })} onClick={() => { setLimiting(p.id) }} />}
                {suspends() && mayAct(access, p, 'manage_members') && (
                  <RowAction icon="pause" label={L('ui.suspension.suspend')} name={L('ui.suspension.suspendName', { name: p.name })} onClick={() => void suspend(access, p).then((done) => done && onSuspended(p.id))} />
                )}
                {mayAct(access, p, 'manage_members') && <RowAction danger icon="trash" label={L('ui.people.remove')} name={L('ui.people.removeName2', { name: p.name })} onClick={() => remove(p)} />}
              </div>
            </div>
          )
        })}
      </div>
      {target && <PersonRolesDialog key={target.id} access={access} person={target} roles={view.roles} onClose={() => setEditing(null)} />}
      {limited && <PersonAiLimitDialog key={limited.id} person={limited} onClose={() => { setLimiting(null) }} />}
    </Card>
  )
}

// What this person sees with their teams counted in, as a way into where each part comes from. Someone who isn't sent
// that total may still open it, for themselves or when they manage members.
function SeenLine({ person, self, seen, reads }: { person: PersonView; self: boolean; seen?: Person; reads: boolean }): ReactNode {
  if (seen) return <AccessSummary person={person} self={self} seen={seen} />
  return self || reads ? <AccessOriginsButton person={person} self={self} /> : null
}

function AccessSummary({ person, self, seen }: { person: PersonView; self: boolean; seen: Person }): ReactNode {
  const agents = useStore((s) => s.agents)
  const conversations = useStore((s) => s.conversations)
  return (
    <AccessOriginsButton person={person} self={self}>
      {accessSummary(withTeams(seen), agents, conversations.filter((c) => c.kind === 'channel'))}
    </AccessOriginsButton>
  )
}

// A member's custom roles. A role holding what the reader may not give can't be given or taken here. Saving sends
// only the roles ticked or unticked here: one given or taken elsewhere while this stayed open stays as it is now.
function PersonRolesDialog({ access, person, roles, onClose }: { access: AccessView; person: PersonView; roles: RoleView[]; onClose: () => void }): ReactNode {
  const [shown] = useState<string[]>(person.roles ?? [])
  const [picked, setPicked] = useState<string[]>(shown)
  const [busy, setBusy] = useState(false)
  const grantable = abilities(access).grantable
  const mine = (r: RoleView): boolean => r.permissions.every((p) => grantable.includes(p))
  const save = (): void => {
    const add = picked.filter((id) => !shown.includes(id))
    const remove = shown.filter((id) => !picked.includes(id))
    if (!add.length && !remove.length) return onClose()
    setBusy(true)
    void call('setPersonRoles', { id: person.id, add, remove }).then(onClose, (e: unknown) => (failed(e), setBusy(false)))
  }
  return (
    <Modal title={L('ui.peopleRoles.nameSRoles', { name: person.name })} onClose={onClose}>
      <p className="small modal__lead">{L('ui.peopleRoles.pickTheRoles')}</p>
      <div className="people-roles__picks">
        {roles.map((r) => (
          <label key={r.id} className={`check ${mine(r) ? '' : 'is-disabled'}`}>
            <input type="checkbox" checked={picked.includes(r.id)} disabled={!mine(r)} onChange={(e) => setPicked((now) => (e.target.checked ? [...now, r.id] : now.filter((x) => x !== r.id)))} />
            <span>
              <strong>{r.name}</strong>
              <span className="muted small"> · {r.permissions.map(permissionLabel).join(', ') || L('ui.peopleRoles.noPermissions')}</span>
            </span>
          </label>
        ))}
      </div>
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {L('ui.invite.cancel')}
        </button>
        <button className="btn btn--primary btn--sm" disabled={busy} onClick={save}>
          {L('ui.people.save')}
        </button>
      </footer>
    </Modal>
  )
}

// ---------- invites ----------

// Whom this server is emailing the invite to, for the window with its link.
const emailed = (to: string, mail: PendingInvite['mail']) => (mail === undefined ? {} : { email: { mail, to } })

// What became of the email with this invite. One the mail server didn't say it took has its own mark: it may have arrived,
// with only the answer lost. Here goes what to do about it.
const mailLine = ({ expired, mail, needsAnother }: PendingInvite, renews: boolean): string => {
  if (needsAnother) {
    return renews ? L('ui.invite.needsAnotherHow') : L('ui.invite.needsAnotherWhy')
  }
  if (expired || mail === undefined) {
    return ''
  }
  if (mail === 'failed') {
    return renews ? L('ui.invite.mailFailedHow') : L('ui.invite.mailUnconfirmed')
  }
  return mail === 'sent' ? L('ui.invite.mailSent') : L('ui.invite.mailWaiting')
}

function InvitesCard({ access, invites: { list: invites, lost }, retry, shared, people, canIssue, mayScope }: { access: AccessView; invites: Invites; retry: () => void; shared: SharedLink; people: PersonView[]; canIssue: boolean; mayScope: boolean }): ReactNode {
  // A permission check must never turn a scoped draft into an unrestricted invitation.
  const [making, setMaking] = useState<{ access: AccessView; many: boolean; mayScope: boolean } | null>(null)
  const canCreate = canIssue && serves('invitePerson')
  const now = Date.now()
  const mayHandle = (i: PendingInvite): boolean => i.role === 'member' || abilities(access).inviteAdmins
  const renews = (i: PendingInvite): boolean => mayHandle(i) && canIssue && i.canRenew !== false && serves('renewInvite')
  return (
    <Card
      title={L('ui.peopleRoles.invites')}
      lead={L('ui.peopleRoles.eachLinkWorksFor7Days')}
      action={canCreate && (
        <button className="btn btn--primary btn--sm" onClick={() => setMaking({ access, many: false, mayScope })}>
          <Icon name="plus" size={14} /> {L('ui.people.invite')}
        </button>
      )}
    >
      <SharedInviteStatus shared={shared} names={new Map(people.map((p) => [p.id, p.name]))} canCreate={canCreate && serves('createSharedInvite')} onAnother={() => { setMaking({ access, many: true, mayScope }) }} />
      <LoadFailed lost={lost} name={L('ui.peopleRoles.invites')} retry={retry} />
      {invites === null && !lost && <p role="status" className="muted small">{L('ui.account.loading')}</p>}
      {invites?.length === 0 && !lost && <p className="muted small">{L('ui.peopleRoles.noPendingInvites')}</p>}
      {invites !== null && invites.length > 0 && (
        <div className="table">
          {invites.map((i) => {
            const by = people.find((p) => p.id === i.createdBy)?.name
            return (
              <div key={i.id} className="table__row people-roles__invite">
                <div className="grow person-row__who">
                  <span>
                    <strong>{i.name?.trim() || (i.role === 'admin' ? L('ui.people.adminInvite') : L('ui.people.memberInvite'))}</strong>
                    {i.about && <span className="muted"> · {i.about}</span>}
                    {i.email !== undefined && <span className="muted"> · {i.email}</span>}
                  </span>
                  <span className="muted small">{[inviteDates(i, now), by ? L('ui.people.byName', { name: by }) : '', inTeams(i.teams), mailLine(i, renews(i))].filter(Boolean).join(' · ')}</span>
                </div>
                <div className="people-roles__actions">
                  {i.expired && <span className="tag tag--warn">{L('ui.peopleRoles.expired')}</span>}
                  <span className="tag">{roleLabel(i.role)}</span>
                  {i.needsAnother && <span className="tag tag--warn">{L('ui.invite.needsAnother')}</span>}
                  {!i.expired && !i.needsAnother && i.mail === 'failed' && <span className="tag tag--warn">{L('ui.invite.mailFailed')}</span>}
                  {mayHandle(i) && <InviteActions invite={i} canRenew={renews(i)} />}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {canCreate && making?.access === access && making.mayScope === mayScope && <InviteDialog admins={abilities(access).inviteAdmins} mayScope={mayScope} shared={shared} starts={making.many} onClose={() => setMaking(null)} />}
    </Card>
  )
}

// The row is keyed by invite id. A successful renewal replaces it, so keep this row disabled
// until the list catches up. Otherwise Cancel can target the old link and leave the new one live.
function InviteActions({ invite, canRenew }: { invite: PendingInvite; canRenew: boolean }): ReactNode {
  const [busy, setBusy] = useState(false)
  const retry = (e: unknown): void => {
    setBusy(false)
    failed(e)
  }
  // One made before a server that sends email asked for the address says it now.
  const [asking, setAsking] = useState(false)
  const shown = (r: { id: string; code: string; mail?: PendingInvite['mail'] }, to = ''): void => {
    openDialog(readyInvite({ link: inviteLink(r.code), invite: { id: r.id }, ...emailed(to, r.mail) }, invite))
  }
  const renew = (): void => {
    if (invite.email === undefined && serves('myEmail')) {
      setAsking(true)
      return
    }
    setBusy(true)
    void call('renewInvite', { id: invite.id }).then((r) => shown(r, invite.email), retry)
  }
  // Whose it is, as its row says it.
  const whose = [invite.name?.trim(), invite.about, invite.email].find(Boolean) ?? (invite.role === 'admin' ? L('ui.people.adminInvite') : L('ui.people.memberInvite'))
  const revoke = (): void => {
    const who = invite.name?.trim() || invite.about.trim()
    void confirmDialog({ title: L('ui.invite.cancelTheInviteFor', { name: who, hasName: !!who }), body: L('ui.invite.theLinkStopsWorking'), confirm: L('ui.invite.cancelInvite'), danger: true }).then((ok) => {
      if (!ok) return
      setBusy(true)
      void call('revokeInvite', { id: invite.id }).catch(retry)
    })
  }
  return (
    <>
      {canRenew && <RowAction icon="retry" label={L('ui.invite.makeAnotherLink')} name={L('ui.invite.makeAnotherLinkFor', { name: whose })} disabled={busy} onClick={renew} />}
      {serves('revokeInvite') && <RowAction danger icon="x" label={L('ui.invite.cancelInvite')} name={L('ui.invite.cancelInviteOf', { name: whose })} disabled={busy} onClick={revoke} />}
      {asking && (
        <InviteEmailDialog
          onClose={() => {
            setAsking(false)
          }}
          renew={async (email) => {
            shown(await call('renewInvite', { id: invite.id, email }), email)
            setBusy(true)
            setAsking(false)
          }}
        />
      )}
    </>
  )
}

// A new invite: whom for, what they do, and their role (an admin's only for the owner). Made, it shows its link
// once, ready to copy or send. A server that sends email asks for the person's address, before anything else.
// Owners and admins may make a link for several people here instead.
function InviteDialog({ admins, mayScope, shared, starts, onClose }: { admins: boolean; mayScope: boolean; shared: SharedLink; starts: boolean; onClose: () => void }): ReactNode {
  const [many, setMany] = useState(starts)
  const team = useStore((s) => s.settings.workspaceLabel?.trim() ?? '')
  const [name, setName] = useState('')
  const [about, setAbout] = useState('')
  const asksEmail = serves('myEmail')
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const scope = useMemberAccess()
  const scoped = mayScope && role === 'member'
  const teams = useInviteTeams()
  const joins = role === 'member' ? teams.picked : []
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const disabled = busy || (scoped && scope.stale)
  // The second of two quick clicks comes before the button is drawn disabled.
  const sent = useRef(false)
  const make = (): void => {
    if (disabled || sent.current) return
    const trouble = asksEmail ? emailTrouble(email) : ''
    setEmailError(trouble)
    setError('')
    if (trouble) {
      return
    }
    sent.current = true
    setBusy(true)
    const grants = scoped ? scope.access : undefined
    const label = grants && (grants.mode === 'picked' ? L('ui.invite.seesWhatYouPicked') : L('ui.peopleRoles.allOpen'))
    void call('invitePerson', { role, ...(grants ? { access: grants } : {}), ...(name.trim() ? { name: name.trim() } : {}), ...(about.trim() ? { about: about.trim() } : {}), ...(email.trim() === '' ? {} : { email: email.trim() }), ...(joins.length > 0 ? { teams: joins.map((t) => t.id) } : {}) }).then(
      (r) => (onClose(), openDialog(readyInvite({ link: inviteLink(r.code), invite: { id: r.id, ...(label ? { scope: label } : {}) }, ...emailed(email.trim(), r.mail) }, { role, name: cleanName(name), about, teams: joins.map((t) => t.name) }))),
      (e: unknown) => ((asksEmail && aboutEmail(e) ? setEmailError : setError)(message(e)), (sent.current = false), setBusy(false))
    )
  }
  const roles = admins ? (['member', 'admin'] as const) : (['member'] as const)
  const offersMany = shared.state?.available === true && serves('createSharedInvite')
  return (
    <Modal title={L('ui.invite.inviteTo', { team, hasTeam: !!team })} onClose={onClose} className="invite-dialog">
      {offersMany && <InviteKind many={many} busy={busy} onPick={setMany} />}
      {many ? <SharedInviteForm mayScope={mayScope} shared={shared} onBusy={setBusy} onClose={onClose} /> : (
        <>
          {asksEmail && <InviteEmailField value={email} error={emailError} onEnter={make} onChange={(typed) => { setEmail(typed); setEmailError('') }} />}
          {!asksEmail && <p className="hint">{L('ui.invite.linkAloneLetsIn')}</p>}
          <div className="grid2">
            <label className="field">
              <span className="field__label">{L('ui.invite.name')}</span>
              <input autoFocus={!asksEmail} value={name} maxLength={60} placeholder={L('ui.invite.eGJulia')} onChange={(e) => (setName(e.target.value), setError(''))} />
              <span className="hint">{L('ui.invite.theyConfirmItWhenTheyJoin')}</span>
            </label>
            <label className="field">
              <span className="field__label">{L('ui.invite.whatTheyDo')}</span>
              <input value={about} maxLength={200} placeholder={L('ui.invite.eGHandlesFinance')} onChange={(e) => setAbout(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && make()} />
            </label>
          </div>
          <div className="field">
            <span className="field__label" id="people-roles-invite-role">
              {L('ui.invite.role')}
            </span>
            <div className={`choices ${roles.length > 1 ? 'invite-roles' : ''}`} role="radiogroup" {...radioKeys('picks')} aria-labelledby="people-roles-invite-role">
              {roles.map((r) => (
                <button key={r} type="button" role="radio" aria-checked={role === r} className={`choice ${role === r ? 'is-on' : ''}`} disabled={busy} onClick={() => setRole(r)}>
                  <b>{roleLabel(r)}</b>
                  <small>{r === 'admin' ? L('ui.peopleRoles.adminManagesMembersAndRoles') : L('ui.peopleRoles.memberDoesWhatTheirRolesAllow')}</small>
                </button>
              ))}
            </div>
          </div>
          {scoped && <MemberAccessFields scope={scope} busy={busy} teamed={joins.some((t) => t.agents.length > 0 || t.channels.length > 0)} />}
          {role === 'member' && <InviteTeamsField teams={teams} busy={busy} seesAll={!scoped || scope.draft.mode === 'all'} />}
          {error && <p className="note note--error">{error}</p>}
          <footer className="modal__foot">
            <span className="grow" />
            <button className="btn btn--ghost btn--sm" onClick={onClose}>
              {L('ui.invite.cancel')}
            </button>
            <button className="btn btn--primary btn--sm" disabled={disabled} onClick={make}>
              {L('ui.invite.createInvite')}
            </button>
          </footer>
        </>
      )}
    </Modal>
  )
}

// ---------- custom roles ----------

function RolesCard({ access, view }: { access: AccessView; view: PeopleAndRoles }): ReactNode {
  const { editRoles, grantable } = abilities(access)
  const [editing, setEditing] = useState<RoleView | 'new' | null>(null)
  // A role that gives what this reader may not give is the owner's to change.
  const mine = (r: RoleView): boolean => editRoles && r.permissions.every((p) => grantable.includes(p))
  const remove = (r: RoleView): void =>
    void confirmDialog({ title: L('ui.peopleRoles.deleteTheRole', { name: r.name }), body: L('ui.peopleRoles.peopleLoseWhatItGave', { n: r.holders.length }), confirm: L('ui.peopleRoles.delete'), danger: true }).then((ok) => {
      if (ok) void call('deleteRole', { id: r.id }).catch(failed)
    })
  return (
    <Card
      title={L('ui.peopleRoles.customRoles')}
      lead={L('ui.peopleRoles.eachRoleAddsPermissions')}
      action={
        editRoles ? (
          <button className="btn btn--primary btn--sm" onClick={() => setEditing('new')}>
            <Icon name="plus" size={14} /> {L('ui.peopleRoles.newRole')}
          </button>
        ) : undefined
      }
    >
      {view.roles.length === 0 ? (
        <p className="muted small">{L('ui.peopleRoles.noRolesYet')}</p>
      ) : (
        <div className="table">
          {view.roles.map((r) => (
            <div key={r.id} className="table__row people-roles__role-row" data-role={r.name}>
              <div className="grow person-row__who">
                <strong>{r.name}</strong>
                <span className="muted small">{r.permissions.length ? r.permissions.map(permissionLabel).join(' · ') : L('ui.peopleRoles.noPermissions')}</span>
              </div>
              <div className="people-roles__actions">
                {oversees(access) && <span className="muted small">{L('ui.peopleRoles.holders', { n: r.holders.length })}</span>}
                {mine(r) && (
                  <>
                    <RowAction icon="edit" label={L('ui.peopleRoles.edit')} name={L('ui.peopleRoles.editTheRole', { name: r.name })} onClick={() => setEditing(r)} />
                    <RowAction danger icon="trash" label={L('ui.peopleRoles.delete')} name={L('ui.peopleRoles.deleteName', { name: r.name })} onClick={() => remove(r)} />
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {editing && <RoleDialog key={editing === 'new' ? 'new' : editing.id} role={editing === 'new' ? undefined : editing} grantable={grantable} onClose={() => setEditing(null)} />}
    </Card>
  )
}

function RoleDialog({ role, grantable, onClose }: { role?: RoleView; grantable: Permission[]; onClose: () => void }): ReactNode {
  const [name, setName] = useState(role?.name ?? '')
  const [picked, setPicked] = useState<Permission[]>(role?.permissions ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = (): void => {
    if (!name.trim() || busy) return
    setBusy(true)
    setError('')
    // A change names the role as this dialog read it: if it changed since, the server refuses and says so.
    const seen = role ? { id: role.id, wasName: role.name, wasPermissions: role.permissions } : {}
    void call('saveRole', { ...seen, name: name.trim(), permissions: PERMISSIONS.filter((p) => picked.includes(p)) }).then(onClose, (e: unknown) => (setError(message(e)), setBusy(false)))
  }
  return (
    <Modal title={role ? L('ui.peopleRoles.editTheRole', { name: role.name }) : L('ui.peopleRoles.newRole')} onClose={onClose}>
      <label className="field">
        <span className="field__label">{L('ui.peopleRoles.roleName')}</span>
        <input autoFocus value={name} maxLength={MAX_ROLE_NAME} placeholder={L('ui.peopleRoles.eGRecruiting')} onChange={(e) => (setName(e.target.value), setError(''))} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && save()} />
      </label>
      <div className="field" role="group" aria-label={L('ui.peopleRoles.permissions')}>
        <span className="field__label">{L('ui.peopleRoles.permissions')}</span>
        <div className="people-roles__picks">
          {PERMISSIONS.map((p) => (
            <label key={p} className={`check ${grantable.includes(p) ? '' : 'is-disabled'}`}>
              <input type="checkbox" checked={picked.includes(p)} disabled={!grantable.includes(p)} onChange={(e) => setPicked((now) => (e.target.checked ? [...now, p] : now.filter((x) => x !== p)))} />
              <span>{permissionLabel(p)}</span>
            </label>
          ))}
        </div>
        {SENSITIVE.some((p) => !grantable.includes(p)) && <span className="hint">{L('ui.peopleRoles.onlyTheOwnerGivesManaging')}</span>}
      </div>
      {error && <p className="note note--error">{error}</p>}
      <footer className="modal__foot">
        <span className="grow" />
        <button className="btn btn--ghost btn--sm" onClick={onClose}>
          {L('ui.invite.cancel')}
        </button>
        <button className="btn btn--primary btn--sm" disabled={busy || !name.trim()} onClick={save}>
          {L('ui.people.save')}
        </button>
      </footer>
    </Modal>
  )
}

// ---------- what every member holds ----------

// A click on a box. `at`: the last list asked for by the time the server answered it, so only a later one has it for sure.
interface DefaultsClick { permission: Permission; on: boolean; at?: number }

// `ask`: which list `members` came in, of the `asks` made so far.
function DefaultsCard({ access, members, ask, asks, askAgain }: { access: AccessView; members: Permission[]; ask: number; asks: { readonly current: number }; askAgain: () => void }): ReactNode {
  const owner = abilities(access).editDefaults
  // Shown at once. A list asked for before a click may come after it, and even after its answer: the box stays as its last
  // click left it until a list that has that click comes, and the others go by each list. Refused, the click goes.
  // Each click sends only the permission it turns on or off, so one changed elsewhere meanwhile stays.
  const [clicks, setClicks] = useState<DefaultsClick[]>([])
  const isOn = (p: Permission): boolean => {
    const last = clicks.findLast((c) => c.permission === p)
    return last && (last.at === undefined || ask <= last.at) ? last.on : members.includes(p)
  }
  const toggle = async (permission: Permission, on: boolean): Promise<void> => {
    const click: DefaultsClick = { permission, on }
    setClicks((all) => [...all, click])
    let refused = false
    try {
      await call('setMemberPermissions', on ? { add: [permission], remove: [] } : { add: [], remove: [permission] })
    } catch (e) {
      // A lost answer or an internal error can follow a change: the box waits for the list.
      refused = e instanceof RpcRejection && !(e instanceof FailedError)
      toast(e instanceof FailedError ? L('ui.rpc.changeNotConfirmed') : message(e))
    }
    const at = asks.current
    setClicks((all) => (refused ? all.filter((c) => c !== click) : all.map((c) => (c === click ? { ...click, at } : c))))
    // Its news may never come, or have come before this answer: what the server has now is asked for here too.
    askAgain()
  }
  return (
    <Card title={L('ui.peopleRoles.memberDefaults')} lead={owner ? L('ui.peopleRoles.whatEveryMemberCanDo') : L('ui.peopleRoles.whatEveryMemberCanDoOwnerChanges')}>
      <div className="people-roles__picks" role="group" aria-label={L('ui.peopleRoles.memberDefaults')}>
        {PERMISSIONS.filter((p) => !SENSITIVE.includes(p)).map((p) => (
          <label key={p} className={`check ${owner ? '' : 'is-disabled'}`}>
            <input type="checkbox" checked={isOn(p)} disabled={!owner} onChange={(e) => { void toggle(p, e.target.checked) }} />
            <span>{permissionLabel(p)}</span>
          </label>
        ))}
      </div>
    </Card>
  )
}
