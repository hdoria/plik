import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Route, useNav, useTabShown } from '../app/Nav'
import { useStore } from '../app/Store'
import { useTab } from '../app/Tab'
import { type FileRoomReport, type LargestFiles, type PersonRoom, type RoomAsked, roomPercent } from '../core/FileRoom'
import type { NearRoom } from '../core/Models'
import { Icon, Icons, IconTile, PillButton, card } from '../ui/Design'
import { t, tp } from '../ui/L10n'
import { roomSize as size } from '../ui/RoomSize'
import { Confirm } from '../ui/Scaffolds'
import { body, display, useTheme } from '../ui/Theme'
import { When } from '../ui/When'
import { NearRow, useDismissal } from './AiLimits'
import { LoadFailed } from './Invites'
import { YouLoading } from './YouForms'

// The room the files of the chats take, as the page has it (AttachmentRoom.tsx, RoomNear.tsx): in Uso, how much there is and
// whose, for who runs the installation, who frees what nobody else would; each person's own; and that it is nearly full.
// (FileRoom.swift)

/** How much of it is gone, and how much is left. `title`: whose it is. `full`: what it means that nothing else fits. */
function RoomUse({ title, limit, used, full }: { title: string; limit: number; used: number; full: string }) {
  const T = useTheme()
  const percent = roomPercent(used, limit)
  const over = percent === 100
  return (
    <View style={{ gap: 8 }}>
      {/* Said again when some is freed. */}
      <View accessible accessibilityLiveRegion="polite" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 }}>
        <Text style={[display(26, 'black'), { color: T.text }]}>{size(used)}</Text>
        <Text style={[body(13), { color: T.text2, flexShrink: 1 }]}>{t('de %@ em uso', size(limit))}</Text>
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={title}
        accessibilityValue={{ min: 0, max: 100, now: percent }}
        style={{ alignSelf: 'stretch', height: 6, backgroundColor: T.sunk, borderRadius: 999, overflow: 'hidden' }}
      >
        <View style={{ height: '100%', width: `${percent}%`, borderRadius: 999, backgroundColor: over ? T.danger : T.accent }} />
      </View>
      <Text style={[body(13, over ? 'semibold' : 'normal'), { color: over ? T.danger : T.text2 }]}>
        {over ? full : t('%lld%% usado, restam %@.', percent, size(limit - used))}
      </Text>
    </View>
  )
}

/** One of who the files are of. `free`: whoever reads this may take some away. */
function WhoseRow({ name, used, notes, free, busy }: { name: string; used: number; notes: (string | null)[]; free: (() => void) | null; busy: boolean }) {
  const T = useTheme()
  return (
    <View style={{ paddingVertical: 10, gap: 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12 }}>
        <Text style={[body(15, 'semibold'), { color: T.text, flexGrow: 1, flexShrink: 1 }]}>{name}</Text>
        <Text style={[body(13, 'semibold'), { color: T.text2, fontVariant: ['tabular-nums'] }]}>{size(used)}</Text>
      </View>
      {notes.map((note) => (note === null ? null : <Text key={note} style={[body(13), { color: T.text2 }]}>{note}</Text>))}
      {free !== null ? (
        <PillButton title={t('Liberar')} label={t('Liberar espaço: %@', name)} icon={null} fill={T.chip} text={T.text} style={{ alignSelf: 'flex-start', minHeight: 44, marginTop: 4 }} enabled={!busy} onClick={free} />
      ) : null}
    </View>
  )
}

