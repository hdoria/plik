import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Route } from '../app/Nav';
import { useStore } from '../app/Store';
import type { Message } from '../core/Models';
import { type RoutineStep, StepsShelf, sayStep, wentWrong } from '../core/RoutineSteps';
import { Icon, Icons, PillButton } from '../ui/Design';
import { t } from '../ui/L10n';
import { body, useTheme } from '../ui/Theme';
import { When } from '../ui/When';

// The steps of one run of a routine, under its request in the conversation (RoutineSteps.swift). Closed until someone
// opens them, and only then asked of the server, which answers for what this person may read now.

export function RoutineSteps({ message }: { message: Message }) {
  const T = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ marginHorizontal: 16, marginTop: 4, alignItems: 'flex-start' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('Etapas da execução das %@', When.time(message.at))}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 }}
      >
        <Text style={[body(14, 'semibold'), { color: T.actionText }]}>{t('Etapas')}</Text>
        <Icon name={open ? Icons.ExpandLess : Icons.ExpandMore} size={18} color={T.actionText} />
      </Pressable>
      {open ? <Opened message={message} /> : null}
    </View>
  );
}

function Opened({ message }: { message: Message }) {
  const store = useStore();
  const T = useTheme();
  const [shelf] = useState(() => new StepsShelf(store, message));
  useSyncExternalStore(shelf.subscribe, shelf.getVersion);
  useEffect(() => store.showsSources(shelf), [store, shelf]);
  const { told, failed } = shelf;
  const waiting = store.phase === 'offline' ? t('Sem conexão: tentando de novo') : t('Carregando…');
  const note = failed ? t('Não consegui carregar esta parte.') : told === null ? waiting : told.empty === null ? null : t(told.empty);
  return (
    <View style={{ alignSelf: 'stretch', padding: 14, borderRadius: 14, backgroundColor: T.panel, gap: 10 }}>
      {note !== null ? (
        <Text accessibilityLiveRegion={failed ? 'assertive' : 'polite'} style={[body(14), { color: failed ? T.danger : T.text2 }]}>{note}</Text>
      ) : null}
      {failed ? <PillButton title={t('Tentar de novo')} icon={Icons.Refresh} fill={T.accentSoft} text={T.actionText} style={{ alignSelf: 'flex-start' }} onClick={() => void shelf.load()} /> : null}
      {told?.steps.map((step, i) => <Row key={i} message={message} step={step} next={told.steps[i + 1]?.at} />)}
    </View>
  );
}

function Row({ message, step, next }: { message: Message; step: RoutineStep; next: number | undefined }) {
  const store = useStore();
  const T = useTheme();
  const { title, went } = sayStep(step, t);
  const lasted = step.what === 'work' && next !== undefined ? When.duration(next - step.at) : null;
  // On one line, under what it was: beside it, the time it took left no room for the words in a large font.
  const how = [went, lasted].filter((part) => part !== null).join(' · ');
  return (
    <View style={{ gap: 6, alignItems: 'flex-start' }}>
      <View accessible style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
        <Text style={[body(13), { color: T.text3, fontVariant: ['tabular-nums'] }]}>{When.time(step.at)}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[body(14), { color: T.text }]}>{title}</Text>
          {how !== '' ? <Text style={[body(13), { color: wentWrong(step) ? T.danger : T.text2 }]}>{how}</Text> : null}
        </View>
      </View>
      {step.what === 'approval' && step.state === 'waiting' && store.serves('decideApproval') ? (
        <PillButton title={t('Abrir o pedido')} icon={Icons.VerifiedUser} fill={T.accentSoft} text={T.actionText} onClick={() => store.go(Route.Approval(message.conversationId, message.id))} />
      ) : null}
    </View>
  );
}
