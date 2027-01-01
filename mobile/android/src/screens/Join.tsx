import { useEffect, useRef, useState } from 'react'
import { useKeyboardHeight } from '../ui/Scaffolds'
import { Animated, BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Image } from 'expo-image'
import type { Server, Servers } from '../app/Servers'
import { useStore } from '../app/Store'
import { Person } from '../core/Models'
import { limited } from '../core/Preferences'
import { codeDigits, type CameIn, JoinDesk, type JoinProblem, type JoinStep } from '../core/JoinDesk'
import { serverJoinDoor } from '../core/JoinDoor'
import type { Pairing } from '../core/Pairing'
import { PersonFace } from '../ui/Components'
import { BigButton, BigField, Chip, Field, Flow, Icon, Icons, QuietButton } from '../ui/Design'
import { L10n, t, tp } from '../ui/L10n'
import { choosePicture } from '../ui/ProfilePicture'
import { Sheet } from '../ui/Scaffolds'
import { alpha, body, display, useTheme } from '../ui/Theme'
import { OnboardingBar, OnboardingMemo } from './StartPieces'

const productMark = require('../../assets/app-icon.png')

/**
 * "Eduardo te chamou pro time": the first of the invitee's three steps (then O combinado and the
 * team, in OnboardingFlow). A name and what they do, and in: the server makes this person and a key
 * of theirs, kept on this phone like any other. What they do is saved as their "about" once the
 * Tucano is open (OnboardingMemo). By a link for several people, their email and the code sent to it
 * come first; by an invite made for an address, only the code (JoinDesk). Full screen, over Home.
 * (Join.swift)
 */
