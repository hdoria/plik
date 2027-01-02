import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native'
import { Route, useNav } from '../app/Nav'
import { type Store, useStore } from '../app/Store'
import type { DayCard, DayGroup, DayPart, DayRequest, DayState, DayWork } from '../core/DayWork'
import { AgentFace } from '../ui/Components'
import { Icon, IconTile, Icons } from '../ui/Design'
import { t } from '../ui/L10n'
import { Sheet } from '../ui/Scaffolds'
import { body, display, useTheme } from '../ui/Theme'
import { When } from '../ui/When'
import { ActivityFeed, NextRoutine, SummaryStrip, WorkSummary } from './ActivityFeed'
import { SmallButton } from './TeamKit'

// How this person's day is going, as the page's "For you" says it (DayWork.tsx): on a server that tells it, in place of
// what this phone can work out by itself from the messages it has. (TodayDay.swift)

/** How many lines of a group the first screen shows. The rest is a touch away. */
const FIRST = 3

const stateWord = (state: DayState): string =>
  ({ done: t('terminou'), failed: t('não terminou'), queued: t('na fila'), stopped: t('parou'), working: t('trabalhando') })[state]
const missingWord = (part: DayPart): string =>
  ({
    asked: t('Não consegui carregar tudo o que está em andamento.'),
    cards: t('Não consegui carregar os cartões dos quadros das suas equipes.'),
    ended: t('Não consegui carregar o que terminou.'),
  })[part]

/** In a conversation this phone still has, by an agent it still has. What was taken away goes at once, before the next read. */
const here = (store: Store, group: DayGroup<DayRequest>): DayRequest[] =>
  group.items.filter((w) => store.conversation(w.conversationId)?.archived === false && w.agents.some((id) => store.agent(id) !== null))

interface Lines {
  readonly underway: readonly DayRequest[]
  readonly cards: readonly DayCard[]
  readonly today: readonly DayRequest[]
  readonly earlier: readonly DayRequest[]
}
const linesOf = (store: Store, day: DayWork): Lines => ({
  underway: here(store, day.underway),
  cards: day.cards.items,
  today: here(store, day.today),
  earlier: here(store, day.earlier),
})

function useDay(): DayWork | null {
  const { day } = useStore()
  useSyncExternalStore(day.subscribe, day.getVersion)
  return day.day
}

/** "30+" when the server has others. Nothing here to count of them, not known yet, being read again after a change of
 * access, or not read and with nothing from before: "…", and never 0. */
const counted = (count: number, more: boolean, known: boolean): string => (count === 0 && (more || !known) ? '…' : `${count}${more ? '+' : ''}`)

export function TodaySummary() {
  const store = useStore()
  return store.servesDay ? <DaySummary /> : <WorkSummary />
}

function DaySummary() {
  const store = useStore()
  const T = useTheme()
  const day = useDay()
  const [showing, setShowing] = useState(false)
  const lines = day === null ? null : linesOf(store, day)
  const doing = (lines?.underway.length ?? 0) + (lines?.cards.length ?? 0)
  const known = day !== null && !store.day.unsure
  const open = () => setShowing(true)
  return (
    <>
      <SummaryStrip
        metrics={[
          { label: t('Pendências'), value: store.waitingCount, icon: Icons.Inbox, color: T.actionText, open: () => store.go(Route.Inbox) },
          {
            label: t('Em andamento'),
            value: counted(doing, day !== null && (day.underway.more || day.cards.more), known && !day.missing.has('asked') && !day.missing.has('cards')),
            icon: Icons.Schedule,
            color: T.text,
            open,
          },
          {
            label: t('Terminou hoje'),
            value: counted(lines?.today.length ?? 0, day?.today.more === true, known && !day.missing.has('ended')),
            icon: Icons.CheckCircle,
            color: T.good,
            open,
          },
        ]}
      />
      {showing ? <DaySheet close={() => setShowing(false)} /> : null}
    </>
  )
}

export function TodayFeed() {
  const store = useStore()
  return store.servesDay ? <DayFeed /> : <ActivityFeed />
}

