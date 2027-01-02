import { useEffect, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { useStore } from '../app/Store';
import type { Routine } from '../core/Models';
import type { RoutineChoice } from '../core/RoutineForm';
import { SourcesShelf, saySources } from '../core/RoutineSources';
import { L10n, t } from '../ui/L10n';
import { body, useTheme } from '../ui/Theme';
import { WholeTitle } from '../ui/Scaffolds';
import { RoutineWebhook, useRoutineWebhook } from './RoutineWebhook';
import { FormColumn, FormSection, FormSheet, SmallButton } from './TeamKit';

/** What a routine can look up by itself (RoutineSources.swift), read while it's on screen. `choice`: what is picked in its form. */
export function RoutineSources({ routine, choice = null }: { routine: Routine; choice?: RoutineChoice | null }) {
  const store = useStore();
  const T = useTheme();
  const [shelf] = useState(() => new SourcesShelf(store, routine));
  useSyncExternalStore(shelf.subscribe, shelf.getVersion);
  useEffect(() => store.showsSources(shelf), [store, shelf]);
  if (!store.servesSources) return null;
  const shown = shelf.shown(choice);
  const failed = shown.kind === 'failed';
  const words = {
    unsaved: t('Salve para ver o que a rotina pode consultar com essa escolha.'),
    failed: t('Não consegui carregar esta parte.'),
    waiting: store.phase === 'offline' ? t('Sem conexão: tentando de novo') : t('Carregando…'),
  };
  const said = shown.kind === 'sources' ? saySources(shown.sources, shelf.shared, t, L10n.isEnglish ? 'en' : 'pt') : { text: words[shown.kind], note: null };
  return (
    <FormSection header={t('Fontes')}>
      <View style={{ paddingVertical: 12, gap: 8, alignItems: 'flex-start' }}>
        {/* The same one from the wait to the answer: that's what makes TalkBack say the answer. */}
        <Text accessibilityLiveRegion={failed ? 'assertive' : 'polite'} style={[body(15), { color: failed ? T.danger : shown.kind === 'sources' ? T.text : T.text2 }]}>
          {said.text}
          {said.note !== null ? <Text style={[body(13), { color: T.text2 }]}>{`\n${said.note}`}</Text> : null}
        </Text>
        {failed ? <SmallButton title={t('Tentar de novo')} onClick={() => void shelf.load()} /> : null}
      </View>
    </FormSection>
  );
}

/** For whoever sees a routine and can't change it: what it can look up and any webhook deliveries they can read. */
export function RoutineSourcesSheet({ routine, onDismiss }: { routine: Routine; onDismiss: () => void }) {
  const webhook = useRoutineWebhook(routine);
  return (
    <FormSheet onDismiss={onDismiss} title={routine.name} titleScrolls dirty={false} webhook={webhook}>
      <FormColumn>
        <WholeTitle />
        <RoutineSources routine={routine} />
        <RoutineWebhook desk={webhook} />
      </FormColumn>
    </FormSheet>
  );
}
