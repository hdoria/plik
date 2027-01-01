import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { Route, useNav } from '../app/Nav'
import { Refusal, useStore } from '../app/Store'
import { type LimitWhose, type MonthlyLimit, limitWritten } from '../core/AiLimits'
import type { Agent, NearLimit, Person } from '../core/Models'
import { Field, GroupLabel, Icon, Icons, IconTile, PillButton, SoftButton, card } from '../ui/Design'
import { t } from '../ui/L10n'
import { Sheet } from '../ui/Scaffolds'
import { useStanding } from '../ui/Standing'
import { body, display, useTheme } from '../ui/Theme'
import { usageTokens } from '../ui/Tokens'
import { LoadFailed } from './Invites'
import { YouLoading } from './YouForms'

// The month's limit on AI use, as the page has it (AiLimitOf.tsx, AiLimit.tsx, LimitsNear.tsx): an agent's on its page and a
// person's over the people, for who runs the installation; each person's own, to read; and the ones that are near.
// (AiLimits.swift)

/** How much of it is gone, and how much is left. */
function LimitUse({ month, reached }: { month: MonthlyLimit; reached: string }) {
  const T = useTheme()
  const { full, held, left, limit, percent, used } = month
  return (
    <View style={{ gap: 8 }}>
      {/* Said again when a change takes: nothing else on the screen says that it did. */}
      <View accessible accessibilityLiveRegion="polite" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 }}>
        <Text style={[display(26, 'black'), { color: T.text }]}>{usageTokens(used)}</Text>
        <Text style={[body(13), { color: T.text2, flexShrink: 1 }]}>
          {limit === null ? t('tokens neste mês, sem limite') : t('de %@ tokens neste mês', usageTokens(limit))}
        </Text>
      </View>
      {percent !== null ? (
        // What it draws is written under it.
        <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ alignSelf: 'stretch', height: 6, backgroundColor: T.sunk, borderRadius: 999, overflow: 'hidden' }}>
          <View style={{ height: '100%', width: `${percent}%`, borderRadius: 999, backgroundColor: full ? T.danger : T.accent }} />
        </View>
      ) : null}
      {percent !== null && left !== null ? (
        <Text style={[body(13, full ? 'semibold' : 'normal'), { color: full ? T.danger : T.text2 }]}>
          {full ? reached : t('%lld%% usado, faltam %@. Cada chamada precisa de espaço para tudo o que pode gastar, então elas podem parar um pouco antes do limite.', percent, usageTokens(left))}
        </Text>
      ) : null}
      {held > 0 ? (
        <Text style={[body(13), { color: T.text3 }]}>
          {t('Desse total, %@ estão reservados para chamadas em andamento ou que terminaram sem a contagem final, como as que alguém interrompeu. O serviço de IA pode ter cobrado por elas.', usageTokens(held))}
        </Text>
      ) : null}
    </View>
  )
}

/** The field that sets it or takes it away. While it is saved nothing in it moves, and what was written stays when it didn't go through. */
function LimitForm({ whose, limit }: { whose: LimitWhose; limit: number | null }) {
  const store = useStore()
  const T = useTheme()
  const { aiLimits } = store
  // null: nothing written here yet, and it shows the one the server has, also when it changes.
  const [written, setWritten] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  const busy = aiLimits.holds(whose)
  const text = written ?? (limit === null ? '' : String(limit))
  const next = limitWritten(text)
  const label = t('Tokens por mês')

  const save = (tokens: number | null) => {
    if (aiLimits.holds(whose)) return
    setProblem(null)
    store.launch(async () => {
      const why = await store.setAiLimit(whose, tokens)
      if (why === null) setWritten(null)
      else if (here.current) setProblem(why)
      else store.problem = why // the screen it was asked on is gone
    })
  }

  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 6 }}>
        <Text importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[body(13, 'semibold'), { color: T.text2 }]}>{label}</Text>
        <View style={{ alignSelf: 'stretch', backgroundColor: T.sunk, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 }}>
          <Field
            value={text}
            onValueChange={(v) => { if (!aiLimits.holds(whose)) setWritten(v) }}
            accessibilityLabel={label}
            placeholder={t('sem limite')}
            keyboardType="number-pad"
            textStyle={[body(17, 'semibold'), { color: busy ? T.text3 : T.text }]}
            singleLine
            editable={!busy}
            style={{ alignSelf: 'stretch' }}
          />
        </View>
        <Text style={[body(13), { color: T.text3 }]}>
          {next === null ? t('Um número inteiro. Zero interrompe todas as chamadas.') : t('%@ tokens. Zero interrompe todas as chamadas.', usageTokens(next))}
        </Text>
      </View>
      {problem !== null ? <Text accessibilityLiveRegion="polite" style={[body(13), { color: T.danger }]}>{problem}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <SoftButton title={t('Salvar limite')} style={{ flexGrow: 1 }} color={T.accentSoft} text={T.actionText} enabled={!busy && next !== null && next !== limit} onClick={() => save(next)} />
        {limit !== null ? <SoftButton title={t('Tirar limite')} style={{ flexGrow: 1 }} enabled={!busy} onClick={() => save(null)} /> : null}
      </View>
    </View>
  )
}

