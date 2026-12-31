import { ScrollView, View } from 'react-native';
import { useNav } from '../app/Nav';
import { useStore } from '../app/Store';
import { card } from '../ui/Design';
import { t } from '../ui/L10n';
import { Screen } from '../ui/Scaffolds';
import { useTheme } from '../ui/Theme';
import { Proposal } from './Proposals';

/** What agents propose and waits for a yes, then how the others this phone has seen ended, the newest first (Screens.swift). */
export function ApprovalsScreen() {
  const store = useStore();
  const nav = useNav();
  const T = useTheme();
  const proposals = [...store.proposals(), ...store.endedProposals()];
  const among = proposals.map((r) => r.standsAs(store.paused)).join();
  return (
    <Screen title={t('Aprovações')} onBack={() => nav.back()}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 12, gap: 14 }}>
        {proposals.map((r) => (
          <View key={'m' + r.id} style={[{ alignSelf: 'stretch' }, card(T)]}>
            <Proposal reply={r} among={among} />
          </View>
        ))}
        <View style={{ height: 24 }} />
      </ScrollView>
    </Screen>
  );
}
