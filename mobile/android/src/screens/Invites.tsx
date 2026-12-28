import { useEffect, useState, type ReactElement } from 'react'
import { Pressable, ScrollView, Share, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import QRCodeSvg from 'react-native-qrcode-svg'
import { brand } from '../app/Brand'
import { copyInviteLink } from '../app/CopiedLinks'
import { Refusal, type Store, useStore } from '../app/Store'
import { InviteAccess } from '../core/InviteAccess'
import { aboutEmail, InviteDesk, MadeInvite } from '../core/InviteDesk'
import { INVITE_LIMITS, InviteDraft, InviteRights, type InviteMark, type InviteNote, type InviteRole, type InviteSummary, InviteTeam, type OpenInvite, pickable } from '../core/Invites'
import { SharedInviteDesk } from '../core/SharedInviteDesk'
import { SHARED_INVITE_MOST, type SharedInvite, type SharedInviteStop } from '../core/SharedInvites'
import { BigButton, Flow, GroupLabel, Icon, Icons, Pill, QuietButton, SoftButton, card } from '../ui/Design'
import { L10n, t } from '../ui/L10n'
import { Confirm, Sheet } from '../ui/Scaffolds'
import { alpha, body, display, useTheme } from '../ui/Theme'
import { FormColumn, FormError, FormField, FormSection, FormSheet, FormToggle, rememberHaptics } from './TeamKit'

// Inviting someone, and the invites no one used yet, as the page does it
// (src/renderer/src/components/PeopleRoles.tsx). The rules are in core/Invites.ts. (Invites.swift)

/** Whether someone may start an invite, before the server says their rights: a known administrator, never a guess. */
export function startsInvites(store: Store): boolean {
  return store.me?.isAdmin === true && store.serves('invitePerson')
}

/** What this person may do about invites, asked again at each news of the people or the invites. */
export function useInviteAccess(): InviteAccess {
  const store = useStore()
  const { people, invitesRevision } = store
  const [, redraw] = useState(0)
  const [access] = useState(() => new InviteAccess(() => redraw((n) => n + 1)))
  useEffect(() => {
    void access.read(store)
  }, [store, access, people, invitesRevision])
  useClosedOut(() => access.close())
  return access
}

/** The desk where this screen's invites are made and handled, by these rights, drawing it again when it changes. */
function useInviteDesk(rights: InviteRights | null): InviteDesk {
  const store = useStore()
  const [, redraw] = useState(0)
  const [desk] = useState(() => new InviteDesk(store, store.server.origin, () => redraw((n) => n + 1)))
  useEffect(() => desk.follow(rights), [desk, rights])
  useClosedOut(() => desk.close())
  return desk
}

/** The desk of the link for several people, read again at each news of the people or the invites. A server without it is asked nothing. */
function useSharedInviteDesk(rights: InviteRights | null): SharedInviteDesk {
  const store = useStore()
  const { people, invitesRevision } = store
  const [, redraw] = useState(0)
  const [desk] = useState(() => new SharedInviteDesk(store, store.server.origin, () => redraw((n) => n + 1)))
  const reads = rights?.shares === true && store.serves('sharedInvite')
  useEffect(() => desk.follow(rights), [desk, rights])
  useEffect(() => {
    if (reads) void desk.read()
  }, [desk, reads, people, invitesRevision])
  useClosedOut(() => desk.close())
  return desk
}

/** Signed out, nothing of the invites stays on screen. */
function useClosedOut(close: () => void): void {
  const { phase } = useStore()
  useEffect(() => {
    if (phase === 'signedOut') close()
  }, [phase]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** The server's no in its words; anything else, an answer that can't be read. */
const words = (e: unknown, unread = t('O servidor não devolveu o convite.')): string => (e instanceof Refusal ? e.why : unread)

/** Cancelled or turned off, with no way to know if it went. */
const doubt = (): string => t('Não deu para saber se deu certo. Confira a lista antes de tentar de novo.')

const roleName = (r: InviteRole): string => (r === 'admin' ? t('Admin') : t('Membro'))

const said = ({ role, about, sees, teams }: InviteSummary): string =>
  [
    roleName(role),
    about,
    sees === null ? null : sees === 'all' ? t('Todos os agentes e canais abertos') : t('vê só o que você escolheu'),
    teams.length > 0 ? t('Equipes: %@', teams.join(', ')) : null,
  ].filter(Boolean).join(' · ')

/**
 * Whom an invite is for, what they do and see; made, its link to send. The form waits for a live
 * snapshot and for the rights the server says: on a guess, an administrator's invite would go
 * without what the person sees, and open everything. (InviteMaker)
 */
export function InviteMaker({ several = false, onDismiss }: { several?: boolean; onDismiss: () => void }) {
  const store = useStore()
  const T = useTheme()
  const access = useInviteAccess()
  const [opened, setOpened] = useState<InviteRights | null>(null)
  const form = access.form(store.me, store.loaded)
  useEffect(() => {
    if (opened === null && form instanceof InviteRights) setOpened(form)
  }, [opened, form])
  useClosedOut(onDismiss)

  if (opened !== null) return <InviteForm several={several} opened={opened} now={access.rights(store.me)} onDismiss={onDismiss} />
  return (
    <Sheet onDismiss={onDismiss} title={t('Convidar alguém')}>
      <View style={{ padding: 24 }}>
        {form === 'refused' ? (
          <Text style={[body(15), { color: T.text2, textAlign: 'center' }]}>{t('Você não pode convidar pessoas agora.')}</Text>
        ) : form === 'lost' ? (
          <LoadFailed retry={() => void access.read(store)} />
        ) : (
          <Text style={[body(15), { color: T.text3, textAlign: 'center' }]}>{t('Carregando…')}</Text>
        )}
      </View>
    </Sheet>
  )
}

/** `opened`: the rights it opened with, which say what it asks; `now`: as they are, for nothing to go on others. `several`: it opens on the link for several people. */
function InviteForm({ several, opened, now, onDismiss }: { several: boolean; opened: InviteRights; now: InviteRights | null; onDismiss: () => void }) {
  const store = useStore()
  const haptics = rememberHaptics()
  const T = useTheme()
  const desk = useInviteDesk(now)
  const shared = useSharedInviteDesk(now)
  const [many, setMany] = useState(several)
  const [draft, setDraft] = useState(() => new InviteDraft())
  const [teams, setTeams] = useState<readonly InviteTeam[]>([])
  const [teamsLost, setTeamsLost] = useState(false)
  // The server's no about the address.
  const [emailError, setEmailError] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const givesTeams = store.serves('teams')
  const edit = (p: Parameters<InviteDraft['copy']>[0]) => setDraft((d) => d.copy(p))

  useEffect(() => {
    if (!givesTeams) return
    let active = true
    setTeamsLost(false)
    void store.request('teams', {}, InviteTeam.list).then(
      (list) => {
        if (active) setTeams(InviteTeam.offered(list))
      },
      () => {
        if (active) setTeamsLost(true)
      },
    )
    return () => {
      active = false
    }
  }, [store, givesTeams, tries])

  const { face } = many ? shared : desk
  if (face instanceof MadeInvite) return <InviteReady ready={face} several={many} onDismiss={onDismiss} />
  if (face !== 'form') {
    return (
      <Sheet onDismiss={onDismiss} title={t('Convidar alguém')} cancel={t('Fechar')}>
        <View style={{ padding: 24 }}>
          <Text accessibilityLiveRegion="polite" style={[body(15), { color: face === 'taken' ? T.danger : T.text3, textAlign: 'center' }]}>
            {face === 'taken' ? t('O que você pode fazer aqui mudou. Feche e abra o formulário de novo.') : t('Carregando…')}
          </Text>
        </View>
      </Sheet>
    )
  }

  const offersMany = shared.state?.available === true && store.serves('createSharedInvite')
  const link = shared.state?.link ?? null
  const member = many || draft.role === 'member'
  const scoped = (many ? draft.forSeveral : draft).asksAccess(opened)
  const asksEmail = store.serves('myEmail')
  const here = pickable(store.agents, store.conversations, teams, asksEmail)
  const blocked = many ? shared.blocked(draft, opened, now, here) : desk.blocked(draft, opened, now, here)
  const busy = desk.sending || shared.sending
  const teamGives = teams.some((x) => x.gives && draft.teams.includes(x.id))
  const nothing = !draft.seesAll && draft.agents.length + draft.channels.length === 0 && !teamGives

  const make = () => {
    setEmailError(null)
    void (many ? shared.make(draft, opened, now, here, link) : desk.make(draft, opened, now, here)).then(
      (made) => {
        if (made !== null) haptics.success()
      },
      (e) => {
        if (aboutEmail(e)) setEmailError(words(e))
        else store.problem = words(e)
      },
    )
  }

  return (
    <FormSheet onDismiss={onDismiss} title={t('Convidar alguém')} dirty={draft.dirty} busy={busy} confirm={many ? t('Criar link') : t('Criar')} confirmEnabled={blocked === null && (many || !desk.unsure)} onConfirm={make}>
      <FormColumn>
        {offersMany || many ? (
          <View accessibilityRole="radiogroup" style={{ paddingHorizontal: 16, gap: 8 }}>
            <GroupLabel text={t('Quem você quer chamar')} style={{ paddingLeft: 4 }} />
            {[
              { picks: false, title: t('Uma pessoa'), detail: t('Serve para uma pessoa só. Quem tiver o link pode usar.') },
              { picks: true, title: t('Link para várias pessoas'), detail: t('Cada pessoa confirma o próprio e-mail e entra como membro.') },
            ].map(({ picks, title, detail }) => (
              <RoleCard
                key={title}
                title={title}
                detail={detail}
                on={many === picks}
                pick={() => {
                  if (busy) return
                  haptics.selection()
                  setMany(picks)
                }}
              />
            ))}
          </View>
        ) : null}
        {many ? <SeveralNotes desk={shared} link={link} blocked={blocked} /> : null}
        {desk.unsure && !many ? (
          <View style={{ paddingHorizontal: 16 }}>
            <View accessibilityLiveRegion="polite" style={[card(T), { gap: 10 }]}>
              <Text style={[body(15, 'semibold'), { color: T.text }]}>{t('A resposta não chegou, e o convite pode ter sido criado.')}</Text>
              <Text style={[body(13), { color: T.text2 }]}>{t('Confira os convites abertos. Se ele já estiver aqui, feche e gere outro link em Pessoas.')}</Text>
              {desk.list?.slice(0, 5).map((i) => (
                <Text key={i.id} style={[body(14), { color: T.text }]}>{[title(i), i.about.trim(), t('criado em %@', moment(i.createdAt))].filter(Boolean).join(' · ')}</Text>
              ))}
              {desk.list?.length === 0 ? <Text style={[body(14), { color: T.text3 }]}>{t('Nenhum convite pendente.')}</Text> : null}
              {desk.lost ? <LoadFailed retry={() => void desk.read()} /> : <SoftButton title={t('Não está aqui, tentar de novo')} onClick={() => desk.checked()} />}
            </View>
          </View>
        ) : null}
        {blocked === 'rights' ? <FormError text={t('O que você pode fazer aqui mudou. Feche e abra o formulário de novo.')} /> : null}
        {asksEmail && !many ? (
          <>
            <FormSection footer={t('Com ele, a pessoa também pode entrar com um código enviado a esse e-mail.')}>
              <FormField
                value={draft.email}
                onValueChange={(v) => {
                  setEmailError(null)
                  edit({ email: v.slice(0, INVITE_LIMITS.email) })
                }}
                placeholder={t('E-mail')}
                capitalization="none"
                autoCorrect={false}
                keyboardType="email"
                enabled={!busy}
              />
            </FormSection>
            {emailError !== null ? <FormError text={emailError} /> : null}
          </>
        ) : null}
        {many ? null : (
          <>
            <View style={{ paddingHorizontal: 16, gap: 8 }}>
              <GroupLabel text={t('Entra como')} style={{ paddingLeft: 4 }} />
              {opened.roles.map((r) => (
                <RoleCard
                  key={r}
                  title={roleName(r)}
                  detail={r === 'admin' ? t('Gerencia membros e papéis. Só o dono pode convidar administradores.') : t('Conversa e pede')}
                  on={draft.role === r}
                  pick={() => {
                    haptics.selection()
                    edit({ role: r })
                  }}
                />
              ))}
            </View>
            <FormSection footer={t('A pessoa confirma o nome ao entrar.')}>
              <FormField value={draft.name} onValueChange={(v) => edit({ name: v.slice(0, INVITE_LIMITS.name) })} placeholder={t('Nome')} capitalization="words" enabled={!busy} />
              <FormField value={draft.about} onValueChange={(v) => edit({ about: v.slice(0, INVITE_LIMITS.about) })} placeholder={t('O que a pessoa faz')} enabled={!busy} />
            </FormSection>
          </>
        )}
        {scoped ? (
          <>
            <FormSection
              header={t('O que a pessoa vê')}
              footer={[t('Os canais fechados continuam restritos aos participantes.'), nothing ? t('Sem seleção, o membro fica sem acesso a agentes e canais abertos.') : null].filter(Boolean).join(' ')}
            >
              <FormToggle title={t('Todos os agentes e canais abertos')} checked={draft.seesAll} onChange={(on) => edit({ seesAll: on })} enabled={!busy} />
            </FormSection>
            {blocked === 'choices' ? <FormError text={t('A lista de agentes ou canais mudou. Abra o formulário de novo para revisar o acesso.')} /> : null}
            {!draft.seesAll && here.channels.length > 0 ? (
              <FormSection header={t('Canais')}>
                {here.channels.map((c) => (
                  <FormToggle key={c.id} title={`#${c.name}`} checked={draft.channels.includes(c.id)} onChange={() => setDraft((d) => d.flip('channels', c.id))} enabled={!busy} />
                ))}
              </FormSection>
            ) : null}
            {!draft.seesAll && here.agents.length > 0 ? (
              <FormSection header={t('Agentes')}>
                {here.agents.map((a) => (
                  <FormToggle key={a.id} title={a.name} checked={draft.agents.includes(a.id)} onChange={() => setDraft((d) => d.flip('agents', a.id))} enabled={!busy} />
                ))}
              </FormSection>
            ) : null}
          </>
        ) : null}
        {member && !scoped ? <Text style={[body(13), { color: T.text2, paddingHorizontal: 20 }]}>{t('A pessoa vai ver todos os agentes e canais abertos.')}</Text> : null}
        {member && teams.length > 0 ? (
          <FormSection
            header={t('Equipes')}
            footer={!scoped || draft.seesAll ? t('A pessoa já entra nessas equipes. Como vai ver tudo, elas não mudam o que ela vê.') : t('A pessoa já entra nessas equipes e vê também o que elas dão.')}
          >
            {teams.map((x) => (
              <FormToggle key={x.id} title={x.name} checked={draft.teams.includes(x.id)} onChange={() => setDraft((d) => d.flip('teams', x.id))} enabled={!busy} />
            ))}
          </FormSection>
        ) : null}
        {member && teamsLost ? <LoadFailed retry={() => setTries((n) => n + 1)} /> : null}
      </FormColumn>
    </FormSheet>
  )
}

/** What a link for several people does, before it is made: whom it lets in, and the one it takes the place of. */
function SeveralNotes({ desk, link, blocked }: { desk: SharedInviteDesk; link: SharedInvite | null; blocked: string | null }) {
  const store = useStore()
  const T = useTheme()
  return (
    <View style={{ paddingHorizontal: 20, gap: 10 }}>
      <Text style={[body(14), { color: T.text }]}>{t('Quem tiver este link entra no servidor. Mande só para quem deve estar aqui.')}</Text>
      {desk.unsure ? (
        <Text accessibilityLiveRegion="assertive" style={[body(14), { color: T.danger }]}>
          {t('A resposta não chegou, e o link pode ter sido criado. Ele não aparece de novo: crie outro para substituir.')}
        </Text>
      ) : null}
      {link !== null ? (
        <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
          <Text style={[body(14), { color: T.text2 }]}>{t('O link que está valendo para de funcionar assim que você criar este. Quem já entrou continua.')}</Text>
          <Text style={[body(13), { color: T.text3 }]}>{sharedLine(store, link)}</Text>
        </View>
      ) : null}
      {blocked === 'mail' ? <FormError text={needsMail()} /> : null}
      {desk.lost ? <LoadFailed retry={() => void desk.read()} /> : blocked === 'unread' ? <Text style={[body(14), { color: T.text3 }]}>{t('Carregando…')}</Text> : null}
    </View>
  )
}

const needsMail = (): string => t('Para criar um link para várias pessoas, este servidor precisa enviar e-mail: é assim que cada uma confirma quem é.')

const dayOf = (ms: number): string => new Date(ms).toLocaleDateString(L10n.locale, { day: 'numeric', month: 'short' })

/** Who made it, until when, how many came in, and what they get: as the server kept it. */
function sharedLine(store: Store, link: SharedInvite): string {
  const by = store.people.find((p) => p.id === link.createdBy)?.name
  return [
    by !== undefined ? t('por %@', by) : null,
    link.status === 'expired' ? t('venceu em %@', dayOf(link.expiresAt)) : t('vale até %@', dayOf(link.expiresAt)),
    t('%@ de %@ entraram', String(link.joined), String(SHARED_INVITE_MOST)),
    link.picked ? t('vê só o que você escolheu') : null,
    link.teams.length > 0 ? t('Equipes: %@', link.teams.join(', ')) : null,
  ].filter(Boolean).join(' · ')
}

export function LoadFailed({ retry }: { retry: () => void }) {
  const T = useTheme()
  return (
    <View style={{ paddingHorizontal: 4, gap: 2 }}>
      <Text style={[body(13), { color: T.danger, textAlign: 'center' }]}>{t('Não deu pra carregar agora.')}</Text>
      <QuietButton title={t('Tentar de novo')} color={T.actionText} onClick={retry} />
    </View>
  )
}

function RoleCard({ title, detail, on, pick }: { title: string; detail: string; on: boolean; pick: () => void }) {
  const T = useTheme()
  return (
    <Pressable
      onPress={() => {
        if (!on) pick()
      }}
      accessible
      accessibilityRole="radio"
      accessibilityState={{ selected: on, checked: on }}
      style={{ minHeight: 56, borderRadius: 20, overflow: 'hidden', backgroundColor: on ? T.ink : T.sunk, paddingHorizontal: 14, paddingVertical: 12, gap: 2 }}
    >
      <Text style={[body(15, 'bold'), { color: on ? T.onInk : T.text }]}>{title}</Text>
      <Text style={[body(12), { color: on ? alpha(T.onInk, 0.75) : T.text2 }]}>{detail}</Text>
    </Pressable>
  )
}

/** An invite ready to send: its link, good for a week, once or for `several`, or a QR code for someone right there. (InviteReady) */
function InviteReady({ ready, several = false, onDismiss }: { ready: MadeInvite; several?: boolean; onDismiss: () => void }) {
  const T = useTheme()
  const insets = useSafeAreaInsets()
  const haptics = rememberHaptics()
  const [copied, setCopied] = useState(false)
  // Copied at least once, and it won't stay there: it says so until the sheet closes.
  const [leaves, setLeaves] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Sheet onDismiss={onDismiss} cancel={null} confirm={t('Fechar')} onConfirm={onDismiss}>
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 4, paddingBottom: 16 }}>
        <Text style={[display(30, 'black'), { color: T.text }]}>{several ? t('Link pronto') : ready.name.length > 0 ? t('Convite pra %@ pronto', ready.name) : t('Convite pronto')}</Text>
        <Text style={[body(15), { color: T.text2, paddingTop: 6 }]}>{said(ready.summary)}</Text>
        {ready.mail !== null ? (
          <Text accessibilityLiveRegion="polite" style={[body(15), { color: ready.mail === 'failed' ? T.danger : T.text2, paddingTop: 8 }]}>
            {ready.mail === 'failed'
              ? t('Foram muitos convites por e-mail em pouco tempo, e este não foi enviado para %@. Mande você o link.', ready.email)
              : t('O convite também vai por e-mail para %@. Se não der para confirmar o envio, a lista de convites avisa.', ready.email)}
          </Text>
        ) : null}
        <View style={[card(T), { marginTop: 18, flexDirection: 'row', alignItems: 'center', gap: 16 }]}>
          <View accessible accessibilityRole="image" accessibilityLabel={t('QR code do convite')} style={{ width: 112, height: 112, borderRadius: 12, overflow: 'hidden' }}>
            {QRCode.image(ready.link)}
          </View>
          <Text style={[body(14), { color: T.text2, flex: 1 }]}>{t('Do lado? Peça pra pessoa apontar a câmera do celular aqui.')}</Text>
        </View>
        <Text style={[body(13), { color: T.text3, paddingTop: 12 }]}>{several ? t('Vale 7 dias, para até %@ pessoas. Copie agora: ele não aparece de novo.', String(SHARED_INVITE_MOST)) : t('O link só aparece agora. Se perder, gere outro em Pessoas.')}</Text>
      </ScrollView>
      <View style={{ alignSelf: 'stretch', backgroundColor: T.bg, paddingHorizontal: 22, paddingTop: 8, paddingBottom: 6 + insets.bottom, alignItems: 'center', gap: 4 }}>
        <BigButton
          title={t('Mandar o convite')}
          icon={Icons.IosShare}
          onClick={() => void Share.share({ message: (several ? t('Entre no nosso time em %@ por este link (vale por 7 dias)', brand.name) : t('Entre no nosso time em %@ por este link (vale uma vez, por 7 dias)', brand.name)) + '\n' + ready.link }).catch(() => {})}
        />
        <QuietButton
          title={copied ? t('Link copiado') : t('Copiar o link')}
          color={T.text}
          onClick={() => {
            setLeaves(copyInviteLink(ready.link))
            haptics.success()
            setCopied(true)
          }}
        />
        {leaves ? (
          <Text accessibilityLiveRegion="polite" style={[body(13), { color: T.text2, textAlign: 'center' }]}>
            {t('Depois de %@ minutos, o app tira o link copiado da área de transferência. Se o app estiver fechado, isso acontece quando você voltar a ele.', String(INVITE_LIMITS.copiedMinutes))}
          </Text>
        ) : null}
        <Text style={[body(13), { color: T.text3, textAlign: 'center' }]}>{several ? t('Quem tiver este link entra no servidor. Mande só para quem deve estar aqui.') : t('Vale por 7 dias, pra uma pessoa.')}</Text>
      </View>
    </Sheet>
  )
}

