import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useKeyboardHeight } from '../ui/Scaffolds'
import { AppState, Keyboard, Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native'
import { Image } from 'expo-image'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useBrandName } from '../app/Brand'
import { useShareVisit } from '../app/ExportFile'
import { Notifications } from '../app/Notifications'
import { Help, useWays } from '../app/Help'
import { Links, useAppearance, type Appearance } from '../app/Links'
import { Route, useNav } from '../app/Nav'
import { Secrets } from '../app/Secrets'
import type { Server } from '../app/Servers'
import { type Store, useStore, useStoreRef } from '../app/Store'
import { PersonFace, pictureOf } from '../ui/Components'
import { GroupLabel, Icon, IconTile, Icons, type IconName } from '../ui/Design'
import { t, tp } from '../ui/L10n'
import { Over } from '../ui/Over'
import { BarAction, Sheet, SheetOverlay } from '../ui/Scaffolds'
import { alpha, body, display, useTheme } from '../ui/Theme'
import { NameSheet } from './Join'
import { ServerWebView, shareDownload } from './WebView'
import { openPlace, UnopenedPlace } from './Report'
import { YouDropdownItem, YouMenuAnchor, YouToggle } from './YouForms'

const productMark = require('../../assets/app-icon.png')

/**
 * You: who you are on this Tucano, and the rest of it (people, routines, memory, skills, approvals,
 * the admins' connectors and settings, this phone's look and language, help, the servers).
 * (MoreScreen, Root.swift)
 */
