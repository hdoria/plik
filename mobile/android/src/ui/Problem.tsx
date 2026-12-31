import { useEffect, useLayoutEffect, useRef } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, Icons } from './Design';
import { t } from './L10n';
import { barGone } from './Over';
import { body, useTheme } from './Theme';

/** What didn't go through, on top of the window it is in; it goes by itself or with its ×, and a double tap there is for it alone. */
export function Problem({ text, onGone }: { text: string; onGone: () => void }) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const bottom = useRef(Infinity);
  useLayoutEffect(() => () => barGone(bottom.current), []);
  useEffect(() => {
    const timer = setTimeout(onGone, 7000);
    return () => clearTimeout(timer);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View
      onLayout={({ nativeEvent: { layout } }) => { bottom.current = layout.y + layout.height; }}
      style={{ position: 'absolute', top: insets.top, left: 0, right: 0 }}
      pointerEvents="box-none"
    >
      <View
        accessibilityLiveRegion="assertive"
        style={{
          marginHorizontal: 12,
          marginVertical: 4,
          backgroundColor: T.panel,
          borderRadius: 18,
          paddingLeft: 14,
          paddingRight: 4,
          paddingVertical: 10,
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: 10,
          elevation: 8,
          shadowColor: '#000',
          shadowOpacity: 0.12,
          shadowRadius: 12,
        }}
      >
        <Icon name={Icons.Warning} size={20} color={T.danger} />
        <Text style={[body(15), { color: T.text, flex: 1 }]}>{text}</Text>
        <Pressable onPress={onGone} accessibilityLabel={t('Fechar')} style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={Icons.Close} size={16} color={T.text3} />
        </Pressable>
      </View>
    </View>
  );
}