function Whose({ report, ask }: { report: FileRoomReport; ask: (person: PersonRoom | null) => void }) {
  const { frees, busy } = useStore().fileRoom
  const T = useTheme()
  const { people, personLimit, team, teamPart } = report
  return (
    <View style={{ gap: 4 }}>
      <Text accessibilityRole="header" style={[body(15, 'bold'), { color: T.text }]}>{t('De quem são os arquivos')}</Text>
      <Text style={[body(13), { color: T.text2 }]}>{t('Cada pessoa pode ocupar até %@. Conta para ela o que ela mesma consegue apagar.', size(personLimit))}</Text>
      {people.map((person) => (
        <WhoseRow
          key={person.id}
          name={person.name}
          used={person.used}
          notes={[
            person.suspended ? t('conta suspensa') : null,
            person.unseen !== null ? t('%@ em conversas que você não lê', size(person.unseen)) : null,
            person.unseen !== null && person.part === null ? t('Só o dono da instalação pode liberar.') : null,
          ]}
          free={frees && person.part !== null ? () => ask(person) : null}
          busy={busy}
        />
      ))}
      {team > 0 ? (
        <WhoseRow
          name={t('Só da equipe')}
          used={team}
          notes={[t('Arquivos que agentes fizeram em canais e os que estão em conversas que a pessoa deles não lê mais: ela saiu, ou perdeu o canal ou o agente. Nenhuma pessoa consegue apagar sozinha.')]}
          free={frees && teamPart !== null ? () => ask(null) : null}
          busy={busy}
        />
      ) : null}
    </View>
  )
}

/** How many files go, how much and whose, as it was when it was asked for, and that there is no way back. */
function whatGoes({ part: { bytes, files }, person, until }: RoomAsked): string {
  const goes = person === null
    ? tp('Serão apagados %lld arquivos, %@ no total: os que agentes fizeram em canais e os que estão em conversas que a pessoa deles não lê mais, porque saiu ou perdeu o canal ou o agente. Alguns podem estar em canais que você lê.', files, size(bytes))
    : tp('Serão apagados %lld arquivos de %@, %@ no total, em conversas que você não lê.', files, person.name, size(bytes))
  return `${goes}\n\n${t('Isso não tem volta. As mensagens ficam, com uma linha no lugar dos arquivos. Também ficam as cópias guardadas em Documentos e o que foi enviado depois de %@.', When.moment(until))}`
}

/** In Uso, for the owner and administrators. */
export function FileRoomCard() {
  const store = useStore()
  const T = useTheme()
  const { fileRoom } = store
  const { all } = fileRoom
  const [asked, setAsked] = useState<RoomAsked | null>(null)
  useEffect(() => all.show(), [all])
  // It doesn't come back by itself when the role does.
  const gone = asked !== null && !fileRoom.stands(asked)
  useEffect(() => {
    if (gone) setAsked(null)
  }, [gone])
  if (!all.there) return null
  const report = all.view
  const title = t('Espaço dos arquivos')
  return (
    <>
      <View style={[card(T), { alignSelf: 'stretch', gap: 16 }]}>
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={[body(17, 'semibold'), { color: T.text }]}>{title}</Text>
          <Text style={[body(13), { color: T.text2 }]}>{t('Imagens e arquivos enviados nas conversas, e os que agentes fizeram nelas. As cópias guardadas em Documentos não contam.')}</Text>
        </View>
        {all.lost ? <LoadFailed retry={() => void all.read()} /> : report === null ? <YouLoading style={{ position: 'relative', minHeight: 44 }} /> : null}
        {report !== null ? (
          <RoomUse title={title} limit={report.limit} used={report.used} full={t('Não cabe mais nenhum arquivo: ninguém envia arquivo nas conversas até alguém abrir espaço.')} />
        ) : null}
        {report !== null && report.used > 0 ? <Whose report={report} ask={(person) => setAsked(fileRoom.asks(report, person))} /> : null}
      </View>
      {asked !== null && !gone ? (
        <Confirm
          title={t('Liberar %@?', size(asked.part.bytes))}
          message={whatGoes(asked)}
          action={t('Apagar arquivos')}
          destructive
          onDismiss={() => setAsked(null)}
          onConfirm={() => store.launch(() => store.freeRoom(asked))}
        />
      ) : null}
    </>
  )
}

