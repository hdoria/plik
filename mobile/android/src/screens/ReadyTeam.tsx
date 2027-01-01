import { useEffect, useRef, useState } from 'react'
import { BackHandler, Text, View } from 'react-native'
import { type Store, useStore } from '../app/Store'
import { useTab } from '../app/Tab'
import type { Imported } from '../core/AgentTransfer'
import { ReadyTeamDesk } from '../core/ReadyTeam'
import { BigButton, Headline, QuietButton, SoftButton, card } from '../ui/Design'
import { t, tp } from '../ui/L10n'
import { useSettled } from '../ui/Over'
import { Confirm, WholeTitle } from '../ui/Scaffolds'
import { body, useTheme } from '../ui/Theme'
import { Coming, Wrong, openFirst, useLeaving, words } from './AgentTransfer'
import { cameIn } from './AgentTransferTeam'
import { OnboardingBar } from './StartPieces'
import { FormColumn, FormSheet, rememberHaptics } from './TeamKit'

// The team of agents that came with the installation, as the page shows it to its owner
// (src/renderer/src/components/ReadyTeam.tsx): a step of the first minutes, and over Hoje for who already has an agent
// or left it for later. Only the button under all of it brings it in. The rules are in core/ReadyTeam.ts. (ReadyTeam.swift)

interface Said {
  readonly text: string
  /** It is about another team than the one now on the screen, which has to be read first. */
  readonly moved: boolean
}

/** `then`: once nothing waits and the app knows what there is now, with the first agent this phone brought. */
function useReadyTeam(store: Store, then: (first: Imported | null) => void) {
  const haptics = rememberHaptics()
  const [, redraw] = useState(0)
  const [desk] = useState(() => new ReadyTeamDesk(store, () => redraw((n) => n + 1)))
  const [error, setError] = useState<Said | null>(null)
  const [asking, setAsking] = useState<string | null>(null) // which team to leave out
  const { over, team } = desk
  const settled = useSettled(team?.id ?? '')
  const goes = useRef(then)
  goes.current = then
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const run = (work: Promise<void>) => {
    const before = desk.team?.id
    setError(null)
    work.catch((e: unknown) => setError({ text: words(e), moved: before !== undefined && before !== desk.team?.id }))
  }
  const read = () => run(desk.read())
  // As it opens, and when it is chosen on another device meanwhile. The news of a choice made here changes nothing: its answer does.
  const waits = store.readyTeam
  useEffect(() => read(), [waits]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (over === null) return
    const { brought } = over
    if (brought !== null) {
      haptics.success()
      store.notice = cameIn(brought.agents.length, { channels: brought.channels, routines: brought.routines })
    }
    const first = brought?.agents[0] ?? null
    store.launch(async () => {
      await store.readyTeamChosen(first?.id ?? null)
      // No longer theirs to choose, the screen went by itself.
      if (live.current && store.choosesReadyTeam) goes.current(first)
    })
  }, [over]) // eslint-disable-line react-hooks/exhaustive-deps

  return {
    desk,
    error,
    asking,
    /** Whether what there is to do waits for an answer. */
    busy: desk.choosing !== null || over !== null,
    read,
    // A tap meant for the team that was here brings in none that nobody read.
    bring: () => {
      if (team === null) return
      if (settled()) run(desk.bring(team.id))
      else setError({ text: t('Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.'), moved: false })
    },
    ask: () => setAsking(team?.id ?? null),
    stay: () => setAsking(null),
    refuse: () => {
      if (asking !== null) run(desk.refuse(asking))
    },
  }
}