/** What waits on a decision of theirs, by what it is of: once it no longer does, it is work of the day again. */
const waitingOn = (store: Store): string =>
  [...store.asked.map((q) => q.id), ...store.proposals().map((r) => r.id)].join(' ')

function DayFeed() {
  const store = useStore()
  const nav = useNav()
  const T = useTheme()
  const day = useDay()
  const [showing, setShowing] = useState(false)
  // Every tab stays alive under the one on screen.
  const seen = nav.tab === 0 && nav.stacks[0].length === 0
  useEffect(() => (seen ? store.day.shown() : undefined), [store, seen])
  const waiting = waitingOn(store)
  useEffect(() => store.day.waits(waiting), [store, waiting])
  const lines = day === null ? null : linesOf(store, day)
  const any = day !== null && lines !== null && lines.underway.length + lines.cards.length + lines.today.length + lines.earlier.length > 0
  return (
    <View style={{ marginHorizontal: 20, gap: 12 }}>
      {any || store.day.lost > 0 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text accessibilityRole="header" style={[display(22, 'black'), { color: T.text }]}>{t('O seu dia')}</Text>
          {any ? (
            <Pressable accessibilityRole="button" hitSlop={12} onPress={() => setShowing(true)}>
              <Text style={[body(14, 'semibold'), { color: T.actionText }]}>{t('Ver tudo')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <DayFailure />
      {day !== null && lines !== null && any ? <DayGroups lines={lines} day={day} first={FIRST} /> : null}
      <NextRoutine />
      {showing ? <DaySheet close={() => setShowing(false)} /> : null}
    </View>
  )
}

/** What couldn't be read, by name, and never as if there were nothing. */
function DayFailure() {
  const store = useStore()
  const T = useTheme()
  const day = useDay()
  if (store.day.lost === 0) return null
  const missing = day === null ? [] : [...day.missing].map(missingWord)
  const whole = day === null ? t('Não consegui carregar o seu dia.') : t('Não consegui atualizar o seu dia. Isto é o que já estava carregado.')
  return (
    <View style={{ alignItems: 'flex-start', gap: 8 }}>
      <Text accessibilityLiveRegion="polite" style={[body(14), { color: T.danger }]}>{missing.length > 0 ? missing.join(' ') : whole}</Text>
      <SmallButton title={t('Tentar de novo')} onClick={() => store.day.retry()} />
    </View>
  )
}

function DaySheet({ close }: { close: () => void }) {
  const store = useStore()
  const T = useTheme()
  const day = useDay()
  return (
    <Sheet title={t('O seu dia')} onDismiss={close}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 18 }}>
        <DayFailure />
        {store.day.unsure || (day === null && store.day.lost === 0) ? <Text style={[body(15), { color: T.text2 }]}>{t('Carregando…')}</Text> : null}
        {day !== null ? <DayGroups lines={linesOf(store, day)} day={day} close={close} /> : null}
      </ScrollView>
    </Sheet>
  )
}

/** `first`: only so many lines of each, without the days before. */
function DayGroups({ lines, day, first, close }: { lines: Lines; day: DayWork; first?: number; close?: () => void }) {
  const { unsure } = useStore().day
  const doing = lines.underway.length + lines.cards.length
  const upTo = first ?? Infinity
  const requests = (works: readonly DayRequest[]) => works.slice(0, upTo).map((w) => <WorkRow key={w.id} work={w} close={close} />)
  const others = day.underway.more || day.cards.more
  const unknown = day.missing.has('asked') || day.missing.has('cards')
  return (
    <>
      <Group title={t('Em andamento · %@', counted(doing, others, true))} count={doing} more={others} none={first !== undefined || unsure || unknown ? null : t('Nada em andamento agora.')}>
        {requests(lines.underway)}
        {lines.cards.slice(0, Math.max(0, upTo - lines.underway.length)).map((c) => <CardRow key={c.id} card={c} close={close} />)}
      </Group>
      <Group title={t('Terminou hoje · %@', counted(lines.today.length, day.today.more, true))} count={lines.today.length} more={day.today.more} none={first !== undefined || unsure || day.missing.has('ended') ? null : t('Nada terminou hoje ainda.')}>
        {requests(lines.today)}
      </Group>
      {first === undefined ? (
        <Group title={t('Últimos 7 dias · %@', counted(lines.earlier.length, day.earlier.more, true))} count={lines.earlier.length} more={day.earlier.more} none={null}>
          {requests(lines.earlier)}
        </Group>
      ) : null}
    </>
  )
}

/** `more`: others that this phone can't show, which is never nothing. */
function Group({ title, count, more, none, children }: { title: string; count: number; more: boolean; none: string | null; children: ReactNode }) {
  const T = useTheme()
  if (count === 0 && !more && none === null) return null
  return (
    <View style={{ gap: 6 }}>
      <Text accessibilityRole="header" style={[body(14, 'bold'), { color: T.text2 }]}>{title}</Text>
      {count === 0 ? (more ? null : <Text style={[body(14), { color: T.text2 }]}>{none}</Text>) : (
        <View style={{ backgroundColor: T.panel, borderRadius: 22, paddingHorizontal: 15 }}>{children}</View>
      )}
    </View>
  )
}

/** Who and where, by the names this phone has now. */
function whereOf(store: Store, work: DayRequest): string {
  const names = work.agents.flatMap((id) => store.agent(id)?.name ?? []).join(', ')
  const at = store.conversation(work.conversationId)
  return at === null || !at.isChannel ? names : `${names} · ${store.title(at)}`
}

function WorkRow({ work, close }: { work: DayRequest; close?: (() => void) | undefined }) {
  const store = useStore()
  const T = useTheme()
  const color = { done: T.good, failed: T.danger, queued: T.accent, stopped: T.text3, working: T.accent }[work.state]
  const first = work.agents.map((id) => store.agent(id)).find((a) => a !== null) ?? null
  return (
    <Line
      face={<AgentFace agent={first} size={36} working={work.state === 'working'} />}
      about={[...(work.routine ? [t('Rotina')] : []), whereOf(store, work)].join(' · ')}
      state={{ word: stateWord(work.state), color }}
      when={When.ago(work.at)}
      title={work.title || t('Só arquivos, sem texto.')}
      onPress={() => {
        close?.()
        void store.openHit(work.conversationId, work.messageId)
      }}
    />
  )
}

/** The boards are on the page, which the app opens on the server's own screen. */
function CardRow({ card, close }: { card: DayCard; close?: (() => void) | undefined }) {
  const store = useStore()
  return (
    <Line
      face={<IconTile icon={Icons.TableChart} size={36} />}
      about={t('No quadro da equipe %@', card.teamName)}
      title={card.title}
      onPress={() => {
        close?.()
        store.openBoard(card.teamId, card.id)
      }}
    />
  )
}

function Line({ face, about, state, when, title, onPress }: {
  face: ReactNode
  about: string
  state?: { readonly word: string; readonly color: string }
  when?: string
  title: string
  onPress: () => void
}) {
  const T = useTheme()
  // Larger letters need the whole line for how it goes and who does it: the time goes under them.
  const larger = useWindowDimensions().fontScale > 1
  const time = when ? <Text style={[body(11), { color: T.text3 }]}>{when}</Text> : null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, about, ...(state ? [state.word] : []), ...(when ? [when] : [])].join('. ')}
      onPress={onPress}
      style={{ minHeight: 48, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 11 }}
    >
      {face}
      <View style={{ flex: 1, gap: 4 }}>
        <Text numberOfLines={larger ? 4 : 2} style={[body(14, 'semibold'), { color: T.text }]}>{title}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          {state && !larger ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: state.color }} /> : null}
          <Text numberOfLines={larger ? 4 : 1} style={[body(12, 'medium'), { color: T.text2, flex: 1 }]}>{[...(state ? [state.word] : []), about].join(' · ')}</Text>
          {larger ? null : time}
        </View>
        {larger ? time : null}
      </View>
      <Icon name={Icons.ChevronRight} size={16} color={T.text3} />
    </Pressable>
  )
}