export function MoreScreen({ switchServer }: { switchServer: () => void }) {
  const store = useStore()
  const nav = useNav()
  const name = useBrandName()
  const insets = useSafeAreaInsets()
  const T = useTheme()
  const [diagnostics, setDiagnostics] = useState(false)
  const [full, setFull] = useState(false)
  const [editingMe, setEditingMe] = useState(false)

  // The tab stays alive when another is in front. Only the list says whether there is a link to it here.
  const shown = nav.tab === 3 && nav.current.length === 0
  useEffect(() => {
    if (shown && store.aiUnread) store.launch(() => store.readAi())
  }, [shown, store])

  const approvals = store.proposals().length

  return (
    <>
      <ScrollView
        style={{ flex: 1, backgroundColor: T.bg }}
        contentContainerStyle={{ paddingTop: insets.top + 8, paddingLeft: 20, paddingRight: 20, paddingBottom: 28, gap: 22 }}
      >
        <View style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text accessibilityRole="header" style={[display(34, 'black'), { color: T.text }]}>{t('Você')}</Text>
        </View>
        <Header store={store} edit={() => setEditingMe(true)} />
        {store.you != null ? (
          <Group>
            <Link title={t('Pessoas')} icon={Icons.Group} detail={store.isShared ? `${store.people.length}` : t('só você')} onClick={() => nav.open(Route.People)} />
          </Group>
        ) : null}
        <Group>
          {store.has('routines') ? (
            <Link title={t('Rotinas')} icon={Icons.Update} detail={t('%lld ligadas', store.routines.filter((r) => r.enabled).length)} onClick={() => nav.open(Route.Routines)} />
          ) : null}
          {store.has('memory') ? (
            <Link
              title={t('Memória')}
              icon={Icons.Psychology}
              detail={`${store.memories.filter((m) => m.state === 'active').length}`}
              onClick={() => nav.open(Route.Memory)}
            />
          ) : null}
          {store.has('skills') ? (
            <Link title={t('Skills')} icon={Icons.AutoFixHigh} detail={`${store.library.active.length}`} onClick={() => nav.open(Route.Skills)} />
          ) : null}
          <Link title={t('Aprovações')} icon={Icons.VerifiedUser} detail={approvals === 0 ? '' : t('%lld esperando', approvals)} onClick={() => nav.open(Route.Approvals)} />
          {/* From when they ran the installation: only there does anyone connect one. */}
          {store.aiReach === 'own' && store.ai !== null && store.ai.accounts.length > 0 ? (
            <Link title={t('Suas assinaturas')} icon={Icons.AutoAwesome} detail={`${store.ai.accounts.length}`} onClick={() => nav.open(Route.AiAccounts)} />
          ) : null}
        </Group>
        {/* The Tucano itself (its connectors, settings, the wiki's decisions) is the admins'. */}
        {store.isAdmin ? (
          <View style={{ gap: 8 }}>
            <GroupLabel text={name} style={{ paddingHorizontal: 6 }} />
            <Group>
              {store.managesConnections ? (
                <Link
                  title={t('Conectores')}
                  icon={Icons.Extension}
                  detail={store.connections === null ? '' : `${store.connections.list.length}`}
                  onClick={() => nav.open(Route.Connectors)}
                />
              ) : null}
              {store.aiReach === 'installation' ? (
                <Link
                  title={t('Contas de IA')}
                  icon={Icons.AutoAwesome}
                  detail={store.ai === null ? '' : `${store.ai.accounts.length + store.ai.keys.length}`}
                  onClick={() => nav.open(Route.AiAccounts)}
                />
              ) : null}
              {store.has('wiki') ? (
                <Link title={t('Mudanças na wiki')} icon={Icons.Inbox} detail="" onClick={() => nav.open(Route.WikiChanges)} />
              ) : null}
              {store.managesComputers ? <Link title={t('Computador dos agentes')} icon={Icons.DesktopWindows} detail="" onClick={() => nav.open(Route.Computers)} /> : null}
              <Link title={t('Uso')} icon={Icons.BarChart} detail="" onClick={() => nav.open(Route.Usage)} />
            </Group>
            {store.serves('pauseAgents') ? (
              <Group>
                <YouToggle
                  title={t('Pausar tudo')}
                  checked={store.paused}
                  onChange={(on) => store.launch(() => store.setPaused(on))}
                  subtitle={t('Nenhum agente começa a trabalhar, nenhuma rotina roda.')}
                  icon={Icons.PauseCircle}
                  iconTint={T.warn}
                />
              </Group>
            ) : null}
          </View>
        ) : null}
        {store.serves('setMyTheme') || store.serves('setMyLanguage') ? (
          <View style={{ gap: 8 }}>
            <GroupLabel text={t('Preferências')} style={{ paddingHorizontal: 6 }} />
            <Group>
              {store.serves('setMyTheme') ? <AppearanceRow store={store} /> : null}
              {store.serves('setMyLanguage') ? <LanguageRow store={store} /> : null}
            </Group>
            <Footnote text={t('Valem em todos os seus aparelhos e na página. O Preto OLED é só deste aparelho.')} />
          </View>
        ) : null}
        {store.serves('setPush') ? (
          <View style={{ gap: 8 }}>
            <GroupLabel text={t('Este celular')} style={{ paddingHorizontal: 6 }} />
            <Group>
              <Line title={t('Notificações')} icon={Icons.Notifications} detail={store.pushReady ? t('Registrado') : t('Sem registro')} trailing={Icons.ChevronRight} onClick={() => setDiagnostics(true)} />
            </Group>
          </View>
        ) : null}
        <WhoAnswers server={store.server} />
        <View style={{ gap: 8 }}>
          <Group>
            <Line title={t('Página completa')} icon={Icons.Web} detail="" trailing={Icons.ChevronRight} onClick={() => setFull(true)} />
            <Line title={t('Trocar de espaço')} icon={Icons.Layers} detail="" trailing={Icons.ChevronRight} onClick={switchServer} />
          </Group>
          <Footnote text={t('A página completa é a tela do seu servidor, como no computador.')} />
        </View>
        {/* Room for the tab bar, drawn by the Root under this. */}
        <View style={{ minHeight: 8 }} />
      </ScrollView>

      {editingMe ? <NameSheet onDismiss={() => setEditingMe(false)} /> : null}
      {diagnostics && <PushDetails close={() => setDiagnostics(false)} />}
      {full ? <FullTucano server={store.server} onClose={() => setFull(false)} /> : null}
    </>
  )
}

