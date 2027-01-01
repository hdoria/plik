import { useEffect } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useNav } from '../app/Nav';
import { useStore } from '../app/Store';
import { askedWith } from '../core/Replies';
import { card } from '../ui/Design';
import { t } from '../ui/L10n';
import { Screen } from '../ui/Scaffolds';
import { body, useTheme } from '../ui/Theme';
import { Proposal } from './Proposals';

/**
 * What agents propose and waits for a yes, then how the others this phone has seen ended, the newest first (Screens.swift).
 * With `only`, what was asked for with that message: a tap there never leads to another one's card.
 */
export function ApprovalsScreen({ only }: { only?: { readonly conversationId: string; readonly requestId: string } }) {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const proposals = askedWith(only?.requestId, [...store.proposals(), ...store.endedProposals()]);
  const among = proposals.map((r) => r.standsAs(store.paused)).join();
  // Its conversation left the screen under this one, so nothing else reads it when the line comes back.
  const conversationId = only?.conversationId;
  const live = store.isLive;
  useEffect(() => {
    if (conversationId !== undefined && live) void store.refreshReplies(conversationId);
  }, [store, conversationId, live]);
  return (
    <Screen title={t('Aprovações')} onBack={() => nav.back()}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 12, gap: 14 }}>
        {proposals.map((r) => (
          <View key={'m' + r.id} style={[{ alignSelf: 'stretch' }, card(T)]}>
            <Proposal reply={r} among={among} />
          </View>
        ))}
        {conversationId !== undefined && proposals.length === 0 && store.knowsProposals(conversationId) ? (
          <Text style={[body(15), { color: T.text2 }]}>{t('Este pedido não espera mais a sua decisão.')}</Text>
        ) : null}
        <View style={{ height: 24 }} />
      </ScrollView>
    </Screen>
  );
}
