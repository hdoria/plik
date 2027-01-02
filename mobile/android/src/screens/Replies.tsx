import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { Route } from '../app/Nav';
import { Refusal, useLive, useStore, type Store } from '../app/Store';
import type { Message } from '../core/Models';
import type { AgentReply, Out, Spent } from '../core/Replies';
import { stepsOf } from '../core/RoutineSteps';
import { AgentFace } from '../ui/Components';
import { Field, Icon, Icons, PillButton, WorkingDots } from '../ui/Design';
import { t } from '../ui/L10n';
import { Sheet, useKeyboardHeight } from '../ui/Scaffolds';
import { useStanding, useStops } from '../ui/Standing';
import { body, useTheme } from '../ui/Theme';
import { ArtifactStrip } from './Artifacts';
import { RoutineSteps } from './RoutineSteps';
import { TalkText } from './TalkText';

// The replies this person asked for (Replies.swift): what is being written, with Stop, at the end of
// the messages; what failed, was stopped or was cut short, with another go, over the field. Which of
// them shows, and what each one takes, is ReplyBook's to say (core/Replies.ts).

/** What the server takes of a direction (src/shared/agents.ts AGENT_LIMITS.retryNote). */
const NOTE_LIMIT = 1000;

function nameOf(store: Store, reply: AgentReply): string {
  return store.agent(reply.agentId)?.name ?? t('O agente');
}

function goingText(store: Store, reply: AgentReply): string {
  if (reply.choosing) return t('Escolhendo quem responde…');
  if (reply.considering) return t('%@ está vendo se responde…', nameOf(store, reply));
  if (reply.status === 'pending') return t('%@ vai responder em instantes: está na fila.', nameOf(store, reply));
  return t('%@ está trabalhando…', nameOf(store, reply));
}

/** Who didn't answer: the agent, or the AI while it chose one. */
const whoOf = (store: Store, reply: AgentReply): string => (reply.choosing ? t('A IA que escolhe quem responde') : nameOf(store, reply));

function spentText(spent: Spent, name: string): string {
  if (spent === 'agent') return t('%@ não respondeu: o limite de IA dele no mês não tem mais espaço para isso.', name);
  if (spent === 'person') return t('%@ não respondeu: o seu limite de IA no mês não tem mais espaço para isso.', name);
  return t('%@ não respondeu: o limite de IA deste mês não tem mais espaço para isso.', name);
}

/** The page's words (LeadOut.tsx), to whoever chooses who answers in the channel and not to who asked. */
function outText(out: Out, name: string): string {
  switch (out) {
    case 'not-configured': return t('%@ não conseguiu responder: este servidor não tem serviço de IA.', name);
    case 'rejected': return t('%@ não conseguiu responder: o serviço de IA recusou o pedido. Peça para quem cuida do servidor verificar.', name);
    case 'provider-unavailable': return t('%@ não conseguiu responder: o provedor de IA não está conectado ou a chave precisa de atenção. Peça a um administrador para conferir.', name);
    case 'signed-out': return t('%@ não respondeu: a assinatura que usa precisa que alguém entre de novo.', name);
    case 'plan-limit': return t('%@ não respondeu: a assinatura que usa chegou ao limite do plano.', name);
    case 'program-missing': return t('%@ não respondeu: o programa da assinatura que usa não consegue rodar neste servidor.', name);
    case 'account-managed': return t('%@ não respondeu: o workspace da assinatura que usa impõe configurações próprias, e por isso ela não pode ser usada aqui.', name);
    case 'account-private': return t('%@ não respondeu a alguém daqui: a assinatura que usa não atende todo mundo.', name);
    case 'model-unavailable': return t('%@ não conseguiu responder: o modelo escolhido para esta rotina não está disponível agora.', name);
    default: return spentText(out, name);
  }
}