/** One limit, from when it is on the screen. `edits`: with the field, for who may change it. */
function LimitOfOne({ whose: { of, id }, reached, edits = false }: { whose: LimitWhose; reached: string; edits?: boolean }) {
  const { aiLimits } = useStore()
  const whose: LimitWhose = { of, id }
  useEffect(() => aiLimits.show({ of, id }), [aiLimits, of, id])
  const month = aiLimits.view(whose)
  return (
    <View style={{ gap: 16 }}>
      {aiLimits.lost(whose) ? <LoadFailed retry={() => void aiLimits.read(whose)} /> : month === null ? <YouLoading style={{ position: 'relative', minHeight: 44 }} /> : null}
      {month !== null ? <LimitUse month={month} reached={reached} /> : null}
      {month !== null && edits && aiLimits.changes ? <LimitForm whose={whose} limit={month.limit} /> : null}
    </View>
  )
}

/** Said once no other call fits, by whose limit it is. */
const reached = {
  agent: () => t('Não cabe mais nenhuma chamada: este agente para de responder até o mês virar ou o limite subir.'),
  person: () => t('Não cabe mais nenhuma chamada: a IA para de responder a esta pessoa, e às rotinas dela, até o mês virar ou o limite subir.'),
}

/** Where a limit is changed, over the screen it is on. The one who opened it is an administrator while it is open. */
export function AiLimitSheet({ of, id, name, onDismiss }: LimitWhose & { name: string; onDismiss: () => void }) {
  const { changes } = useStore().aiLimits
  const T = useTheme()
  useEffect(() => {
    if (!changes) onDismiss()
  }, [changes]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!changes) return null
  return (
    <Sheet title={t('Limite de IA')} cancel={t('Fechar')} onDismiss={onDismiss}>
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={[body(20, 'bold'), { color: T.text }]}>{name}</Text>
        <Text style={[body(13), { color: T.text2 }]}>
          {of === 'agent'
            ? t('Conta o que este agente usa por mês, seja quem for que peça: respostas, rotinas, chamadas e os resumos das conversas com ele. O limite da instalação inteira, em Uso, continua valendo.')
            : t('Conta o que é pedido à IA para esta pessoa por mês: respostas, chamadas, rotinas, resumos, wiki, documentos, rascunhos de agentes e a escolha de quem responde num canal. O limite da instalação inteira, em Uso, continua valendo.')}
        </Text>
        <LimitOfOne whose={{ of, id }} edits reached={reached[of]()} />
      </ScrollView>
    </Sheet>
  )
}

/** The sheet of a person's, from any screen. It goes with whoever left, and doesn't come back by itself when they do. */
export function PersonLimitSheet({ id, onDismiss }: { id: string; onDismiss: () => void }) {
  const person = useStore().people.find((p) => p.id === id)
  const gone = person === undefined
  useEffect(() => {
    if (gone) onDismiss()
  }, [gone]) // eslint-disable-line react-hooks/exhaustive-deps
  return person === undefined ? null : <AiLimitSheet of="person" id={id} name={person.name} onDismiss={onDismiss} />
}

/** How much of it is gone, on a card of its own, with the way to change it for who may. */
function LimitCard({ whose, title, name, reached }: { whose: LimitWhose; title?: string; name: string; reached: string }) {
  const { changes } = useStore().aiLimits
  const T = useTheme()
  const [changing, setChanging] = useState(false)
  return (
    <>
      <View style={[card(T), { gap: 12 }]}>
        {title !== undefined ? <Text accessibilityRole="header" style={[body(15, 'bold'), { color: T.text }]}>{title}</Text> : null}
        <LimitOfOne whose={whose} reached={reached} />
        {changes ? <PillButton title={t('Mudar limite')} icon={null} fill={T.accentSoft} text={T.actionText} style={{ alignSelf: 'flex-start', minHeight: 44 }} onClick={() => setChanging(true)} /> : null}
      </View>
      {changing ? <AiLimitSheet {...whose} name={name} onDismiss={() => setChanging(false)} /> : null}
    </>
  )
}

/** On an agent's page, for the owner and administrators. An archived one answers nobody. */
export function AgentAiLimit({ agent }: { agent: Agent }) {
  const store = useStore()
  if (!store.aiLimits.changes || agent.archived) return null
  return (
    <View style={{ gap: 10 }}>
      <GroupLabel text={t('Limite de IA')} />
      <LimitCard whose={{ of: 'agent', id: agent.id }} name={agent.name} reached={reached.agent()} />
    </View>
  )
}

