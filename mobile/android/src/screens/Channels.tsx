import { Fragment, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { isReleased, lastAnswerRemoved } from '../core/AgentForm';
import { isOn, noChoice, turn } from '../core/ChannelAgents';
import { saved, shown, type TextEdit, toSave, typed } from '../core/ChannelText';
import { plain, type Agent } from '../core/Models';
import { Refusal, useStore } from '../app/Store';
import { AgentFace } from '../ui/Components';
import { Icon, Icons } from '../ui/Design';
import { t } from '../ui/L10n';
import { Confirm, Sheet } from '../ui/Scaffolds';
import { body, useTheme } from '../ui/Theme';
import { ChannelWarning } from './ChannelWarning';
import { Spinner } from './Chat';
import { FormButton, FormColumn, FormError, FormField, FormSection, rememberHaptics } from './TeamKit';

/** A new channel: a name and who's in it. (NewChannelSheet) */
export function NewChannelSheet({ created, onDismiss }: { created: (id: string) => void; onDismiss: () => void }) {
  const store = useStore();
  const T = useTheme();
  const haptics = rememberHaptics();
  const [name, setName] = useState('');
  const [members, setMembers] = useState(noChoice);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | null>(null); // the channel, once created: a retry only sets who's in it
  const madeNow = useRef<string | null>(null);

  const create = () => {
    setBusy(true);
    setError(null);
    store.launch(async () => {
      try {
        if (madeNow.current == null) {
          madeNow.current = await store.createChannel(name.trim());
          setMade(madeNow.current);
        }
        const id = madeNow.current;
        if (id != null) {
          if (members.add.length > 0) await store.setMembers(id, [...members.add]);
          haptics.success();
          setBusy(false);
          onDismiss();
          created(id);
        }
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        setError(madeNow.current == null ? e.why : t('O canal foi criado, mas não consegui pôr quem participa. %@', e.why));
      }
      setBusy(false);
    });
  };

  return (
    <Sheet
      onDismiss={onDismiss}
      title={t('Novo canal')}
      onCancel={() => { if (!busy) onDismiss(); }}
      confirm={t('Criar')}
      confirmEnabled={name.trim().length > 0}
      busy={busy}
      onConfirm={create}
      dismissable={!busy}
    >
      <FormColumn>
        <FormSection footer={t('Um lugar pra um assunto, com quem do time trabalha nele.')}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={[body(20, 'bold'), { color: T.text3 }]}>#</Text>
            <FormField
              value={name}
              onValueChange={setName}
              placeholder={t('nome-do-canal')}
              style={body(20)}
              capitalization="none"
              autoCorrect={false}
              enabled={made == null}
              modifier={{ flex: 1 }}
            />
          </View>
        </FormSection>
        <MemberPicker has={(a) => isOn(members, a, false)} onTurn={(a, on) => setMembers((c) => turn(c, a, on, false))} />
        {error != null ? <FormError text={error} /> : null}
      </FormColumn>
    </Sheet>
  );
}

/** Who's in a channel: the team, each with a toggle. (MemberPicker) */
export function MemberPicker({ has, onTurn, warning }: { warning?: { agent: string; channel: string }; has: (agentId: string) => boolean; onTurn: (agentId: string, on: boolean) => void }) {
  const store = useStore();
  const T = useTheme();
  const haptics = rememberHaptics();
  // One in test isn't offered: the server would leave it out, and say nothing.
  const team = store.agents.filter(isReleased);
  if (team.length === 0) return null;
  return (
    <FormSection header={t('Quem participa')}>
      {team.map((a) => {
        const on = has(a.id);
        return (
          <Fragment key={a.id}>
            <Pressable
              onPress={() => {
                haptics.selection();
                onTurn(a.id, !on);
              }}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on, selected: on }}
              style={{ alignSelf: 'stretch', minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12 }}
            >
              <AgentFace agent={a} size={34} />
              <View style={{ flex: 1, paddingVertical: 8, gap: 1 }}>
                <Text style={[body(16, 'medium'), { color: T.text }]}>{a.name}</Text>
                <Text numberOfLines={1} ellipsizeMode="tail" style={[body(12), { color: T.text3 }]}>{a.role}</Text>
              </View>
              <Icon name={on ? Icons.CheckCircle : Icons.RadioButtonUnchecked} size={24} color={on ? T.accent : T.text3} />
            </Pressable>
            {warning?.agent === a.id ? <ChannelWarning name={warning.channel} /> : null}
          </Fragment>
        );
      })}
    </FormSection>
  );
}