function endedText(store: Store, reply: AgentReply, over: boolean): string {
  if (reply.refusal === 'routine') return t('A resposta de %@ foi cancelada porque a rotina mudou, foi desligada ou foi apagada.', nameOf(store, reply));
  if (reply.refusal === 'access') return t('A resposta de %@ foi cancelada porque o acesso ou as informações consultadas mudaram.', nameOf(store, reply));
  if (reply.attempt === 'continue') return t('A resposta de %@ ficou incompleta.', nameOf(store, reply));
  if (reply.status === 'cancelled') return reply.choosing ? t('Você interrompeu a escolha de quem responde.') : t('Você interrompeu a resposta de %@.', nameOf(store, reply));
  if (reply.spent !== null) return spentText(reply.spent, whoOf(store, reply));
  if (reply.choosing && reply.lasting) return t('%@ não conseguiu responder.', whoOf(store, reply));
  if (reply.choosing && over) return t('Não deu para escolher quem responde. Marque um agente com @.');
  return reply.choosing ? t('Não deu para escolher quem responde. Marque um agente com @ ou tente de novo.') : t('%@ não conseguiu responder.', nameOf(store, reply));
}

/** The words so far: only this redraws as they arrive. */
function Words({ reply }: { reply: AgentReply }) {
  const store = useStore();
  const T = useTheme();
  const text = useLive(store.live(reply));
  return text.trim().length > 0 ? <TalkText text={text} size={16} boxes={T.panel} /> : null;
}

const stepLabel = (kind: string | undefined): string => {
  switch (kind) {
    case 'wiki': return t('Lendo a wiki');
    case 'file': return t('Escrevendo o arquivo');
    case 'computer': return t('Executando código');
    case 'documents': return t('Lendo documentos');
    case 'memories': return t('Consultando memórias');
    case 'search': return t('Pesquisando na web');
    case 'web': return t('Lendo uma página');
    case 'threads': return t('Lendo threads anteriores');
    case 'skills': return t('Lendo uma skill');
    case 'service': return t('Usando um serviço conectado');
    default: return t('Pensando…');
  }
};

function progress(reply: AgentReply): string {
  if (reply.status === 'pending') return t('Na fila');
  if (reply.status === 'done') return t('Concluído');
  if (reply.status === 'cancelled' || reply.reason === 'interrupted') return t('Interrompido');
  if (!reply.going) return t('Não terminou');
  if (reply.draft) return t('Escrevendo…');
  return stepLabel(reply.work?.current);
}