/** Who you are here: your face, your name, your role, and which Tucano (live or not). A tap changes the first two. */
function Header({ store, edit }: { store: Store; edit: () => void }) {
  const T = useTheme()
  const me = store.me
  const name = useBrandName()
  const workspace = store.settings.workspaceName.length > 0 ? store.settings.workspaceName : name
  const line = me != null ? [role(me.role), me.about.length > 0 ? me.about : null].filter((x): x is string => x != null).join(' · ') : ''
  const tucano = tucanoLine(store, name)
  const company = pictureOf(store.settings.workspacePicture)
  return (
    <Pressable
      onPress={edit}
      disabled={me == null}
      accessibilityRole={me != null ? 'button' : undefined}
      accessibilityHint={me != null ? t('Seu perfil') : undefined}
      style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 16, backgroundColor: T.panel, borderRadius: 30, padding: 18 }}
    >
      {me != null ? (
        <PersonFace person={me} size={64} />
      ) : (
        <Image source={productMark} contentFit="cover" style={{ width: 64, height: 64, borderRadius: 20 }} accessible={false} />
      )}
      <View style={{ flex: 1, gap: 3 }}>
        <Text numberOfLines={2} ellipsizeMode="tail" style={[display(24, 'black'), { color: T.text }]}>
          {me != null ? (me.name.length > 0 ? me.name : t('Você')) : workspace}
        </Text>
        {me != null && line.length > 0 ? (
          <Text numberOfLines={2} ellipsizeMode="tail" style={[body(15), { color: T.text2 }]}>{line}</Text>
        ) : null}
        <View accessible accessibilityLabel={tucano} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: store.phase === 'live' ? T.good : T.warn }} />
          {company !== null ? <Image source={{ uri: company }} contentFit="cover" style={{ width: 20, height: 20, borderRadius: 6 }} accessible={false} /> : null}
          <Text numberOfLines={1} ellipsizeMode="tail" style={[body(14, 'semibold'), { color: T.text3, flexShrink: 1 }]}>{tucano}</Text>
        </View>
      </View>
      {me != null ? <Icon name={Icons.ChevronRight} size={16} color={T.text3} /> : null}
    </Pressable>
  )
}

/** The Tucano's name, and the server's when it says something else. */
function tucanoLine(store: Store, brandName: string): string {
  const name = store.settings.workspaceName.length > 0 ? store.settings.workspaceName : brandName
  if (store.me == null) return store.server.name.length > 0 ? store.server.name : name // the title already says the Tucano's name
  return name === store.server.name || store.server.name.length === 0 ? name : `${name} · ${store.server.name}`
}

function role(r: string): string | null {
  switch (r) {
    case 'owner': return t('dono')
    case 'admin': return t('admin')
    case 'member': return t('membro')
    case '': return null
    default: return r
  }
}

/** The languages the app has words in, each by its own name. */
const LANGUAGES: readonly [string, string][] = [
  ['pt', 'Português'],
  ['en', 'English'],
]

/** The person's language, on every device: the app, the page and what agents write to them. */
function LanguageRow({ store }: { store: Store }) {
  const T = useTheme()
  const [open, setOpen] = useState(false)
  const chosen = store.language
  // One picked on the page that the app has no words in still shows as the one picked.
  const name = LANGUAGES.find(([code]) => code === chosen)?.[1] ?? chosen?.toUpperCase() ?? ''
  return (
    <YouMenuAnchor
      expanded={open}
      onDismiss={() => setOpen(false)}
      containerColor={T.raised}
      menu={LANGUAGES.map(([code, label]) => (
        <YouDropdownItem
          key={code}
          text={label}
          trailingIcon={code === chosen ? Icons.Check : null}
          trailingColor={T.actionText}
          onClick={() => {
            setOpen(false)
            store.launch(() => store.setLanguage(code))
          }}
        />
      ))}
    >
      <Line title={t('Idioma')} icon={Icons.Language} detail={name} trailing={Icons.UnfoldMore} onClick={() => setOpen(true)} />
    </YouMenuAnchor>
  )
}

/** Light, dark, or as the phone: the person's, on every device. Black is this phone's way of dark. */
function AppearanceRow({ store }: { store: Store }) {
  const T = useTheme()
  const [open, setOpen] = useState(false)
  const options: [Appearance, string][] = [
    ['system', t('Igual ao celular')],
    ['light', t('Claro')],
    ['dark', t('Escuro')],
    ['oled', t('Preto OLED')],
  ]
  const chosen = useAppearance()
  return (
    <YouMenuAnchor
      expanded={open}
      onDismiss={() => setOpen(false)}
      containerColor={T.raised}
      menu={options.map(([value, label]) => (
        <YouDropdownItem
          key={value}
          text={label}
          trailingIcon={value === chosen ? Icons.Check : null}
          trailingColor={T.actionText}
          onClick={() => {
            setOpen(false)
            store.launch(() => store.setLook(value, Links.setBlack))
          }}
        />
      ))}
    >
      <Line title={t('Aparência')} icon={Icons.Contrast} detail={(options.find(([v]) => v === chosen) ?? options[0])[1]} trailing={Icons.UnfoldMore} onClick={() => setOpen(true)} />
    </YouMenuAnchor>
  )
}

