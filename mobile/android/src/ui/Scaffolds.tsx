import { createContext, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Dimensions,
  Easing,
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { alpha, body, useTheme, type Color } from './Theme';
import { Icon, Icons, type IconName } from './Design';
import { t } from './L10n';
import { Over, useSettled } from './Over';
import { Problem } from './Problem';

// How screens are framed, the iPhone's way: a pushed screen has a bar on top with back and its
// title in the middle (the system back gesture also goes back); a sheet rises from the bottom with
// Cancelar on the left and its action on the right; a question is a small dialog.

/** The bar on top of a pushed screen: back, the title (or a header of its own), actions on the right. */
export function TopBar({
  title = '',
  onBack,
  background,
  center,
  actions,
}: {
  title?: string;
  onBack: (() => void) | null | undefined;
  background?: Color;
  center?: ReactNode;
  actions?: ReactNode;
}) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const back = t('Voltar');
  const hasCenter = center != null && center !== false;
  return (
    <View style={{ alignSelf: 'stretch', backgroundColor: background ?? T.bg, paddingTop: insets.top }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 8 }}>
        {onBack != null ? (
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel={back}
            android_ripple={{ color: alpha(T.text, 0.12), borderless: false }}
            style={{ width: 44, height: 44, borderRadius: 22, overflow: 'hidden', backgroundColor: alpha(T.panel, 0.9), alignItems: 'center', justifyContent: 'center' }}
          >
            <Icon name={Icons.AutoMirrored.Rounded.ArrowBack} size={22} color={T.text} />
          </Pressable>
        ) : (
          <View style={{ width: 8 }} />
        )}
        <View style={{ flex: 1, paddingHorizontal: 8, alignItems: hasCenter ? 'flex-start' : 'center', justifyContent: 'center' }}>
          {hasCenter ? center : title.length > 0 ? (
            <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="tail" style={[body(17, 'bold'), { color: T.text }]}>
              {title}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>{actions}</View>
        {onBack != null && !hasCenter ? <View style={{ width: 4 }} /> : null}
      </View>
    </View>
  );
}

/** A pushed screen: the bar on top, the paper, the content under it. */
export function Screen({
  title,
  onBack,
  actions,
  children,
  style,
}: {
  title: string;
  onBack: (() => void) | null | undefined;
  actions?: ReactNode;
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const T = useTheme();
  return (
    <View style={[{ flex: 1, backgroundColor: T.bg }, style]}>
      <TopBar title={title} onBack={onBack} actions={actions} />
      {children}
    </View>
  );
}

/** An action in a bar: a word in the orange ("Salvar"), or a spinner while it runs. */
export function BarAction({
  title,
  enabled = true,
  busy = false,
  doing,
  color,
  onClick,
  testID,
}: {
  title: string;
  enabled?: boolean;
  busy?: boolean;
  /** What the spinner says to who can't see it. */
  doing?: string;
  color?: Color;
  onClick: () => void;
  testID?: string;
}) {
  const T = useTheme();
  const c = color ?? T.actionText;
  if (busy) {
    return <ActivityIndicator accessibilityLabel={doing} size="small" color={c} style={{ marginHorizontal: 14, width: 20, height: 20 }} />;
  }
  // Material's TextButton, with 44 of height for the finger: 12 to the sides, a ripple.
  return (
    <Pressable
      onPress={onClick}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      testID={testID}
      android_ripple={{ color: alpha(c, 0.12) }}
      style={{ minWidth: 58, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 22, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={[body(16, 'semibold'), { color: enabled ? c : T.text3 }]}>{title}</Text>
    </Pressable>
  );
}

/**
 * How much of the bottom of the screen the keyboard covers while it's up: what a screen or a sheet
 * pads its bottom with (Compose's imePadding / WindowInsets.ime). Measured from the keyboard's top
 * to the screen's bottom: on Android, edge to edge, the keyboard's own height leaves out the
 * navigation bar under it, and a composer would sit partly behind the keys.
 */
export function useKeyboardHeight(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', (e) => {
      const screen = Dimensions.get('screen').height;
      const covered = Platform.OS === 'android' ? screen - e.endCoordinates.screenY : e.endCoordinates.height;
      setH(Math.max(0, Math.max(covered, e.endCoordinates.height)));
    });
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setH(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return h;
}

const SCRIM = 'rgba(0,0,0,0.32)';
/** The least a sheet's title takes beside two actions: a few letters, in the largest size too. */
const TITLE_ROOM = 64;

/**
 * A sheet, as the iPhone's: it rises over the screen, the whole height, with its own bar
 * (Cancelar on the left, the title, the action on the right). A sheet with changes that would be
 * lost passes `dismissable = false` and asks before closing (see DiscardGuard).
 *
 * Shown by being there (`{open && <Sheet …/>}`) or by `visible`. Back, a tap on the dim around it
 * or a pull down close it (`onDismiss`), or ask (`onCancel`) when it isn't `dismissable`.
 */
export function Sheet({
  visible = true,
  onDismiss,
  onClosing,
  title = '',
  cancel,
  onCancel,
  confirm = null,
  confirmEnabled = true,
  busy = false,
  working = null,
  onConfirm = () => {},
  dismissable = true,
  titleScrolls = false,
  children,
  testID,
}: {
  visible?: boolean;
  onDismiss: () => void;
  /** At the press that closes it, where `onDismiss` comes once it is out of sight. */
  onClosing?: () => void;
  title?: string;
  /** "Cancelar" unless given; null for none. */
  cancel?: string | null;
  onCancel?: () => void;
  confirm?: string | null;
  confirmEnabled?: boolean;
  busy?: boolean;
  /** What the action does while it runs and may be left: its spinner, as `busy`'s, on a sheet that still closes. */
  working?: string | null;
  onConfirm?: () => void;
  dismissable?: boolean;
  /** Its content begins with `WholeTitle`: a name as long as someone wrote it goes up with the rest, over the keyboard too. */
  titleScrolls?: boolean;
  children?: ReactNode;
  testID?: string;
}) {
  const T = useTheme();
  const Overlay = useContext(SheetOverlay);
  const insets = useSafeAreaInsets();
  const { height, width, fontScale } = useWindowDimensions();
  const keyboard = useKeyboardHeight();
  const cancelWord = cancel === undefined ? t('Cancelar') : cancel;
  const cancelNow = onCancel ?? onDismiss;
  const y = useRef(new Animated.Value(height)).current;
  const scrim = useRef(new Animated.Value(0)).current;
  const closing = useRef(false);
  // The room each action takes, as laid out.
  const [cancelWidth, setCancelWidth] = useState(0);
  const [confirmRoom, setConfirmRoom] = useState({ width: 0, height: 0 });
  const spins = busy || working != null;
  const twoLines = cancelWidth + TITLE_ROOM + confirmRoom.width > width - 8;
  // On a line of its own, the second action leaves beside the title only the 12 before the end.
  const besideEnd = twoLines ? 12 : confirmRoom.width;
  // With the normal size of text the sheet is as it was: only larger letters ask for the title in the form too.
  const larger = fontScale > 1;
  const [cut, setCut] = useState(false);

  // The latest callbacks, for the gesture made once.
  const latest = useRef({ dismissable, onDismiss, onClosing, cancelNow, height });
  latest.current = { dismissable, onDismiss, onClosing, cancelNow, height };

  useEffect(() => {
    if (!visible) return;
    closing.current = false;
    y.setValue(latest.current.height);
    scrim.setValue(0);
    Animated.parallel([
      Animated.spring(y, { toValue: 0, useNativeDriver: true, damping: 30, stiffness: 300, mass: 1 }),
      Animated.timing(scrim, { toValue: 1, duration: 250, useNativeDriver: true }),
    ]).start();
  }, [visible, y, scrim]);

  const settle = () => Animated.spring(y, { toValue: 0, useNativeDriver: true, damping: 30, stiffness: 400 }).start();

  /** Down and away, then `onDismiss`; or, when it can't go without asking, back up and `onCancel`. */
  const requestDismiss = () => {
    const { dismissable: canGo, onDismiss: done, cancelNow: ask, height: h } = latest.current;
    if (!canGo) { settle(); ask(); return; }
    if (closing.current) return;
    closing.current = true;
    latest.current.onClosing?.();
    Animated.parallel([
      Animated.timing(y, { toValue: h, duration: 220, easing: Easing.in(Easing.cubic), useNativeDriver: true }),
      Animated.timing(scrim, { toValue: 0, duration: 220, useNativeDriver: true }),
    ]).start(() => done());
  };
  const request = useRef(requestDismiss);
  request.current = requestDismiss;

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_e, g) => y.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_e, g) => {
        if (g.dy > latest.current.height * 0.25 || g.vy > 1.2) request.current();
        else settle();
      },
      onPanResponderTerminate: () => settle(),
    }),
  ).current;
  // A Modal takes each touch that nothing in it wants, and after that nothing in it is asked about the move. So the bar
  // takes its own touches, for the pull around it to be asked. Not while busy: the sheet stays where it is.
  const holdsTouch = () => !busy;

  return (
    <Over
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => request.current()}
    >
      <Animated.View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: SCRIM, opacity: scrim }}>
        <Pressable style={{ flex: 1 }} onPress={() => request.current()} accessible={false} />
      </Animated.View>
      <Animated.View
        testID={testID}
        style={{
          position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
          backgroundColor: T.bg,
          borderTopLeftRadius: 28, borderTopRightRadius: 28,
          paddingTop: insets.top,
          paddingBottom: keyboard,
          transform: [{ translateY: y }],
        }}
      >
        <View {...pan.panHandlers}>
          <View onStartShouldSetResponder={holdsTouch} style={{ alignSelf: 'stretch', paddingTop: 8, alignItems: 'center' }}>
            <View style={{ width: 36, height: 5, borderRadius: 2.5, backgroundColor: T.track }} />
          </View>
          {/*
            The actions keep their words whole and the title takes what is left. When that is less than TITLE_ROOM, the
            second goes to a line of its own. Where there is no action, the title stops 12 before the end, as their words do.
          */}
          <View onStartShouldSetResponder={holdsTouch} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', minHeight: 52, paddingHorizontal: 4 }}>
            <View onLayout={(e) => setCancelWidth(e.nativeEvent.layout.width)} style={{ minWidth: 12 }}>
              {cancelWord != null ? <BarAction title={cancelWord} enabled={!busy} color={T.actionText} onClick={cancelNow} /> : null}
            </View>
            {/*
              What the shorter action lacks goes on its side, for the title to be in the middle of the bar. Only it shrinks: the
              title takes all of it before losing a letter, and is never wider than the room between the actions.
            */}
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: TITLE_ROOM, flexDirection: 'row', justifyContent: 'center', paddingRight: twoLines ? 12 : 0 }}>
              <View style={{ flexShrink: 1, width: Math.max(0, besideEnd - cancelWidth) }} />
              <View style={{ flexShrink: 0, maxWidth: '100%' }}>
                <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="tail" style={[body(17, 'bold'), { color: T.text }]}>
                  {title}
                </Text>
                {/* Never seen or read: the same words with exactly the same width as the title. */}
                {larger ? (
                  <Text
                    aria-hidden
                    importantForAccessibility="no-hide-descendants"
                    onTextLayout={(e) => setCut(e.nativeEvent.lines.length > 1)}
                    style={[body(17, 'bold'), { position: 'absolute', left: 0, right: 0, opacity: 0 }]}
                  >
                    {title}
                  </Text>
                ) : null}
              </View>
              <View style={{ flexShrink: 1, width: Math.max(0, cancelWidth - besideEnd) }} />
            </View>
            {/* The spinner keeps the room of the word it replaces: nothing moves while it runs. */}
            <View
              onLayout={(e) => setConfirmRoom(e.nativeEvent.layout)}
              style={{ marginLeft: 'auto', alignItems: 'flex-end', justifyContent: 'center', minWidth: spins ? confirmRoom.width : 12, minHeight: spins ? confirmRoom.height : 0 }}
            >
              {confirm != null ? <BarAction title={confirm} enabled={confirmEnabled} busy={spins} doing={working ?? undefined} onClick={onConfirm} /> : null}
            </View>
          </View>
        </View>
        {larger && cut && !titleScrolls ? (
          <ScrollView style={{ flexGrow: 0, maxHeight: Math.max(0, (height - insets.top - keyboard) / 3) }} keyboardShouldPersistTaps="handled">
            <TitleInFull title={title} style={{ paddingTop: 4, paddingBottom: 12 }} />
          </ScrollView>
        ) : null}
        <CutTitle.Provider value={larger && cut ? title : null}>
          <View style={{ flex: 1 }}>{children}</View>
        </CutTitle.Provider>
      </Animated.View>
      {Overlay ? <Overlay /> : null}
    </Over>
  );
}

