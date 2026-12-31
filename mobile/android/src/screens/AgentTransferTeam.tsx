import { useMemo } from 'react'
import { Text, View } from 'react-native'
import type { Along, ExportDesk, FileChannel, FileRoutine, FileStays, FileTeam } from '../core/AgentTransfer'
import { oneLine } from '../core/AgentTransfer'
import { useStore } from '../app/Store'
import { GroupLabel, card } from '../ui/Design'
import { t, tp } from '../ui/L10n'
import { body, useTheme } from '../ui/Theme'
import { Label, Quoted, Said } from './AgentTransfer'
import { timesWords } from './Proposals'
import { FormSection, FormToggle } from './TeamKit'

// The routines and the channels of the agents in a file, as the page has them
// (src/renderer/src/components/AgentTransferTeam.tsx): whether they go, and all of each one before it goes or
// comes in. A routine's request is what an agent will be told to do, so it always opens whole. (AgentTransferTeam.swift)

type Way = 'in' | 'out'

export function TakeAlong({ desk }: { desk: ExportDesk }) {
  const box = (what: Along, title: string) => <FormToggle title={title} checked={desk.takes(what)} onChange={() => desk.take(what)} />
  return (
    <FormSection header={t('Levar também')} footer={t('Só os que você vê aqui. As pessoas deles, quem criou e o que foi dito ali nunca vão.')}>
      {box('routines', t('As rotinas deles, com os canais em que elas respondem'))}
      {box('channels', t('Os canais em que eles estão'))}
    </FormSection>
  )
}

/** "2 canais" and "nenhuma rotina", to say what a file has or what came in. */
const channelCount = (n: number) => (n === 0 ? t('nenhum canal') : tp('%lld canais', n))

/** What the file took of them, for who asked: also when it is none, or when the server is from before them. */
export function tookAlong(team: FileTeam | null): string {
  if (team === null) return t('Este servidor ainda não põe rotinas nem canais no arquivo, então eles ficaram de fora.')
  const { channels, routines } = team
  return t('Ele também tem %@ e %@.', channelCount(channels.length), routines.length === 0 ? t('nenhuma rotina') : tp('%lld rotinas', routines.length))
}

/** Who came in, for the notice. */
export function cameIn(agents: number, { channels, routines }: Readonly<Record<Along, number>>): string {
  if (channels + routines === 0) return tp('%lld agentes entraram em teste.', agents)
  return tp('%lld agentes entraram em teste, com %@ e %@.', agents, channelCount(channels), routines === 0 ? t('nenhuma rotina') : tp('%lld rotinas desligadas', routines))
}

export function Team({ team, way }: { team: FileTeam; way: Way }) {
  const zone = useStore().serverZone ?? 'UTC'
  // Up to 100 channels and 200 routines, and a file doesn't change: they aren't drawn again at each news of the app.
  return useMemo(() => <All team={team} way={way} zone={zone} />, [team, way, zone])
}

function All({ team: { channels, routines, stays }, way, zone }: { team: FileTeam; way: Way; zone: string }) {
  return (
    <>
      {channels.length > 0 ? <Head text={t('Canais')} hint={way === 'in' ? t('Cada um entra novo e fechado, só com você. Nenhum canal que já existe muda.') : null} /> : null}
      {channels.map((c) => <Channel key={c.name} c={c} way={way} />)}
      {routines.length > 0 ? (
        <Head
          text={t('Rotinas')}
          hint={way === 'in' ? t('Entram desligadas e são suas. Nenhuma roda sozinha até você ligar. As de um canal aparecem quando você adiciona o agente a ele. Os horários seguem o relógio deste servidor.') : null}
        />
      ) : null}
      {/* Two may be alike, and the list never changes. */}
      {routines.map((r, i) => <Routine key={i} r={r} zone={zone} />)}
      {stays.length > 0 ? (
        <FormSection header={t('Estas rotinas e estes canais ficam de fora')}>
          {stays.map((s, i) => <Staying key={i} s={s} />)}
        </FormSection>
      ) : null}
    </>
  )
}