/** A soft group of rows, on the panel. */
function Group({ children }: { children?: ReactNode }) {
  const T = useTheme()
  return <View style={{ alignSelf: 'stretch', borderRadius: 26, overflow: 'hidden', backgroundColor: T.panel, paddingVertical: 6 }}>{children}</View>
}

/** Help, the privacy policy and a way to report something, each while there is somewhere for it to go. */
export function WhoAnswers({ server }: { server: Server }) {
  const ways = useWays(server)
  const [unopened, setUnopened] = useState<string | null>(null)
  const lines = [
    { title: t('Ajuda e suporte'), icon: Icons.AutoMirrored.Rounded.Help, to: Help.support(ways) },
    { title: t('Política de privacidade'), icon: Icons.PanTool, to: ways.privacy },
    { title: t('Denunciar um problema'), icon: Icons.Flag, to: Help.problem(ways) },
  ].flatMap(({ to, ...line }) => (to === null ? [] : [{ ...line, to }]))
  return (
    <View style={{ gap: 8 }}>
      {lines.length > 0 ? (
        <Group>
          {lines.map(({ title, icon, to }) => (
            <Line key={title} title={title} icon={icon} detail="" trailing={Icons.AutoMirrored.Rounded.OpenInNew} onClick={() => void openPlace(to, ways).then(setUnopened)} />
          ))}
        </Group>
      ) : null}
      <Footnote
        text={ways.answerHours === null
          ? t('Pra denunciar uma resposta ou mensagem, toque e segure nela.')
          : tp('Pra denunciar uma resposta ou mensagem, toque e segure nela. A gente responde em até %lld horas.', ways.answerHours)}
      />
      {unopened !== null ? <UnopenedPlace address={unopened} onDismiss={() => setUnopened(null)} /> : null}
    </View>
  )
}

function Footnote({ text }: { text: string }) {
  const T = useTheme()
  return <Text style={[body(13), { color: T.text3, paddingHorizontal: 8 }]}>{text}</Text>
}

function Link({ title, icon, detail, onClick }: { title: string; icon: IconName; detail: string; onClick: () => void }) {
  return <Line title={title} icon={icon} detail={detail} trailing={Icons.ChevronRight} onClick={onClick} />
}

function Line({ title, icon, detail, trailing, onClick }: { title: string; icon: IconName; detail: string; trailing: IconName; onClick: () => void }) {
  const T = useTheme()
  return (
    <Pressable
      onPress={onClick}
      accessibilityRole="button"
      android_ripple={{ color: alpha(T.text, 0.12) }}
      style={({ pressed }) => [
        { alignSelf: 'stretch', minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14 },
        Platform.OS === 'ios' && pressed ? { backgroundColor: alpha(T.text, 0.06) } : null,
      ]}
    >
      <IconTile icon={icon} tint={T.actionText} fill={T.accentSoft} size={34} />
      <Text style={[body(16, 'medium'), { color: T.text, flex: 1 }]}>{title}</Text>
      {detail.length > 0 ? <Text numberOfLines={1} style={[body(15), { color: T.text3, flexShrink: 1 }]}>{detail}</Text> : null}
      <Icon name={trailing} size={16} color={T.text3} />
    </Pressable>
  )
}


/**
 * The server's own page, for what the app doesn't draw (ServerWebView: no bridge of the app's),
 * over the whole screen with Fechar on top. A preview it opens comes up in a sheet of its own; a
 * file it downloads, in the share sheet. (FullTucano, Root.swift)
 */
export function FullTucano({ server, onClose }: { server: Server; onClose: () => void }) {
  const T = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardHeight()
  const token = useMemo(() => Secrets.get(server.id), [server.id])
  const [preview, setPreview] = useState<string | null>(null)
  const store = useStoreRef()
  const Overlay = useContext(SheetOverlay)
  const { here, leave } = useShareVisit(store)
  const close = () => { leave(); onClose() }
  return (
    <Over visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: T.bg }}>
        <CoverBar title={server.name} close={close} />
        {token != null ? (
          <ServerWebView
            server={server}
            token={token}
            onOpenWindow={(url) => setPreview(url)}
            // Closed in the middle, nothing opens after.
            onDownloaded={(came) => shareDownload(came, here, (no) => { store.problem = no })}
            style={{ flex: 1, alignSelf: 'stretch', marginBottom: Math.max(insets.bottom, keyboard) }}
          />
        ) : null}
      </View>
      {preview != null && token != null ? <Preview server={server} token={token} start={preview} onDismiss={() => setPreview(null)} /> : null}
      {/* A window of its own, over the one that says what didn't go through. */}
      {Overlay ? <Overlay /> : null}
    </Over>
  )
}

