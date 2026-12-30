import { Pressable, Text, View } from 'react-native';
import { Route, useNav } from '../app/Nav';
import type { WaitingWiki, WaitingWikiChange } from '../core/Models';
import { Icon, Icons, IconTile } from '../ui/Design';
import { t } from '../ui/L10n';
import { body, useTheme } from '../ui/Theme';
import { When } from '../ui/When';

/**
 * The changes proposed to the wiki that wait, for whoever decides them: each opens to be read whole and decided, and the
 * ones that aren't listed are in the wiki. A touch here decides nothing. (WikiWaiting.swift)
 */
export function WikiWaitingCard({ wiki }: { wiki: WaitingWiki }) {
  const nav = useNav();
  const T = useTheme();
  return (
    <View style={{ alignSelf: 'stretch' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 6 }}>
        <IconTile icon={Icons.MenuBook} size={34} />
        <Text style={[body(15, 'bold'), { color: T.text, flex: 1 }]}>{t('Mudanças na wiki esperando você · %lld', wiki.total)}</Text>
      </View>
      {wiki.newest.map((c) => <Change key={c.id} change={c} onPress={() => nav.open(Route.WikiChange(c.id, true))} />)}
      {wiki.others > 0 ? (
        <Pressable onPress={() => nav.open(Route.WikiChanges)} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center' }}>
          <Text style={[body(15, 'semibold'), { color: T.actionText }]}>{t('Ver mais %lld na wiki', wiki.others)}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Change({ change, onPress }: { change: WaitingWikiChange; onPress: () => void }) {
  const T = useTheme();
  const titles = change.pages.length > 0 ? change.pages.join(', ') : t('Mudança');
  const pages = change.more > 0 ? t('%@ e mais %lld', titles, change.more) : titles;
  const since = change.conflict ? t('A página mudou depois') : null;
  const about = [...(change.source === null ? [] : [t('De: %@', change.source)]), When.ago(change.at)];
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[pages, ...(since === null ? [] : [since]), ...about].join('. ')}
      style={{ minHeight: 48, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[body(15, 'semibold'), { color: T.text }]}>{pages}</Text>
        {since === null ? null : <Text style={[body(13, 'semibold'), { color: T.warn }]}>{since}</Text>}
        <Text style={[body(13), { color: T.text2 }]}>{about.join(' · ')}</Text>
      </View>
      <Icon name={Icons.ChevronRight} size={18} color={T.text3} />
    </Pressable>
  );
}