/** What this person used and their limit. Only an administrator changes it, their own as anyone's. */
export function MyAiUse({ me }: { me: Person }) {
  const store = useStore()
  const whose: LimitWhose = { of: 'person', id: me.id }
  if (!store.aiLimits.reads(whose)) return null
  return (
    <LimitCard
      whose={whose}
      title={t('O seu uso de IA no mês')}
      name={me.name}
      reached={t('Não cabe mais nenhuma chamada: a IA para de responder a você, e às suas rotinas, até o mês virar ou um administrador subir o limite.')}
    />
  )
}

function whatIsNear({ of, name, short, percent }: NearLimit): string {
  if (of === 'installation') {
    return short ? t('Uma chamada não coube no limite de IA da instalação neste mês.') : t('%lld%% do limite de IA da instalação neste mês já foi usado.', percent)
  }
  return short ? t('Uma chamada não coube no limite de IA de %@ neste mês.', name) : t('%lld%% do limite de IA de %@ neste mês já foi usado.', percent, name)
}

function whereItIs({ of, id }: NearLimit): Route {
  if (of === 'agent') return Route.Agent(id)
  return of === 'person' ? Route.People : Route.Usage
}

/** Takes something that is near out of what waits, for this person alone. `among`: of `useStanding`. */
export function useDismissal(among: string): { busy: boolean; dismiss: (how: () => Promise<unknown>) => void } {
  const store = useStore()
  const [busy, setBusy] = useState(false)
  // Two taps may come before the card is drawn again.
  const going = useRef(false)
  const takes = useStanding(among)
  const dismiss = (how: () => Promise<unknown>) => {
    if (going.current || !takes()) return
    going.current = true
    setBusy(true)
    store.launch(async () => {
      try {
        await how()
      } catch (e) {
        if (!(e instanceof Refusal)) throw e
        store.problem = t('Não consegui dispensar. Tente de novo.')
      } finally {
        going.current = false
        setBusy(false)
      }
    })
  }
  return { busy, dismiss }
}

/** One thing that is near: what, and how much of it. It opens what it is about, or is dismissed. */
export function NearRow({ what, amount, busy, onOpen, onDismiss }: { what: string; amount: string; busy: boolean; onOpen: () => void; onDismiss: () => void }) {
  const T = useTheme()
  return (
    <View style={{ paddingVertical: 8, gap: 4 }}>
      <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${what} ${amount}`} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[body(15, 'semibold'), { color: T.text }]}>{what}</Text>
          <Text style={[body(13), { color: T.text2 }]}>{amount}</Text>
        </View>
        <Icon name={Icons.ChevronRight} size={18} color={T.text3} />
      </Pressable>
      <PillButton title={t('Dispensar')} label={t('Dispensar: %@', what)} icon={null} fill={T.chip} text={T.text} style={{ alignSelf: 'flex-start', minHeight: 44 }} enabled={!busy} onClick={onDismiss} />
    </View>
  )
}

/**
 * The limits that are near, for who runs the installation: each opens what it is about, or is dismissed by this person alone.
 * `among`: what is over the card in its list, so a tap meant for what was there dismisses nothing.
 * `openPerson`: the screen shows the PersonLimitSheet, which stays when the limit is raised there and the card goes.
 */
export function LimitsNearCard({ limits, among, openPerson }: { limits: readonly NearLimit[]; among: string; openPerson: (id: string) => void }) {
  const store = useStore()
  const nav = useNav()
  const T = useTheme()
  const { busy, dismiss } = useDismissal([among, ...limits.map((l) => l.key)].join())
  const open = (near: NearLimit) => {
    if (near.of === 'person' && store.aiLimits.changes && store.people.some((p) => p.id === near.id)) openPerson(near.id)
    else nav.open(whereItIs(near))
  }
  return (
    <View style={{ alignSelf: 'stretch' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 6 }}>
        <IconTile icon={Icons.BarChart} size={34} />
        <Text style={[body(15, 'bold'), { color: T.text, flex: 1 }]}>{t('Limites de IA · %lld', limits.length)}</Text>
      </View>
      {limits.map((near) => (
        <NearRow
          key={near.key}
          what={whatIsNear(near)}
          amount={t('%@ de %@ tokens. Sem espaço, a IA para até o mês virar ou o limite subir.', usageTokens(near.used), usageTokens(near.limit))}
          busy={busy}
          onOpen={() => open(near)}
          onDismiss={() => dismiss(() => store.dismissLimit(near))}
        />
      ))}
    </View>
  )
}