function Head({ text, hint }: { text: string; hint: string | null }) {
  const T = useTheme()
  return (
    <View style={{ paddingHorizontal: 20, gap: 6 }}>
      <GroupLabel text={text} />
      {hint !== null ? <Text style={[body(14), { color: T.text2 }]}>{hint}</Text> : null}
    </View>
  )
}

/** What the app says of it, a thing on each line. */
function Lines({ all }: { all: (string | null)[] }) {
  const T = useTheme()
  return all.map((line) => (line !== null ? <Text key={line} style={[body(14), { color: T.text }]}>{line}</Text> : null))
}

function Channel({ c, way }: { c: FileChannel; way: Way }) {
  const T = useTheme()
  const lead = c.lead === null ? null : oneLine(c.lead)
  return (
    <View style={{ paddingHorizontal: 16 }}>
      <View style={[card(T), { gap: 12 }]}>
        <Said label={t('Canal')} text={`#${c.name}`} />
        <Lines all={[c.was !== null ? t('"%@" já está em uso aqui, então entra com este nome.', `#${oneLine(c.was)}`) : null]} />
        {c.label.length > 0 ? <Said label={t('Nome')} text={c.label} /> : null}
        {c.topic.trim().length > 0 ? <Label text={t('Assunto')}><Quoted text={c.topic} title={`#${c.name}`} /></Label> : null}
        {c.agents.length > 0 ? <Said label={way === 'in' ? t('Depois de liberar, adicione a ele') : t('Agentes')} text={c.agents.map(oneLine).join(', ')} /> : null}
        <Lines
          all={[
            c.closed ? t('Fechado aqui: só quem participa lê, e o nome e o assunto vão no arquivo.') : null,
            lead === null ? null : way === 'in'
              ? t('Depois, nas configurações do canal, escolha %@ para responder à mensagem que não menciona ninguém.', lead)
              : t('%@ responde à mensagem que não menciona ninguém.', lead),
            c.auto ? t('A IA escolhe quem responde à mensagem que não menciona ninguém.') : null,
            c.threads ? t('As respostas vão em threads.') : null,
          ]}
        />
      </View>
    </View>
  )
}

function Routine({ r, zone }: { r: FileRoutine; zone: string }) {
  const T = useTheme()
  const agent = oneLine(r.agent)
  return (
    <View style={{ paddingHorizontal: 16 }}>
      <View style={[card(T), { gap: 12 }]}>
        <Said label={t('Rotina')} text={r.name} />
        <Said label={t('Quem responde')} text={r.channel === null ? t('%@, na conversa privada', agent) : t('%@, em #%@', agent, oneLine(r.channel))} />
        <Said label={t('Quando')} text={r.times === null ? t('Este app não sabe mostrar este horário. Confira na página.') : timesWords(r.times, zone)} />
        <Lines all={[r.shared ? t('É do canal, para todos que estão nele.') : null]} />
        <Label text={t('O que o agente faz')}><Quoted text={r.prompt} title={r.name} /></Label>
      </View>
    </View>
  )
}

function Staying({ s }: { s: FileStays }) {
  const why = whyStays(s.why)
  const names = <Quoted text={s.names.map(oneLine).join('\n')} title={why ?? t('Estas rotinas e estes canais ficam de fora')} />
  return <View style={{ paddingVertical: 10 }}>{why === null ? names : <Label text={why}>{names}</Label>}</View>
}

/** Null for a reason this app doesn't know: the names say enough. */
function whyStays(why: string): string | null {
  switch (why) {
    case 'no-channels': return t('Sua conta não pode criar canais aqui, então estes e as rotinas deles ficam de fora:')
    case 'no-routines': return t('Sua conta não pode chamar agentes onde estas respondem:')
    case 'shared': return t('Só o proprietário ou um administrador adiciona a rotina de um canal:')
    case 'trigger': return t('Estas começam por outra coisa que não o horário:')
    case 'unfit': return t('Estes não seguem as regras de uma rotina ou de um canal daqui:')
    default: return null
  }
}