/** The sheet's title, while its bar shows only the start of it. */
const CutTitle = createContext<string | null>(null);

/** The title of a sheet that has `titleScrolls`, whole, when the bar has no room for it: the first thing in what scrolls. */
export function WholeTitle({ style }: { style?: StyleProp<ViewStyle> }) {
  const title = useContext(CutTitle);
  return title === null ? null : <TitleInFull title={title} style={style} />;
}

/** The words the bar cut. TalkBack already reads them whole there, so it doesn't stop here to read them again. */
function TitleInFull({ title, style }: { title: string; style?: StyleProp<ViewStyle> }) {
  const T = useTheme();
  return (
    <View aria-hidden importantForAccessibility="no-hide-descendants" style={[{ alignSelf: 'stretch', paddingHorizontal: 20 }, style]}>
      <Text style={[body(17, 'bold'), { color: T.text }]}>{title}</Text>
    </View>
  );
}

/**
 * What shows above every sheet (each is a window of its own): the Root's problem banner. The
 * Kotlin app draws it in a Popup made after the sheets; here each sheet draws it on top of itself.
 */
export const SheetOverlay = createContext<ComponentType | null>(null);

/**
 * Material's AlertDialog: the panel, round corners, a title, a line, the buttons at the end. What it says scrolls when it
 * is taller than the screen, as with large letters, and the buttons stay below it. `onOutside`: a tap around it, which
 * closes it as Back does unless given. `over`: what shows above it.
 */