export function InviteSheet({ pairing, servers, joined, onDismiss }: { pairing: Pairing; servers: Servers; joined: (server: Server) => void; onDismiss: () => void }) {
  const T = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardHeight() // the keyboard's room (Kotlin's WindowInsets.ime): edge to edge, the window doesn't shrink for it
  const [, redraw] = useState(0)
  const [desk] = useState(
    () => new JoinDesk(serverJoinDoor(pairing.origin, pairing.invite ?? '', { device: servers.deviceName, lang: () => (L10n.isEnglish ? 'en' : 'pt') }), () => redraw((n) => n + 1)),
  )
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<string | null>(null) // one of the chips
  const [other, setOther] = useState('') // or their own words
  const [otherFocused, setOtherFocused] = useState(false)
  const [unkept, setUnkept] = useState<string | null>(null) // in, but this phone couldn't keep the key
  const roles = [t('Atendimento'), t('Vendas'), t('Marketing'), t('Financeiro')]
  const { step, busy, several, suggested, mayResend, resendAt, codeTo } = desk

  useEffect(() => {
    void desk.open()
    return () => desk.close()
  }, [desk])
  useEffect(() => {
    if (suggested !== null) setName((n) => (n.length === 0 ? suggested : n))
  }, [suggested])
  // The code stays only while it is asked for.
  useEffect(() => {
    if (step !== 'code') setCode('')
  }, [step])
  useEffect(() => {
    if (step !== 'code' || mayResend) return
    const timer = setTimeout(() => redraw((n) => n + 1), Math.max(0, resendAt - Date.now()) + 50)
    return () => clearTimeout(timer)
  }, [step, mayResend, resendAt])

  const enter = async (coming: Promise<CameIn | null>) => {
    Keyboard.dismiss()
    setUnkept(null)
    const about = (role ?? other).trim()
    const came = await coming
    if (came === null) return
    try {
      const s = await servers.keep(pairing.origin, came.key)
      if (came.joined) await OnboardingMemo.joined(s, about)
      onDismiss()
      joined(s)
    } catch (e) {
      setUnkept(e instanceof Error ? e.message : String(e))
    }
  }
  const go: Record<JoinStep, { title: string; ready: boolean; act: () => void }> = {
    reading: { title: desk.problem === null ? t('Entrar no time') : t('Tentar de novo'), ready: desk.problem !== null, act: () => void desk.open() },
    one: { title: t('Entrar no time'), ready: name.trim().length > 0, act: () => void enter(desk.joinOne(name)) },
    confirm: { title: t('Receber código'), ready: true, act: () => void desk.confirm() },
    email: { title: t('Receber código'), ready: email.trim().length > 0, act: () => void desk.sendCode(email) },
    code: { title: t('Entrar'), ready: codeDigits(code).length === 6, act: () => void enter(desk.enter(code)) },
    name: { title: t('Entrar no time'), ready: name.trim().length > 0, act: () => void enter(desk.join(name)) },
    'no-code': { title: t('Fechar'), ready: true, act: onDismiss },
    stopped: { title: t('Fechar'), ready: true, act: onDismiss },
  }
  const { title, ready, act } = go[step]
  const heading: Record<JoinStep, string> = {
    reading: desk.problem === null ? t('Carregando…') : t('Não deu pra conectar'),
    one: t('Como te chamam?'),
    confirm: t('Confirme seu e-mail'),
    email: t('E-mail'),
    code: t('Confira seu e-mail'),
    name: t('Como te chamam?'),
    'no-code': t('Este convite não pode ser aceito agora'),
    stopped: t('Este convite não vale mais'),
  }
  // Whoever an invite made for an address isn't for needs one of their own.
  const notYours = t('Se esse endereço não for o seu, peça outro convite a quem te chamou.')
  const sent = t('Se %@ pode entrar aqui, um código de 6 dígitos está a caminho. Ele vale por 10 minutos.', desk.email)
  const text: Record<JoinStep, string | null> = {
    reading: null,
    one: t('É assim que o time e os agentes vão falar com você.'),
    confirm: `${t('Vamos enviar um código para %@ e confirmar que é você.', codeTo ?? '')} ${notYours}`,
    email: t('Digite seu e-mail para receber um código e confirmar que é você.'),
    code: codeTo === null ? sent : `${sent} ${notYours}`,
    name: t('É assim que o time e os agentes vão falar com você.'),
    'no-code': t('Ele pede um código por e-mail, e este servidor não está enviando e-mail. Peça outro convite a quem te chamou.'),
    stopped:
      several
        ? t('O link venceu, foi desligado ou já trouxe todas as pessoas que podia. Peça outro a quem te chamou.')
        : t('Ele já foi usado, passou de 7 dias ou foi cancelado. Peça um link novo a quem te chamou.'),
  }
  const problem = unkept ?? (desk.problem === null ? null : problemWords(desk.problem))
  const naming = step === 'one' || step === 'name'
  // Back to where the code is asked for. One made for an address goes to no other.
  const startAgain = <QuietButton title={codeTo === null ? t('Usar outro e-mail') : t('Pedir outro código')} style={{ marginTop: step === 'name' ? 14 : 0 }} enabled={!busy} onClick={() => desk.change()} />

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onDismiss()
      return true
    })
    return () => sub.remove()
  }, [onDismiss])

  // The "Outro…" field grows when something is written in it.
  const otherWidth = useRef(new Animated.Value(other.length === 0 ? 96 : 180)).current
  useEffect(() => {
    Animated.spring(otherWidth, { toValue: other.length === 0 ? 96 : 180, useNativeDriver: false, damping: 20, stiffness: 300 }).start()
  }, [other.length === 0, otherWidth]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Pressable
      onPress={() => {}}
      accessible={false}
      style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: T.bg, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}
    >
      <View style={{ flex: 1, paddingBottom: Math.max(insets.bottom, keyboard) }}>
        <OnboardingBar back={onDismiss} step={1} of={3} style={{ paddingHorizontal: 24, marginTop: 8 }} />
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          <Invitation pairing={pairing} desk={desk} top={22} />

          {/* The same pieces at every step, so a screen reader says what they turn into. */}
          <View accessibilityLiveRegion="polite" style={{ alignSelf: 'stretch' }}>
            {desk.changed ? <Text style={[body(15, 'medium'), { color: T.text, paddingTop: 22 }]}>{t('O convite mudou enquanto esta página estava aberta. Confira e confirme de novo.')}</Text> : null}
          </View>
          <View accessibilityLiveRegion="polite" style={{ alignSelf: 'stretch', paddingTop: 34 }}>
            <Text accessibilityRole="header" style={[display(30, 'black'), { color: T.text }]}>{heading[step]}</Text>
            {text[step] !== null ? <Text style={[body(15), { color: T.text2, paddingTop: 8 }]}>{text[step]}</Text> : null}
          </View>
          {/* A field is gone to only as it comes, so nobody who is typing is taken from theirs. */}
          {step === 'email' ? (
            <BigField autoFocus={desk.next === 'email'} placeholder={t('E-mail')} value={email} onValueChange={setEmail} style={{ marginTop: 18 }} capitalization="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" editable={!busy} imeAction="go" onDone={act} />
          ) : null}
          {step === 'code' ? (
            <>
              <BigField
                autoFocus={desk.next === 'code'}
                placeholder={t('Os 6 dígitos do e-mail')}
                accessibilityLabel={t('Código')}
                value={code}
                onValueChange={(v) => setCode(codeDigits(v))}
                style={{ marginTop: 18 }}
                capitalization="none"
                autoCorrect={false}
                autoComplete="one-time-code"
                keyboardType="number-pad"
                editable={!busy}
                imeAction="go"
                onDone={act}
              />
              <QuietButton title={mayResend ? t('Enviar outro código') : t('Daqui a pouco dá para pedir outro')} enabled={mayResend && !busy} style={{ marginTop: 10 }} onClick={() => void desk.resend()} />
              {codeTo === null ? startAgain : null}
            </>
          ) : null}
          {naming ? <BigField autoFocus={desk.next === 'name'} placeholder={t('Seu nome')} value={name} onValueChange={setName} style={{ marginTop: 18 }} imeAction="go" onDone={act} /> : null}

          {naming ? (
            <>
              <Text style={[body(14, 'semibold'), { color: T.text2, paddingTop: 22 }]}>
                {t('O que você faz no time?')}
                {' '}
                <Text style={{ fontWeight: '400' }}>{t('(opcional)')}</Text>
              </Text>
              <Flow spacing={8} style={{ marginTop: 10 }}>
                {roles.map((r) => (
                  <Chip
                    key={r}
                    title={r}
                    selected={role === r}
                    onClick={() => {
                      const next = role === r ? null : r
                      setRole(next)
                      if (next != null) {
                        setOther('')
                        Keyboard.dismiss()
                      }
                    }}
                  />
                ))}
                <Animated.View
                  style={{
                    width: otherWidth,
                    height: 40,
                    backgroundColor: other.length === 0 ? T.chip : T.panel,
                    borderRadius: 20,
                    borderWidth: 2,
                    borderColor: otherFocused || other.length > 0 ? T.ink : 'transparent',
                    paddingHorizontal: 14, // Compose's 16, less the border (an RN border takes room)
                    justifyContent: 'center',
                  }}
                >
                  <Field
                    value={other}
                    onValueChange={(v) => {
                      setOther(v)
                      if (v.length > 0) setRole(null)
                    }}
                    placeholder={t('Outro…')}
                    singleLine
                    numberOfLines={1}
                    textStyle={[body(14, 'semibold'), { color: T.text }]}
                    capitalization="sentences"
                    imeAction="done"
                    onDone={() => Keyboard.dismiss()}
                    onFocusChange={setOtherFocused}
                  />
                </Animated.View>
              </Flow>
              {step === 'name' ? startAgain : null}
            </>
          ) : null}

          <View accessibilityLiveRegion="assertive" style={{ alignSelf: 'stretch' }}>
            {problem !== null ? <ProblemLine text={problem} style={{ marginTop: 18 }} /> : null}
          </View>
        </ScrollView>
        <View style={{ alignSelf: 'stretch', backgroundColor: T.bg, paddingHorizontal: 24, paddingTop: 10, paddingBottom: 8, alignItems: 'center', gap: 12 }}>
          <BigButton title={title} style={{ opacity: ready ? 1 : 0.5 }} enabled={!busy && ready} busy={busy} onClick={act} />
          {desk.over ? null : <Text style={[body(13), { color: T.text3, textAlign: 'center' }]}>{t('Seu acesso é só seu. Dá pra sair e apagar seus dados quando quiser.')}</Text>}
        </View>
      </View>
    </Pressable>
  )
}