function elapsed(from: number, to: number): string {
  const seconds = Math.max(0, Math.floor((to - from) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function Direction({ reply }: { reply: AgentReply }) {
  const store = useStore();
  const T = useTheme();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!reply.canSteer || !reply.going) return null;
  return (
    <View style={{ gap: 8 }}>
      <PillButton title={t('Orientar')} icon={Icons.Forum} fill={T.chip} text={T.text} onClick={() => setOpen(!open)} />
      {open ? <>
        <Field value={note} onValueChange={setNote} accessibilityLabel={t('Orientação para a resposta')} maxLength={NOTE_LIMIT} textStyle={body(16)} minLines={2} maxLines={5} capitalization="sentences" editable={!busy} />
        <PillButton title={t('Enviar')} icon={Icons.Forum} fill={T.accentSoft} text={T.actionText} enabled={!busy && !!note.trim()} onClick={() => {
          setBusy(true);
          store.launch(async () => {
            if (await store.directReply(reply, note.trim())) {
              setNote('');
              setOpen(false);
            }
            setBusy(false);
          });
        }} />
      </> : null}
    </View>
  );
}

function WorkCard({ crew, now, stop, stopping, inChannel }: {
  crew: AgentReply[]; now: number; stop?: (r: AgentReply) => void; stopping?: ReadonlySet<string>; inChannel?: boolean;
}) {
  const store = useStore();
  const T = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ marginHorizontal: 16, marginTop: 12, padding: 14, borderRadius: 14, backgroundColor: T.panel, gap: 10 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={[body(16, 'bold'), { color: T.text, flex: 1 }]}>{t('Trabalho')}</Text>
        <Text style={[body(14), { color: T.actionText }]}>{open ? t('Recolher') : t('Ver etapas')}</Text>
      </Pressable>
      {crew.map((reply) => {
        const work = reply.work;
        if (!work) return null;
        const root = inChannel ? reply.threadId : null;
        const end = work.end ?? now;
        const files = open && reply.answerId ? store.artifactsOf(reply.answerId) : [];
        return (
          <View key={reply.id} style={{ gap: 8 }}>
            {work.requestText ? <Text style={[body(15, 'semibold'), { color: T.text }]}>{work.requestText}</Text> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <AgentFace agent={store.agent(reply.agentId)} size={24} working={reply.going} />
              <Text style={[body(15), { color: T.text, flex: 1 }]}>{nameOf(store, reply)} · {progress(reply)} · {elapsed(work.start, end)}</Text>
              {reply.going && stop && store.serves('cancelAgentReply') ? <PillButton title={t('Parar')} label={t('Parar a resposta de %@', nameOf(store, reply))} icon={Icons.Stop} fill={T.chip} text={T.text} enabled={!stopping?.has(reply.id)} onClick={() => stop(reply)} /> : null}
            </View>
            <Direction reply={reply} />
            {root ? <PillButton title={t('Abrir a thread')} icon={Icons.Forum} fill={T.accentSoft} text={T.actionText} onClick={() => store.go(Route.Thread(reply.conversationId, root))} /> : null}
            {reply.going && !root ? <Words reply={reply} /> : null}
            {open ? work.stages.map((stage, i) => (
              <Text key={i} style={[body(14), { color: T.text2 }]}>{stage.kinds.map(stepLabel).join(' · ') || stepLabel(undefined)} · {elapsed(stage.at, work.stages[i + 1]?.at ?? end)}</Text>
            )) : null}
            {files.length ? <ArtifactStrip artifacts={files} /> : null}
          </View>
        );
      })}
    </View>
  );
}

export function FinishedWork({ message, threadRootId }: { message: Message; threadRootId: string | null }) {
  const store = useStore();
  // Of a routine's run, everyone who reads it has the steps, and that is the run's only card.
  if (stepsOf(store, message) !== undefined) return <RoutineSteps key={message.id} message={message} />;
  const crew = store.replyWork(message.conversationId, message.id);
  const batch = crew[0]?.work?.batch;
  const covered = threadRootId === null || crew.every((r) => r.threadId === threadRootId);
  if (batch && covered && store.replyWork(message.conversationId, message.id, batch, threadRootId).some((r) => r.going)) return null;
  return !message.deleted && crew.length && crew.every((r) => !r.going && r.work?.end != null) ? <WorkCard crew={crew} now={0} /> : null;
}

/** What is waiting or being written, each with its Stop. */
export function GoingReplies({ conversationId, threadRootId }: { conversationId: string; threadRootId: string | null }) {
  const store = useStore();
  const T = useTheme();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const inChannel = threadRootId == null && store.conversation(conversationId)?.isChannel === true;
  const going = store.goingReplies(conversationId, threadRootId);
  const takes = useStops(going.map((r) => r.id).join());
  const stop = (reply: AgentReply) => {
    if (!takes(reply.id)) return;
    setStopping((now) => new Set(now).add(reply.id));
    store.launch(async () => {
      await store.stopReply(reply);
      setStopping((now) => new Set([...now].filter((id) => id !== reply.id)));
    });
  };
  const [now, setNow] = useState(Date.now);
  const ticking = going.some((r) => r.work !== null);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  const shown = new Set<string>();
  return going.map((reply) => {
    if (reply.work && now >= reply.work.showAt) {
      const key = reply.work.batch ?? reply.requestId;
      if (shown.has(key)) return null;
      shown.add(key);
      return <WorkCard key={key} crew={store.replyWork(conversationId, reply.requestId, reply.work.batch, threadRootId)} now={now} stop={stop} stopping={stopping} inChannel={inChannel} />;
    }
    const { threadId } = reply;
    return (
      <View key={reply.id} style={{ paddingHorizontal: 16, paddingTop: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        {reply.choosing ? null : <AgentFace agent={store.agent(reply.agentId)} size={32} working />}
        <View style={{ flex: 1, gap: 8 }}>
          <View style={{ minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <WorkingDots />
            <Text style={[body(15), { color: T.text2, flexShrink: 1 }]}>{goingText(store, reply)}</Text>
          </View>
          <Direction reply={reply} />
          {/* In a channel, an answer that goes to a thread is read there. */}
          {inChannel && threadId != null ? null : <Words reply={reply} />}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {store.serves('cancelAgentReply') ? (
              <PillButton title={t('Parar')} label={reply.choosing ? t('Parar a escolha de quem responde') : t('Parar a resposta de %@', nameOf(store, reply))} icon={Icons.Stop} fill={T.chip} text={T.text} enabled={!stopping.has(reply.id)} onClick={() => stop(reply)} />
            ) : null}
            {inChannel && threadId != null ? (
              <PillButton title={t('Abrir a thread')} icon={Icons.Forum} fill={T.accentSoft} text={T.actionText} onClick={() => store.go(Route.Thread(conversationId, threadId))} />
            ) : null}
          </View>
        </View>
      </View>
    );
  });
}

/** Under a routine's request: its run found nothing new, and no answer will come. */
export function NoNews({ message }: { message: Message }) {
  const T = useTheme();
  return message.noNews ? <Text style={[body(13), { color: T.text3 }]}>{t('Sem novidade.')}</Text> : null;
}

/** The ✕ of a line over the field. */
function Dismiss({ onPress }: { onPress: () => void }) {
  const T = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t('Dispensar')}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <Icon name={Icons.Close} size={18} color={T.text3} />
    </Pressable>
  );
}

const overField = { marginHorizontal: 12, marginBottom: 8, paddingLeft: 14, paddingVertical: 6, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 8 } as const;

/** Why messages that mention no one go unanswered in this channel, and where that is chosen. These apps don't choose it yet: the page does. */
function LeadOut({ out, name, keyboard, onDismiss }: { out: Out; name: string; keyboard: number; onDismiss: () => void }) {
  const T = useTheme();
  const { height } = useWindowDimensions();
  return (
    <View style={[overField, { backgroundColor: T.panel }]}>
      {/* With larger letters it scrolls: the field and the last messages stay on screen. */}
      <ScrollView style={{ flex: 1, maxHeight: Math.max(0, (height - keyboard) / 3) }} keyboardShouldPersistTaps="handled">
        <Text accessibilityLiveRegion="polite" style={[body(14), { color: T.text2 }]}>
          {`${outText(out, name)} ${t('Ninguém é avisado quando isso acontece com uma mensagem sem @. Quem responde a essas mensagens se escolhe nas configurações do canal, pelo navegador.')}`}
        </Text>
      </ScrollView>
      <Dismiss onPress={onDismiss} />
    </View>
  );
}

/** What ended without a whole answer, each with another go when there is one, or put away for now. */
export function ReplyAttempts({ conversationId, threadRootId }: { conversationId: string; threadRootId: string | null }) {
  const store = useStore();
  const T = useTheme();
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const [trying, setTrying] = useState<AgentReply | null>(null);
  // Heard from here, which is there before the line: it often comes with the keyboard already up.
  const keyboard = useKeyboardHeight();
  const over = store.replyOver(conversationId, threadRootId);
  const ended = [...store.replyAttempts(conversationId, threadRootId), ...(over != null ? [over] : [])].filter((r) => !away.has(r.id));
  // Put away, it comes back only for another reason or another agent: each message left out for the same one is another reply.
  const [shut, setShut] = useState('');
  const left = store.leadOut(conversationId, threadRootId);
  const about = left?.out != null ? `${left.agentId} ${left.out}` : '';
  const out = about === shut ? null : left;
  // With one gone another takes its place at once, and a second quick tap would put it away unread.
  const takes = useStanding([...ended.map((r) => r.id), ...(out !== null ? [about] : [])].join());
  return (
    <>
      {ended.map((reply) => (
        <View key={reply.id} style={[overField, { backgroundColor: T.panel }]}>
          <Text style={[body(14), { color: T.text2, flex: 1 }]}>{endedText(store, reply, reply === over)}</Text>
          {reply !== over ? (
            <PillButton
              title={reply.attempt === 'continue' ? t('Continuar') : t('Tentar de novo')}
              icon={reply.attempt === 'continue' ? Icons.PlayArrow : Icons.Refresh}
              fill={T.accentSoft}
              text={T.actionText}
              onClick={() => setTrying(reply)}
            />
          ) : null}
          <Dismiss onPress={() => { if (takes()) setAway((now) => new Set(now).add(reply.id)); }} />
        </View>
      ))}
      {out?.out != null ? <LeadOut key={about} out={out.out} name={whoOf(store, out)} keyboard={keyboard} onDismiss={() => { if (takes()) setShut(about); }} /> : null}
      {trying != null ? <AttemptSheet key={trying.id} reply={trying} onDismiss={() => setTrying(null)} /> : null}
    </>
  );
}

/** Asking again, with a direction when it starts over, and what this go can and can't use. */
function AttemptSheet({ reply, onDismiss }: { reply: AgentReply; onDismiss: () => void }) {
  const store = useStore();
  const T = useTheme();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const goesOn = reply.attempt === 'continue';
  // Not while this one is on its way: the news of it comes before its answer.
  const gone = !busy && store.attemptGone(reply);
  const said = gone ? t('Esta resposta já foi repetida ou não aceita outra tentativa.') : problem;
  const label = reply.choosing ? t('Orientação para quem responder (opcional)') : t('Orientação para %@ (opcional)', nameOf(store, reply));
  const send = () => {
    setBusy(true);
    setProblem(null);
    store.launch(async () => {
      try {
        await store.attemptReply(reply, note);
        onDismiss();
      } catch (e) {
        setBusy(false);
        if (!(e instanceof Refusal)) throw e;
        setProblem(e.why);
      }
    });
  };
  return (
    <Sheet title={goesOn ? t('Continuar') : t('Tentar de novo')} confirm={goesOn ? t('Continuar') : t('Tentar de novo')} confirmEnabled={!gone} busy={busy} dismissable={!busy} onConfirm={send} onCancel={() => { if (!busy) onDismiss(); }} onDismiss={onDismiss}>
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: 20, gap: 12 }} keyboardShouldPersistTaps="handled">
        {goesOn ? null : (
          <>
            <Text style={[body(15, 'semibold'), { color: T.text }]}>{label}</Text>
            <View style={{ alignSelf: 'stretch', backgroundColor: T.panel, borderRadius: 14, borderWidth: 1, borderColor: T.border, padding: 11 }}>
              <Field value={note} onValueChange={setNote} accessibilityLabel={label} placeholder={t('O que deve ser diferente nesta tentativa?')} maxLength={NOTE_LIMIT} textStyle={body(16)} minLines={3} maxLines={8} capitalization="sentences" autoFocus editable={!busy} style={{ alignSelf: 'stretch' }} />
            </View>
          </>
        )}
        <Text style={[body(13), { color: T.text2 }]}>
          {t('O serviço de IA recebe o texto da conversa e as novas orientações. Todos aqui podem ler a resposta. Esta tentativa não usa ferramentas, documentos nem anexos. Ela só lê a wiki se uma página que a resposta usava foi editada nesse meio tempo.')}
        </Text>
        {said != null ? <Text accessibilityLiveRegion="polite" style={[body(13), { color: T.danger }]}>{said}</Text> : null}
      </ScrollView>
    </Sheet>
  );
}