/** The team, or why it can't come in, and under all of it what to do. */
function Waiting({ desk, error, asking, busy, read, bring, ask, stay, refuse }: ReturnType<typeof useReadyTeam>) {
  const T = useTheme()
  const { team, unsure } = desk
  if (team === null) {
    if (error === null) return <Text accessibilityLiveRegion="polite" style={[body(15), { color: T.text2, paddingHorizontal: 20 }]}>{t('Abrindo o time…')}</Text>
    return (
      <>
        <Wrong text={error.text} />
        <View style={{ paddingHorizontal: 16 }}><SoftButton title={t('Tentar de novo')} enabled={!desk.reading} onClick={read} /></View>
      </>
    )
  }
  const { preview } = team
  return (
    <>
      {error?.moved ? <Wrong text={error.text} /> : null}
      {preview === null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <View style={card(T)}><Text style={[body(15), { color: T.text }]}>{team.refused}</Text></View>
        </View>
      ) : (
        <>
          <Text style={[body(14), { color: T.text2, paddingHorizontal: 20 }]}>
            {t('Os agentes entram em teste e sem nenhum acesso. Até você liberar, só quem gerencia agentes os vê, e eles não leem as pastas e skills abertas a todos os agentes.')}
          </Text>
          <Coming preview={preview} />
        </>
      )}
      {unsure !== null ? (
        <View style={{ paddingHorizontal: 16 }}>
          <View accessibilityLiveRegion="polite" style={[card(T), { gap: 10 }]}>
            <Text style={[body(15, 'semibold'), { color: T.text }]}>
              {unsure === 'bring' ? t('Não deu para confirmar a importação, e os agentes podem ter entrado.') : t('Não deu para confirmar se o time ficou de fora.')}
            </Text>
            {error !== null && !error.moved ? <Text style={[body(13), { color: T.danger }]}>{error.text}</Text> : null}
            <SoftButton title={t('Conferir de novo')} enabled={!desk.reading} onClick={read} />
          </View>
        </View>
      ) : (
        <>
          {error !== null && !error.moved ? <Wrong text={error.text} /> : null}
          <View style={{ paddingHorizontal: 16, gap: 4 }}>
            {preview === null ? (
              <BigButton title={t('Seguir sem este time')} enabled={!busy && !desk.reading} busy={busy} onClick={ask} />
            ) : (
              <>
                <BigButton title={desk.choosing === 'bring' ? t('Importando…') : tp('Importar %lld agentes', preview.agents.length)} enabled={!busy && !desk.reading} busy={busy} onClick={bring} />
                <QuietButton title={t('Não quero este time')} enabled={!busy && !desk.reading} onClick={ask} />
              </>
            )}
          </View>
        </>
      )}
      <Confirm
        visible={asking === team.id && !busy && unsure === null}
        title={t('Deixar este time de fora?')}
        message={t('O arquivo dele sai desta instalação e nenhum agente entra. Para usar depois, importe o arquivo.')}
        action={t('Deixar de fora')}
        destructive
        onDismiss={stay}
        onConfirm={refuse}
      />
    </>
  )
}

const cant = () => t('O time que veio com esta instalação não pode entrar agora.')

/** In place of the jobs, while a team waits. `later`: it stays waiting. `gone`: it is no longer this person's to choose. */
export function ReadyTeamStep({ step, of, back, done, later, gone }: { step: number; of: number; back: () => void; done: () => void; later: () => void; gone: () => void }) {
  const store = useStore()
  const waiting = useReadyTeam(store, done)
  const { busy, desk } = waiting
  // The choice goes on by itself to the next step: until it ends, Android's back stays here.
  const holding = useRef(false)
  holding.current = busy
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => holding.current)
    return () => sub.remove()
  }, [])
  const unless = (does: () => void) => () => {
    if (desk.choosing === null && desk.over === null) does()
  }
  if (useLeaving(store.choosesReadyTeam, desk, gone)) return null
  const first = store.me?.firstName ?? ''
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: 24, paddingTop: 8 }}><OnboardingBar back={unless(back)} step={step} of={of} skip={unless(later)} /></View>
      {/* Another file is another team: from its start. */}
      <FormColumn key={desk.team?.id ?? ''}>
        <Headline
          title={first.length === 0 ? t('Um time de agentes veio com esta instalação.') : t('Oi, %@. Um time de agentes veio com esta instalação.', first)}
          subtitle={desk.team !== null && desk.team.preview === null ? cant() : t('Quem fez a instalação deixou o time para você. Veja o que cada agente faz e escolha se eles entram.')}
          size={28}
          style={{ paddingHorizontal: 20, paddingTop: 8 }}
        />
        <Waiting {...waiting} />
      </FormColumn>
    </View>
  )
}

function ReadyTeamSheet({ onDismiss }: { onDismiss: () => void }) {
  const store = useStore()
  const tab = useTab()
  const waiting = useReadyTeam(store, (first) => {
    onDismiss()
    void openFirst(store, first?.id, tab)
  })
  const { busy, desk } = waiting
  const T = useTheme()
  if (useLeaving(store.choosesReadyTeam, desk, onDismiss)) return null
  return (
    <FormSheet onDismiss={onDismiss} title={t('O time que veio com esta instalação')} titleScrolls dirty={false} busy={busy}>
      <FormColumn key={desk.team?.id ?? ''}>
        <WholeTitle />
        {desk.team !== null && desk.team.preview === null ? <Text style={[body(15), { color: T.text, paddingHorizontal: 20 }]}>{cant()}</Text> : null}
        <Waiting {...waiting} />
      </FormColumn>
    </FormSheet>
  )
}

/** Over Hoje, while a team waits for its owner: for who already has an agent, or left it for later. */
export function ReadyTeamNotice() {
  const store = useStore()
  const T = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <>
      {store.readyTeam && store.phase === 'live' ? (
        <View style={[card(T), { gap: 12 }]}>
          <Text style={[body(15, 'semibold'), { color: T.text }]}>{t('Um time de agentes veio com esta instalação.')}</Text>
          <SoftButton title={t('Ver o time')} onClick={() => setOpen(true)} />
        </View>
      ) : null}
      {open ? <ReadyTeamSheet onDismiss={() => setOpen(false)} /> : null}
    </>
  )
}