/** Why it didn't go, for the person. */
export function problemWords(p: JoinProblem): string {
  switch (p.kind) {
    case 'said':
      return p.why
    case 'wrong':
      return tp('Esse código não confere. Restam %lld tentativas.', p.left)
    case 'limited':
      return tp('Muitos pedidos por agora. Tente de novo em %lld minutos.', p.minutes)
    case 'bad-email':
      return t('Esse e-mail parece errado. Confira e tente de novo.')
    case 'no-email':
      return t('Este servidor não está enviando e-mail agora. Fale com quem te chamou.')
    case 'late':
      return t('Esse código não vale mais. Peça outro.')
    case 'no-tries':
      return t('Esse código não confere e não dá mais para tentar com ele. Peça outro.')
    case 'maybe-in':
      return t('Uma resposta se perdeu, e você pode já ter entrado. Peça outro código para o mesmo e-mail: se você já entrou, ele abre a sua conta.')
    case 'used':
      return t('Esse convite já foi usado ou passou do prazo. Peça um novo a quem te convidou.')
    case 'too-many':
      return t('Tentativas demais. Espere uns minutos e tente de novo.')
    case 'moved':
      return t('O endereço deste link leva a outro lugar, e o app não segue para lá. Peça um link com o endereço certo, ou tente em outra rede.')
    case 'no-answer':
      return t('Não consegui falar com o seu servidor. Confira a internet e tente de novo.')
  }
}