/** A channel's settings: its name, its topic, who's in it; deleting it. (ChannelSettings) */
export function ChannelSettings({ id, onDismiss }: { id: string; onDismiss: () => void }) {
  const store = useStore();
  const T = useTheme();
  const [nameEdit, setName] = useState<TextEdit>(null); // over the name and the topic it has now
  const [topicEdit, setTopic] = useState<TextEdit>(null);
  const [turned, setTurned] = useState(noChoice); // of its agents, over whoever is in it now
  const now = store.conversation(id);
  const [nameNow, topicNow, members] = [now?.name ?? '', now?.topic ?? '', now?.members ?? []];
  const [lastName, setLastName] = useState(nameNow); // still said once someone else deletes it
  if (now && lastName !== nameNow) setLastName(nameNow);
  const name = shown(nameEdit, nameNow);
  const removed = now && lastAnswerRemoved(store, now, turned);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = () => {
    const c = store.conversation(id);
    if (c == null) return;
    setBusy(true);
    store.launch(async () => {
      try {
        const newName = toSave(nameEdit, c.name);
        if (newName !== null) {
          await store.renameChannel(id, newName);
          setName((e) => saved(e, newName));
        }
        const newTopic = toSave(topicEdit, c.topic ?? '');
        if (newTopic !== null) {
          await store.setTopic(id, newTopic);
          setTopic((e) => saved(e, newTopic));
        }
        await store.changeAgents(id, turned);
        setBusy(false);
        onDismiss();
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        setBusy(false);
        setError(e.why);
      }
    });
  };

  return (
    <>
      <Sheet
        onDismiss={onDismiss}
        title={t('Canal')}
        onCancel={() => { if (!busy) onDismiss(); }}
        confirm={t('Salvar')}
        confirmEnabled={name.trim().length > 0}
        busy={busy}
        onConfirm={save}
      >
        <FormColumn>
          <FormSection header={t('Nome')}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Text style={[body(16), { color: T.text3 }]}>#</Text>
              <FormField value={name} onValueChange={(text) => setName((e) => typed(e, text, nameNow))} placeholder={t('nome')} capitalization="none" autoCorrect={false} modifier={{ flex: 1 }} />
            </View>
          </FormSection>
          <FormSection header={t('Assunto')}>
            <FormField
              value={shown(topicEdit, topicNow)}
              onValueChange={(text) => setTopic((e) => typed(e, text, topicNow))}
              placeholder={t('Do que se fala aqui')}
              singleLine={false}
              maxLines={4}
            />
          </FormSection>
          <MemberPicker
            has={(a) => isOn(turned, a, members.includes(a))}
            onTurn={(a, on) => setTurned((c) => turn(c, a, on, members.includes(a)))}
            warning={removed ? { agent: removed, channel: toSave(nameEdit, nameNow) || nameNow } : undefined}
          />
          {error != null ? <FormError text={error} /> : null}
          <FormSection footer={t('Apaga as mensagens e as rotinas que postam nele. Não dá pra desfazer.')}>
            <FormButton title={t('Apagar canal')} destructive onClick={() => setDeleting(true)} />
          </FormSection>
        </FormColumn>
      </Sheet>
      {deleting ? (
        <Confirm
          title={t('Apagar #%@?', now?.name ?? lastName)}
          action={t('Apagar')}
          destructive
          onDismiss={() => setDeleting(false)}
          onConfirm={() => {
            store.launch(async () => {
              try {
                await store.deleteConversation(id);
                onDismiss();
              } catch (e) {
                if (!(e instanceof Refusal)) throw e;
                setError(e.why);
              }
            });
          }}
        />
      ) : null}
    </>
  );
}

/** Talking to someone new: pick from the team. (NewConversationSheet) */
export function NewConversationSheet({ opened, onDismiss }: { opened: (id: string) => void; onDismiss: () => void }) {
  const store = useStore();
  const T = useTheme();
  const [opening, setOpening] = useState<string | null>(null); // the agent whose DM is opening: one tap, one DM
  const openingNow = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = (a: Agent) => {
    if (openingNow.current != null) return;
    openingNow.current = a.id;
    setOpening(a.id);
    setError(null);
    const known = store.conversations.find((c) => !c.isChannel && c.name === a.id);
    if (known != null) {
      openingNow.current = null;
      setOpening(null);
      onDismiss();
      opened(known.id);
      return;
    }
    store.launch(async () => {
      try {
        const c = plain(await store.request('openDm', { agentId: a.id }));
        if (c == null) throw new Refusal(t('Resposta vazia do servidor.'));
        openingNow.current = null;
        setOpening(null);
        onDismiss();
        opened(c);
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        openingNow.current = null;
        setOpening(null);
        setError(t('Não consegui abrir a conversa com %@. %@', a.name, e.why));
      }
    });
  };

  return (
    <Sheet onDismiss={onDismiss} title={t('Conversar com')}>
      <ScrollView style={{ flex: 1, alignSelf: 'stretch' }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 32, gap: 18 }}>
        {error != null ? <FormError text={error} /> : null}
        <FormSection>
          {store.team.map((a) => (
            <Pressable
              key={a.id}
              onPress={() => open(a)}
              disabled={opening != null}
              accessibilityRole="button"
              style={{ alignSelf: 'stretch', minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12 }}
            >
              <AgentFace agent={a} size={40} working={store.isWorking(a.id)} />
              <View style={{ flex: 1, paddingVertical: 8, gap: 1 }}>
                <Text style={[body(17, 'semibold'), { color: T.text }]}>{a.name}</Text>
                <Text numberOfLines={1} ellipsizeMode="tail" style={[body(12), { color: T.text3 }]}>{a.role}</Text>
              </View>
              {opening === a.id ? <Spinner size={18} color={T.text3} /> : null}
            </Pressable>
          ))}
        </FormSection>
      </ScrollView>
    </Sheet>
  );
}