const STOPPED: Record<SharedInviteStop, () => string> = {
  maker: () => t('O link para várias pessoas foi desligado porque quem o criou não pode mais convidar.'),
  'person-gone': () => t('O link para várias pessoas foi desligado porque alguém saiu, foi suspenso ou foi removido, e podia ter o link.'),
  restored: () => t('O link para várias pessoas foi desligado porque o servidor voltou de uma cópia.'),
}

/** The link that lets several people in: who made it, until when, how many came in, and turning it off. Never its code. (SharedInviteCard) */
export function SharedInviteCard({ rights }: { rights: InviteRights }) {
  const store = useStore()
  const T = useTheme()
  const desk = useSharedInviteDesk(rights)
  const { state, lost, closing } = desk
  const [making, setMaking] = useState(false)
  const [turningOff, setTurningOff] = useState<SharedInvite | null>(null)
  useClosedOut(() => {
    setMaking(false)
    setTurningOff(null)
  })
  const link = state?.link ?? null
  // Another by now: the question was about the one that was there.
  const asking = turningOff !== null && turningOff.id === link?.id ? turningOff : null
  const status = { open: t('Valendo'), full: t('Completo'), expired: t('Vencido'), stale: t('Parado') }
  const stopped = state?.ended ?? null
  const turnOff = (l: SharedInvite) =>
    void desk.turnOff(l).then(
      (end) => {
        if (end === 'unsure') store.problem = doubt()
      },
      (e) => {
        store.problem = words(e, t('Não deu pra carregar agora.'))
      },
    )

  if (!rights.shares || (state === null ? !lost : state.available && link === null && stopped === null && !lost)) return null
  return (
    <>
      <GroupLabel text={t('Link para várias pessoas')} style={{ paddingTop: 14 }} />
      <View style={[card(T), { gap: 10 }]}>
        {state?.available === false ? <Text style={[body(14), { color: T.text2 }]}>{needsMail()}</Text> : null}
        {link !== null ? (
          <>
            <View style={{ alignSelf: 'flex-start' }}>
              <Pill text={status[link.status]} color={link.status === 'open' ? T.text2 : T.warn} />
            </View>
            <Text style={[body(13), { color: T.text3 }]}>{sharedLine(store, link)}</Text>
            {link.status === 'stale' ? <Text style={[body(13), { color: T.text2 }]}>{t('Algo que este link liberava não existe mais, então ninguém entra por ele. Gere outro.')}</Text> : null}
            {rights.issues && state?.available === true && store.serves('createSharedInvite') ? <SoftButton title={t('Gerar outro link')} label={`${t('Gerar outro link')}: ${t('Link para várias pessoas')}`} enabled={!closing} onClick={() => setMaking(true)} /> : null}
            {store.serves('closeSharedInvite') ? <SoftButton title={t('Desligar link')} text={T.danger} enabled={!closing} onClick={() => setTurningOff(link)} /> : null}
          </>
        ) : null}
        {stopped !== null ? <Text accessibilityLiveRegion="polite" style={[body(14), { color: T.text2 }]}>{STOPPED[stopped]()}</Text> : null}
        {lost ? <LoadFailed retry={() => void desk.read()} /> : null}
      </View>
      {asking !== null ? (
        <Confirm
          title={t('Desligar o link para várias pessoas?')}
          message={t('Ele para de funcionar na hora, até para quem já abriu a página e ainda não confirmou. Quem já entrou continua.')}
          action={t('Desligar link')}
          cancel={t('Voltar')}
          destructive
          onDismiss={() => setTurningOff(null)}
          onConfirm={() => turnOff(asking)}
        />
      ) : null}
      {making ? <InviteMaker several onDismiss={() => setMaking(false)} /> : null}
    </>
  )
}