/** Who invited, to where, and what they come in as when the link says it: the dark card. */
function Invitation({ pairing, desk, top }: { pairing: Pairing; desk: JoinDesk; top: number }) {
  const T = useTheme()
  const { owner, invited, over, problem } = desk
  const by = over ? null : invited !== null ? invited.by : owner
  const joinsAs = invited?.joinsAs ?? null
  const line = by != null && by.length > 0 ? t('%@ te chamou pro time', by) : owner == null || over ? t('Convite pro time') : t('Você foi convidado pro time')
  // The invite tells only who owns it: "Tucano de Eduardo", and where it runs, smaller.
  const title = owner != null ? (owner.length === 0 ? t('Um servidor') : t('Servidor de %@', owner)) : pairing.name
  const all = [line, title, owner != null ? pairing.name : null, joinsAs].filter((x): x is string => x != null).join('. ')
  return (
    <View accessible accessibilityLabel={all} style={{ marginTop: top, alignSelf: 'stretch', backgroundColor: T.ink, borderRadius: 30, padding: 22, gap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {/* The invite tells their name and never their id, which is what picks a color: without one, the gray of someone unknown, and none that looks like theirs. */}
        {by != null && by.length > 0 ? (
          <PersonFace person={new Person({ id: '', name: by })} size={34} />
        ) : (
          <Image source={productMark} contentFit="cover" style={{ width: 34, height: 34, borderRadius: 17 }} />
        )}
        {/* Still asking the server: a placeholder's look. */}
        <Text style={[body(15), { color: alpha(T.onInk, owner == null && problem === null ? 0.35 : 0.78), flexShrink: 1 }]}>{line}</Text>
      </View>
      <View style={{ gap: 4 }}>
        {/* The address is never cut: its end says whose server it is. */}
        <Text {...(owner != null ? { numberOfLines: 2, ellipsizeMode: 'tail' } : {})} style={[display(30, 'black'), { color: T.onInk }]}>
          {title}
        </Text>
        {owner != null ? <Text style={[body(14), { color: alpha(T.onInk, 0.6) }]}>{pairing.name}</Text> : null}
        {joinsAs !== null ? <Text style={[body(15), { color: alpha(T.onInk, 0.78), paddingTop: 6 }]}>{joinsAs}</Text> : null}
      </View>
    </View>
  )
}

/** A form's refusal, under its fields: the red circle and the server's words. */
export function ProblemLine({ text, style }: { text: string; style?: import('react-native').StyleProp<import('react-native').ViewStyle> }) {
  const T = useTheme()
  return (
    <View accessible accessibilityLabel={text} style={[{ alignSelf: 'stretch', flexDirection: 'row', gap: 8 }, style]}>
      <Icon name={Icons.Error} size={20} color={T.danger} />
      <Text style={[body(15, 'medium'), { color: T.danger, flex: 1 }]}>{text}</Text>
    </View>
  )
}

/**
 * Who you are here: your name, what you do, and your picture. The owner's first time on a server
 * asks only for the first two, so the team and the agents know who they are.
 */
export function NameSheet({ onDismiss }: { onDismiss: () => void }) {
  const T = useTheme()
  const store = useStore()
  const me = store.me
  const [known] = useState(() => !store.needsName && (store.me?.name ?? '').length > 0)
  const [was] = useState(() => store.me?.about ?? '')
  const [name, setName] = useState(store.me?.name ?? '')
  const [about, setAbout] = useState(was)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Held before the next drawing: nothing is sent twice, nor typed over what is on its way.
  const holding = useRef(false)

  const save = (what: () => Promise<void>) => {
    if (holding.current) return
    holding.current = true
    setBusy(true)
    setProblem(null)
    store.launch(async () => {
      try {
        await what()
      } catch (e) {
        setProblem(e instanceof Error ? e.message : String(e))
      } finally {
        holding.current = false
        setBusy(false)
      }
    })
  }
  const pick = () =>
    save(async () => {
      const picture = await choosePicture()
      if (picture === undefined) return
      if (picture === null) setProblem(t('Não consegui usar essa foto. Tente outra.'))
      else await store.setMyPicture(picture)
    })

  return (
    <Sheet
      onDismiss={onDismiss}
      title={known ? t('Seu perfil') : t('Como te chamam?')}
      cancel={known ? t('Cancelar') : t('Agora não')}
      confirm={t('Salvar')}
      confirmEnabled={name.trim().length > 0}
      busy={busy}
      dismissable={!busy}
      onCancel={() => {
        if (!holding.current) onDismiss()
      }}
      onConfirm={() =>
        save(async () => {
          const said = about.trim()
          // Only what changed: what they do stays as it is on the server.
          await store.setMyName(name.trim(), said === was.trim() ? undefined : said)
          onDismiss()
        })
      }
    >
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24 }}>
        {known ? (
          <View style={{ alignItems: 'center', gap: 6, paddingBottom: 16 }}>
            <PersonFace person={me} size={88} alone />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <QuietButton title={me?.picture == null ? t('Escolher foto') : t('Trocar foto')} style={{ alignSelf: 'auto', paddingHorizontal: 12 }} enabled={!busy} onClick={pick} />
              {me?.picture == null ? null : <QuietButton title={t('Tirar foto')} style={{ alignSelf: 'auto', paddingHorizontal: 12 }} enabled={!busy} onClick={() => save(() => store.setMyPicture(null))} />}
            </View>
          </View>
        ) : null}
        <View style={{ alignSelf: 'stretch', backgroundColor: T.panel, borderRadius: 16 }}>
          <FormField placeholder={t('Seu nome')} value={name} editable={!busy} onChange={(v) => { if (!holding.current) setName((typed) => limited(typed, v, { max: 60, saved: me?.name ?? '' })) }} capitalization="words" singleLine />
          <View style={{ height: 1, marginLeft: 16, backgroundColor: T.border }} />
          <FormField placeholder={t('O que você faz (opcional)')} value={about} editable={!busy} onChange={(v) => { if (!holding.current) setAbout((typed) => limited(typed, v, { max: 200, saved: was })) }} capitalization="sentences" singleLine={false} />
        </View>
        <Text style={[body(13), { color: T.text3, paddingHorizontal: 16, paddingVertical: 8 }]}>
          {t('É como as pessoas e os agentes vão te chamar. "O que você faz" ajuda os agentes a saber quando perguntar pra você.')}
        </Text>
        {problem != null ? (
          <Text style={[body(15), { color: T.danger, marginTop: 12, alignSelf: 'stretch', backgroundColor: T.panel, borderRadius: 16, padding: 16 }]}>{problem}</Text>
        ) : null}
      </ScrollView>
    </Sheet>
  )
}

/** A row of a form: a field on the panel, its placeholder in the third gray. */
function FormField({
  placeholder,
  value,
  editable,
  onChange,
  capitalization,
  singleLine,
}: {
  placeholder: string
  value: string
  editable: boolean
  onChange: (v: string) => void
  capitalization: 'words' | 'sentences'
  singleLine: boolean
}) {
  const T = useTheme()
  return (
    <View style={{ alignSelf: 'stretch', minHeight: 48, paddingHorizontal: 16, paddingVertical: 12, justifyContent: 'center' }}>
      <Field
        value={value}
        editable={editable}
        onValueChange={onChange}
        placeholder={placeholder}
        placeholderColor={T.text3}
        singleLine={singleLine}
        maxLines={singleLine ? 1 : 5}
        textStyle={[body(17), { color: T.text }]}
        capitalization={capitalization}
        accessibilityLabel={placeholder}
      />
    </View>
  )
}