function Dialog({ visible, onDismiss, onOutside = onDismiss, title, message, buttons, over = null }: { visible: boolean; onDismiss: () => void; onOutside?: () => void; title: string; message?: string | null; buttons: ReactNode; over?: ReactNode }) {
  const T = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return (
    <Over visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onDismiss}>
      <View style={{ flex: 1, backgroundColor: SCRIM, alignItems: 'center', justifyContent: 'center', paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }}>
        <Pressable onPress={onOutside} accessible={false} style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} />
        <View style={{ width: Math.min(560, Math.max(280, width - 48)), flexShrink: 1, backgroundColor: T.panel, borderRadius: 28, padding: 24 }}>
          <ScrollView bounces={false} persistentScrollbar style={{ flexGrow: 0, flexShrink: 1 }}>
            <Text accessibilityRole="header" style={[body(18, 'bold'), { color: T.text }]}>{title}</Text>
            {message != null ? <Text style={[body(15), { color: T.text2, marginTop: 16 }]}>{message}</Text> : null}
          </ScrollView>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 24 }}>{buttons}</View>
        </View>
      </View>
      {over}
    </Over>
  );
}

/** A dialog's button: Material's TextButton. */
function DialogButton({ title, color, onClick }: { title: string; color: Color; onClick: () => void }) {
  return (
    <Pressable
      onPress={onClick}
      accessibilityRole="button"
      android_ripple={{ color: alpha(color, 0.12) }}
      style={{ minWidth: 58, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={[body(16, 'semibold'), { color }]}>{title}</Text>
    </Pressable>
  );
}

/**
 * A question before something happens: a title, a line, and the choices ("Apagar", "Cancelar"). It comes up under the
 * finger that asked for it, so the second tap of a double one neither answers nor closes it, unread, and it says so by
 * itself: it also comes up where no server is open. Back closes it at once.
 */
export function Confirm({
  visible = true,
  title,
  message = null,
  action,
  destructive = false,
  cancel,
  onDismiss,
  onConfirm,
}: {
  visible?: boolean;
  title: string;
  message?: string | null;
  action: string;
  destructive?: boolean;
  cancel?: string;
  onDismiss: () => void;
  onConfirm: () => void;
}) {
  const T = useTheme();
  const [ignored, setIgnored] = useState(false);
  if (ignored && !visible) setIgnored(false);
  const settled = useSettled(visible ? [title, message, action].join('\n') : '');
  const meant = (does: () => void) => () => { if (settled()) does(); else setIgnored(true); };
  return (
    <Dialog
      visible={visible}
      onDismiss={onDismiss}
      onOutside={meant(onDismiss)}
      title={title}
      message={message}
      buttons={
        <>
          <DialogButton title={cancel ?? t('Cancelar')} color={T.text2} onClick={meant(onDismiss)} />
          <DialogButton title={action} color={destructive ? T.danger : T.actionText} onClick={meant(() => { onDismiss(); onConfirm(); })} />
        </>
      }
      over={ignored ? <Problem text={t('Toque ignorado: a pergunta tinha acabado de aparecer. Confira e toque de novo.')} onGone={() => setIgnored(false)} /> : null}
    />
  );
}

/** Something to say, with one OK. */
export function Notice({ visible = true, title, message = null, ok = 'OK', onDismiss }: { visible?: boolean; title: string; message?: string | null; ok?: string; onDismiss: () => void }) {
  const T = useTheme();
  return <Dialog visible={visible} onDismiss={onDismiss} title={title} message={message} buttons={<DialogButton title={ok} color={T.actionText} onClick={onDismiss} />} />;
}

/** Nothing here yet: an icon, a line, maybe a way to start. */
export function Empty({ title, icon = null, detail = null, style }: { title: string; icon?: IconName | null; detail?: string | null; style?: StyleProp<ViewStyle> }) {
  const T = useTheme();
  return (
    <View style={[{ alignSelf: 'stretch', padding: 32, alignItems: 'center', gap: 10 }, style]}>
      {icon != null ? <Icon name={icon} size={40} color={T.text3} /> : null}
      <Text style={[body(17, 'semibold'), { color: T.text2, textAlign: 'center' }]}>{title}</Text>
      {detail != null ? <Text style={[body(15), { color: T.text3, textAlign: 'center' }]}>{detail}</Text> : null}
    </View>
  );
}