const MARKS: Record<InviteMark, () => string> = {
  expired: () => t('Vencido'),
  'needs-another': () => t('Precisa de outro link'),
  'mail-failed': () => t('Envio não confirmado'),
}

const NOTES: Record<InviteNote, () => string> = {
  'make-another': () => t('Este link pede um código por e-mail, e este servidor não está enviando e-mail. Gere outro link'),
  'needs-another': () => t('Este link pede um código por e-mail, e este servidor não está enviando e-mail'),
  failed: () => t('Não conseguimos confirmar o envio do e-mail'),
  sent: () => t('E-mail enviado'),
  waiting: () => t('Enviando o e-mail'),
}

/** The invites no one used yet: another link for one, or taking it back. Never their codes. (InvitesCard) */
export function InvitesCard({ rights }: { rights: InviteRights }) {
  const store = useStore()
  const T = useTheme()
  const { invitesRevision } = store
  const desk = useInviteDesk(rights)
  const { list, lost, link } = desk
  const [canceling, setCanceling] = useState<OpenInvite | null>(null)

  useEffect(() => {
    void desk.read()
  }, [desk, invitesRevision])
  useClosedOut(() => setCanceling(null))

  const renews = (i: OpenInvite) => rights.renews(i) && store.serves('renewInvite')
  const renew = (i: OpenInvite) =>
    void desk.renew(i).catch((e) => {
      store.problem = words(e)
    })
  const cancel = (i: OpenInvite) =>
    void desk.revoke(i).then(
      (end) => {
        if (end === 'gone') store.problem = t('Nada foi cancelado: este convite já não está aberto. Se alguém gerou outro link pra ele, cancele o novo na lista.')
        if (end === 'closed') store.problem = t('Este convite já não está aberto. Se alguém gerou outro link pra ele, o novo está na lista.')
        if (end === 'unsure') store.problem = doubt()
        if (end !== null && typeof end === 'object') store.problem = t('Este convite já não está aberto. Quem entrou depois que você pediu para cancelar: %@.', end.joined.join(', '))
      },
      (e) => {
        store.problem = words(e, t('Não deu pra carregar agora.'))
      },
    )
  const day = (ms: number) => new Date(ms).toLocaleDateString(L10n.locale, { day: 'numeric', month: 'short' })
  const line = (i: OpenInvite): string => {
    const by = store.people.find((p) => p.id === i.createdBy)?.name
    const note = i.note(renews(i))
    return [
      roleName(i.role),
      i.email,
      t('criado em %@', day(i.createdAt)),
      i.expired ? null : t('vale até %@', day(i.expiresAt)),
      by !== undefined ? t('por %@', by) : null,
      i.teams.length > 0 ? t('Equipes: %@', i.teams.join(', ')) : null,
      note !== null ? NOTES[note]() : null,
    ].filter(Boolean).join(' · ')
  }

  return (
    <>
      <GroupLabel text={t('Convites')} style={{ paddingTop: 14 }} />
      <View style={[card(T), { gap: 14 }]}>
        {list === null && !lost ? <Text style={[body(15), { color: T.text3 }]}>{t('Carregando…')}</Text> : null}
        {list?.length === 0 ? <Text style={[body(15), { color: T.text3 }]}>{t('Nenhum convite pendente.')}</Text> : null}
        {list?.map((i) => (
          <View key={i.id} style={{ gap: 8 }}>
            {/* The marks go together below a title that leaves no room for them. */}
            <Flow style={{ alignItems: 'center' }}>
              <Text style={[body(15, 'semibold'), { color: T.text, flexGrow: 1 }]}>{[title(i), i.about.trim()].filter(Boolean).join(' · ')}</Text>
              {i.marks.length > 0 ? (
                <Flow>
                  {i.marks.map((mark) => (
                    <Pill key={mark} text={MARKS[mark]()} color={T.warn} />
                  ))}
                </Flow>
              ) : null}
            </Flow>
            <Text style={[body(13), { color: T.text3 }]}>{line(i)}</Text>
            {rights.handles(i) ? (
              <View style={{ gap: 8 }}>
                {renews(i) ? (
                  <SoftButton
                    title={t('Gerar outro link')}
                    label={spoken(t('Gerar outro link'), i)}
                    enabled={!desk.holds(i.id)}
                    onClick={() => renew(i)}
                  />
                ) : null}
                {store.serves('revokeInvite') ? <SoftButton title={t('Cancelar convite')} label={spoken(t('Cancelar convite'), i)} text={T.danger} enabled={!desk.holds(i.id)} onClick={() => setCanceling(i)} /> : null}
              </View>
            ) : null}
          </View>
        ))}
        {lost ? <LoadFailed retry={() => void desk.read()} /> : null}
      </View>
      {canceling !== null ? (
        <Confirm
          title={canceling.whom !== null ? t('Cancelar o convite pra %@?', canceling.whom) : t('Cancelar este convite?')}
          message={t('O link para de funcionar. Dá pra convidar de novo quando quiser.')}
          action={t('Cancelar convite')}
          cancel={t('Voltar')}
          destructive
          onDismiss={() => setCanceling(null)}
          onConfirm={() => cancel(canceling)}
        />
      ) : null}
      {link !== null ? <InviteReady key={link.id} ready={link} onDismiss={() => desk.sent(link.id)} /> : null}
    </>
  )
}

const moment = (ms: number) => new Date(ms).toLocaleString(L10n.locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const title = (i: OpenInvite): string => i.name?.trim() || (i.role === 'admin' ? t('Convite de admin') : t('Convite de membro'))

/** A button of a row, for a screen reader: every row has the same ones. */
const spoken = (action: string, i: OpenInvite): string => `${action}: ${i.whom ?? `${title(i)}, ${t('criado em %@', moment(i.createdAt))}`}`

/** A QR code, drawn sharp: ink modules on the paper, so a camera reads it in dark mode too. (QRCode) */
const QRCode = {
  INK: '#1d1a16',
  PAPER: '#fffdf9',

  /** The code of this text, `size` across (one module of margin), or null when it can't be made. */
  image(text: string, size = 112): ReactElement | null {
    if (text.length === 0) return null
    return <QRCodeSvg value={text} size={size} color={QRCode.INK} backgroundColor={QRCode.PAPER} ecl="M" quietZone={Math.max(1, Math.round(size / 35))} />
  },
}