/** A page the full one opened, over it. What it downloads is offered here, and not once it was put away. */
function Preview({ server, token, start, onDismiss }: { server: Server; token: string; start: string; onDismiss: () => void }) {
  const insets = useSafeAreaInsets()
  const store = useStoreRef()
  const { here, leave } = useShareVisit(store)
  return (
    <Sheet onDismiss={onDismiss} onClosing={leave} cancel={t('Fechar')}>
      <ServerWebView
        server={server}
        token={token}
        start={start}
        onDownloaded={(came) => shareDownload(came, here, (no) => { store.problem = no })}
        style={{ flex: 1, marginBottom: insets.bottom }}
      />
    </Sheet>
  )
}

/** A cover's bar: Fechar on the left, the title in the middle. */
function CoverBar({ title, close }: { title: string; close: () => void }) {
  const T = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={{ alignSelf: 'stretch', backgroundColor: T.bg, paddingTop: insets.top }}>
      <View style={{ minHeight: 52, paddingHorizontal: 4, justifyContent: 'center' }}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[body(17, 'bold'), { color: T.text, textAlign: 'center', paddingHorizontal: 96 }]}
        >
          {title}
        </Text>
        <View style={{ position: 'absolute', left: 4, top: 0, bottom: 0, justifyContent: 'center' }}>
          <BarAction title={t('Fechar')} onClick={close} />
        </View>
      </View>
    </View>
  )
}

function PushDetails({close}:{close:()=>void}) {
  const store = useStore()
  const T = useTheme()
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [result, report] = useState('')
  useEffect(() => {
    const check = () => void Notifications.allowed().then(setAllowed)
    check()
    const sub = AppState.addEventListener('change', state => { if (state === 'active') check() })
    return () => sub.remove()
  }, [])
  return <Sheet onDismiss={close} cancel={t('Fechar')}>
    <ScrollView contentContainerStyle={{padding:20, gap:14}}>
      <Text style={[display(24,'bold'),{color:T.text}]}>{t('Notificações')}</Text>
      <Text style={[body(15),{color:T.text2}]}>{store.server.name}</Text>
      <Group>
        <Line title={t('Permissão do aparelho')} icon={Icons.Notifications} detail={allowed == null ? '…' : allowed ? t('Ativada') : t('Desativada')} trailing={Icons.OpenInNew} onClick={async () => {
          try {
            await Notifications.request()
            const on = await Notifications.allowed()
            setAllowed(on)
            if (on) store.renewPush()
            else await Linking.openSettings()
          } catch { report(t('Não consegui abrir as configurações.')) }
        }} />
        <Line title={t('Renovar registro')} icon={Icons.Refresh} detail={store.pushReady ? t('Registrado') : t('Sem registro')} trailing={Icons.ChevronRight} onClick={() => store.renewPush()} />
        <Line title={t('Enviar teste local')} icon={Icons.NotificationsActive} detail="" trailing={Icons.ChevronRight} onClick={async () => {
          if (!allowed) { report(t('Ative as notificações primeiro.')); return }
          try { await Notifications.testLocal(); report(t('Teste solicitado. Confira a central de notificações.')) }
          catch { report(t('Falha no teste local.')) }
        }} />
      </Group>
      <Footnote text={result || t('O teste local verifica os avisos do aparelho. A entrega pelo servidor precisa de um teste remoto.')} />
      {store.muted.length > 0 && <Footnote text={t('Sem registro, o filtro só funciona com o app aberto.')} />}
      {store.muted.map(id => <Pressable key={id} accessibilityRole="button" onPress={() => store.toggleMute(id)}>
        <Text style={[body(15,'semibold'),{color:T.actionText}]}>{t('Ativar avisos da conversa')} · {store.conversation(id)?.name ?? id}</Text>
      </Pressable>)}
    </ScrollView>
  </Sheet>
}