function LargestRow({ one: { agentId, at, bytes, conversationId, messageId, names } }: { one: LargestFiles }) {
  const store = useStore()
  const tab = useTab()
  const T = useTheme()
  const conversation = store.conversation(conversationId)
  // What an agent made is in the private chat with it.
  const where = agentId !== null ? t('feito por %@', store.agent(agentId)?.name ?? t('agente')) : conversation !== null ? store.title(conversation) : null
  const [name = ''] = names
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => store.launch(() => store.openHit(conversationId, messageId, tab))}
      style={{ minHeight: 56, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={3} style={[body(15, 'semibold'), { color: T.text }]}>{names.length > 1 ? t('%@ e mais %lld', name, names.length - 1) : name}</Text>
        <Text style={[body(13), { color: T.text2 }]}>{[where, When.moment(at)].filter(Boolean).join(' · ')}</Text>
        <Text style={[body(13, 'semibold'), { color: T.text2, fontVariant: ['tabular-nums'] }]}>{size(bytes)}</Text>
      </View>
      <Icon name={Icons.ChevronRight} size={18} color={T.text3} />
    </Pressable>
  )
}

/** Hundreds of messages change together when room is freed. One question is enough for all of them. */
const SETTLES_MS = 500

/** This person's own, and the way to the messages whose files take the most. */
export function MyFileRoomCard() {
  const store = useStore()
  const T = useTheme()
  const { mine } = store.fileRoom
  const { revision } = store
  // The tabs behind this one stay drawn: what changes meanwhile is asked for once, when the person is back.
  const shown = useTabShown()
  const told = useRef(revision)
  useEffect(() => mine.show(), [mine])
  useEffect(() => {
    // A message of theirs that was deleted, or whose files went, is one of these. What was there as it opened was asked for.
    if (!shown || revision === told.current) return undefined
    const later = setTimeout(() => {
      told.current = revision
      void mine.doubt()
    }, SETTLES_MS)
    return () => clearTimeout(later)
  }, [mine, revision, shown])
  if (!mine.there) return null
  const own = mine.view
  const title = t('Os seus arquivos nas conversas')
  return (
    <View style={[card(T), { gap: 12 }]}>
      <Text accessibilityRole="header" style={[body(15, 'bold'), { color: T.text }]}>{title}</Text>
      {mine.lost ? <LoadFailed retry={() => void mine.read()} /> : own === null ? <YouLoading style={{ position: 'relative', minHeight: 44 }} /> : null}
      {own !== null ? <RoomUse title={title} limit={own.limit} used={own.used} full={t('Não cabe mais nenhum arquivo: você não envia arquivos nas conversas até apagar algum.')} /> : null}
      {own !== null && own.largest.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={[body(15, 'bold'), { color: T.text }]}>{t('Os que mais ocupam')}</Text>
          <Text style={[body(13), { color: T.text2 }]}>{t('Abra a mensagem para apagar os que você enviou. O arquivo que um agente fez sai quando você apaga a conversa privada com ele.')}</Text>
          {own.largest.map((one) => <LargestRow key={one.messageId} one={one} />)}
        </View>
      ) : null}
    </View>
  )
}

/** That the team's is nearly full, for who runs the installation: it opens where some is freed. `among`: of LimitsNearCard. */
export function RoomNearCard({ near, among }: { near: NearRoom; among: string }) {
  const store = useStore()
  const nav = useNav()
  const T = useTheme()
  const { busy, dismiss } = useDismissal(`${among},${near.since}`)
  return (
    <View style={{ alignSelf: 'stretch' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 6 }}>
        <IconTile icon={Icons.Folder} size={34} />
        <Text style={[body(15, 'bold'), { color: T.text, flex: 1 }]}>{t('Espaço dos arquivos')}</Text>
      </View>
      <NearRow
        what={t('%lld%% do espaço dos arquivos das conversas já foi usado.', roomPercent(near.used, near.limit))}
        amount={t('%@ de %@. Sem espaço, ninguém envia arquivo nas conversas até alguém liberar.', size(near.used), size(near.limit))}
        busy={busy}
        onOpen={() => nav.open(Route.Usage)}
        onDismiss={() => dismiss(() => store.dismissRoom(near))}
      />
    </View>
  )
}
