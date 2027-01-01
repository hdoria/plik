import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, PanResponder, PixelRatio, Pressable, StyleSheet, Text, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageContentFit } from 'expo-image';
import { File } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sharedFolder, useShareVisit, writeExport } from '../app/ExportFile';
import { useTabShown } from '../app/Nav';
import { Secrets } from '../app/Secrets';
import { useStoreRef, type Picture, type Store } from '../app/Store';
import { whyNot, type WatchedPicture } from '../core/LostPictures';
import { type Artifact } from '../core/Models';
import { NotSaved, openFile } from '../core/OpenFile';
import { parseURI } from '../core/URI';
import { Icon, IconTile, Icons, type IconName } from '../ui/Design';
import { L10n, t } from '../ui/L10n';
import { Over } from '../ui/Over';
import { Sheet, SheetOverlay } from '../ui/Scaffolds';
import { ThemeProvider, alpha, body, useTheme } from '../ui/Theme';
import { ServerWebView, shareDownload, shareFiles } from './WebView';

// What an agent or a person sent with a message: pictures inline, the rest as cards that open the file; a
// page of the server's in the app; the files a reply cites. (Artifacts.swift)

/**
 * What came with a message: pictures inline, the rest as cards that open the file. `room`: how wide the place for them is,
 * where a picture may not fit. `atEnd`: they are on the side of who holds the phone.
 */
export function ArtifactStrip({ artifacts, room = Infinity, atEnd = false }: { artifacts: Artifact[]; room?: number; atEnd?: boolean }) {
  const store = useStoreRef();
  const most = Math.min(280, room);
  const [viewing, setViewing] = useState<Artifact | null>(null);
  return (
    <>
      <View style={{ gap: 8 }}>
        {artifacts.map((a) =>
          a.kind === 'image' ? (
            <View key={a.id} style={{ alignSelf: atEnd ? 'flex-end' : 'flex-start', maxWidth: most, maxHeight: 280, borderRadius: 16, overflow: 'hidden' }}>
              <RemoteImage path={a.path} name={a.called} maxWidth={most} maxHeight={280} onPress={() => setViewing(a)} />
            </View>
          ) : (
            <ArtifactCard key={a.id} a={a} open={() => (store.page = absolute(store, a.path))} />
          ),
        )}
      </View>
      {viewing != null ? <ImageViewer path={viewing.path} title={viewing.called} onDismiss={() => setViewing(null)} /> : null}
    </>
  );
}

function ArtifactCard({ a, open }: { a: Artifact; open: () => void }) {
  const T = useTheme();
  const size = a.size != null ? formatShortFileSize(a.size) : null;
  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      android_ripple={{ color: alpha(T.text, 0.12) }}
      style={{ width: '100%', maxWidth: 300, borderRadius: 20, overflow: 'hidden', backgroundColor: T.panel, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}
    >
      <IconTile icon={ArtifactKinds.icon(a.kind)} size={40} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} ellipsizeMode="tail" style={[body(15, 'semibold'), { color: T.text }]}>
          {a.called}
        </Text>
        <Text style={[body(12), { color: T.text3 }]}>{[ArtifactKinds.word(a.kind), size].filter((s): s is string => s != null).join(' · ')}</Text>
      </View>
      <Icon name={Icons.AutoMirrored.Rounded.OpenInNew} size={20} color={T.text3} />
    </Pressable>
  );
}

/** An artifact's kind as an icon and a word. */
export const ArtifactKinds = {
  icon(kind: string | null | undefined): IconName {
    switch (kind) {
      case 'video':
        return Icons.SmartDisplay;
      case 'markdown':
        return Icons.AutoMirrored.Rounded.Article;
      case 'html':
        return Icons.Language;
      case 'pdf':
        return Icons.Description;
      case 'csv':
        return Icons.TableChart;
      case 'text':
        return Icons.AutoMirrored.Rounded.TextSnippet;
      default:
        return Icons.AutoMirrored.Rounded.InsertDriveFile;
    }
  },

  word(kind: string | null | undefined): string | null {
    switch (kind) {
      case 'video':
        return t('Vídeo');
      case 'markdown':
        return t('Documento');
      case 'html':
        return t('Página');
      case 'pdf':
        return 'PDF';
      case 'csv':
        return t('Planilha');
      case 'text':
        return t('Texto');
      default:
        return null;
    }
  },
};

/** Android's Formatter.formatShortFileSize: "820 B", "1,2 MB" (powers of 1000, short). */
function formatShortFileSize(bytes: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let result = bytes;
  let unit = 0;
  while (result > 900 && unit < units.length - 1) {
    result /= 1000;
    unit++;
  }
  let digits: number;
  if (unit === 0 || result >= 100) digits = 0;
  else if (result < 1) digits = 2;
  else if (result < 10) digits = 1;
  else digits = 0;
  const factor = Math.pow(10, digits);
  const rounded = Math.round(result * factor) / factor;
  let text = rounded.toFixed(digits);
  if (!L10n.isEnglish) text = text.replace('.', ',');
  return `${text} ${units[unit]}`;
}

/** A link of the server's (relative, like `artifact/…`), as a whole address. */
export function absolute(store: Store, link: string): string {
  // java.net.URI's resolve: what it refuses to read stays as it is.
  if (parseURI(link) == null) return link;
  try {
    return new URL(link, store.server.origin.replace(/\/+$/, '') + '/').toString();
  } catch {
    return link;
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(bytes: Uint8Array): string {
  const out: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    chunk += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
    if (chunk.length >= 8192) {
      out.push(chunk);
      chunk = '';
    }
  }
  out.push(chunk);
  return out.join('');
}

/** The picture's own type and size, read from its first bytes (PNG, JPEG, GIF, WebP, BMP). */
function readPicture(d: Uint8Array): { type: string; width: number | null; height: number | null } | null {
  const u16be = (i: number) => (d[i] << 8) | d[i + 1];
  const u16le = (i: number) => d[i] | (d[i + 1] << 8);
  const u32be = (i: number) => ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
  const u32le = (i: number) => (d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> 0;
  const ascii = (i: number, n: number) => String.fromCharCode(...d.subarray(i, i + n));
  if (d.length >= 24 && d[0] === 0x89 && ascii(1, 3) === 'PNG') return { type: 'png', width: u32be(16), height: u32be(20) };
  if (d.length >= 10 && ascii(0, 3) === 'GIF') return { type: 'gif', width: u16le(6), height: u16le(8) };
  if (d.length >= 26 && ascii(0, 2) === 'BM') return { type: 'bmp', width: u32le(18), height: Math.abs(u32le(22) | 0) };
  if (d.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const kind = ascii(12, 4);
    if (kind === 'VP8 ') return { type: 'webp', width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    if (kind === 'VP8L') {
      const b = u32le(21);
      return { type: 'webp', width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') return { type: 'webp', width: 1 + (d[24] | (d[25] << 8) | (d[26] << 16)), height: 1 + (d[27] | (d[28] << 8) | (d[29] << 16)) };
    return { type: 'webp', width: null, height: null };
  }
  if (d.length >= 4 && d[0] === 0xff && d[1] === 0xd8) {
    let i = 2;
    while (i + 9 < d.length) {
      if (d[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = d[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      // A frame's header: its height, then its width.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'jpeg', width: u16be(i + 7), height: u16be(i + 5) };
      }
      i += 2 + u16be(i + 2);
    }
    return { type: 'jpeg', width: null, height: null };
  }
  return null;
}

/** The bytes as a picture, or null when they aren't one (BitmapFactory's null). */
function picture(data: Uint8Array): Picture | null {
  const read = readPicture(data);
  if (read == null) return null;
  return { uri: `data:image/${read.type};base64,${base64(data)}`, width: read.width, height: read.height };
}

/**
 * What a picture's place shows. `asked`: the person asked for it again. Still so once it came: it may be one that can't be
 * drawn. `why`: what the last request for it ended in, when that wasn't the picture, known before the place says so.
 */
type Shown = { readonly key: string; readonly image: Picture | null; readonly missing: boolean; readonly asked: boolean; readonly why: NotSaved | null };

/** The picture on screen, or why it isn't there. null: it is on its way. */
type PictureNow = Picture | NotSaved | null;

/**
 * A picture of the server's, fetched signed in (Store.fetch), and kept. One that the network loses is asked for again
 * (LostPictures.ts); one that doesn't come leaves a place that says so, with a button for whoever doesn't want to wait.
 *
 * Compose's Image takes the picture's own size, held by the box around it: here `maxWidth` /
 * `maxHeight` are that box (the picture fits in it, its proportions kept), and `fill` is a picture
 * that takes the whole place it's in (the viewer's fillMaxWidth). `onPress`: a tap on the picture, once it is there.
 * `name`: what a screen reader says of it. `onNow`: told what there is of it, each time that changes.
 */
export function RemoteImage({
  path,
  name,
  style,
  contentScale = 'contain',
  maxWidth,
  maxHeight,
  fill = false,
  onPress,
  onNow,
}: {
  path: string;
  name: string;
  style?: StyleProp<ViewStyle>;
  contentScale?: ImageContentFit;
  maxWidth?: number;
  maxHeight?: number;
  fill?: boolean;
  onPress?: () => void;
  onNow?: (now: PictureNow) => void;
}) {
  const store = useStoreRef();
  const key = `${store.server.id}|${path}`;
  const first = (): Shown => ({ key, image: store.pictures.get(path), missing: false, asked: false, why: null });
  const [shown, setShown] = useState<Shown>(first);
  const { image, missing, asked, why } = shown.key === key ? shown : first();
  const watched = useRef<WatchedPicture | null>(null);

  const isMissing = (no?: NotSaved) => setShown((was) => ({ key, image: null, missing: true, asked: was.key === key && was.asked, why: no ?? (was.key === key ? was.why : null) }));

  useEffect(() => {
    const now = first();
    setShown(now);
    const mine = store.lostPictures.watch(
      async (signal) => {
        try {
          const came = picture(await store.fetch(path, signal));
          if (came == null) {
            store.spoiled(path);
            throw new Error('not a picture');
          }
          store.pictures.put(path, came);
          return came;
        } catch (e) {
          if (!signal.aborted) setShown((was) => (was.key === key ? { ...was, why: whyNot(e) } : was));
          throw e;
        }
      },
      { onHere: (came) => setShown((was) => ({ key, image: came, missing: false, asked: was.key === key && was.asked, why: null })), onMissing: () => isMissing() },
    );
    watched.current = mine;
    if (now.image == null) mine.load();
    return mine.forget;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const there = image ?? why;
  // Before it is drawn: what is told is never behind what shows.
  useLayoutEffect(() => onNow?.(there), [there]); // eslint-disable-line react-hooks/exhaustive-deps

  if (image == null) {
    return (
      <NoPicture
        missing={missing}
        asked={asked}
        fill={fill}
        style={style}
        again={() => {
          setShown({ key, image: null, missing: false, asked: true, why: null });
          watched.current?.ask();
        }}
      />
    );
  }
  let size: ImageStyle;
  if (fill) {
    size = { width: '100%', height: '100%' };
  } else {
    const density = PixelRatio.get();
    const w = image.width != null && image.width > 0 ? image.width / density : 160;
    const h = image.height != null && image.height > 0 ? image.height / density : 120;
    const k = Math.min(1, (maxWidth ?? Infinity) / w, (maxHeight ?? Infinity) / h);
    size = { width: w * k, height: h * k };
  }
  const drawn = (
    <Image
      source={{ uri: image.uri }}
      // Without it, the library writes what it draws to the phone's disk, where it would outlive the message. It is in `pictures`.
      cachePolicy="none"
      // One that opens is inside of the button that says its name.
      accessible={!onPress}
      accessibilityRole={onPress ? undefined : 'image'}
      accessibilityLabel={onPress ? undefined : name}
      contentFit={contentScale}
      style={[size, style as StyleProp<ImageStyle>]}
      onLoad={(e) => {
        // The size as drawn (a photo turned by its EXIF): kept with it.
        const { width, height } = e.source;
        if (width > 0 && height > 0 && (width !== image.width || height !== image.height)) {
          const next = { ...image, width, height };
          store.pictures.put(path, next);
          setShown({ key, image: next, missing: false, asked: false, why: null });
        }
      }}
      onError={() => {
        // It came whole, and it can't be drawn: only the person asks for it again.
        store.spoiled(path);
        isMissing(new NotSaved('failed'));
      }}
    />
  );
  if (!onPress) return drawn;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={name}>
      {drawn}
    </Pressable>
  );
}

/**
 * Where a picture isn't yet, or didn't come. It takes the same room either way, words and button hidden: asking again moves
 * nothing around it.
 */
function NoPicture({ missing, asked, fill, style, again }: { missing: boolean; asked: boolean; fill: boolean; style?: StyleProp<ViewStyle>; again: () => void }) {
  const T = useTheme();
  // Whoever pressed the button still has it, waiting.
  const button = missing || asked;
  const shownNow = useTabShown();
  useEffect(() => {
    // Only to whoever asked, as many may be lost at once, and only as it happens: back on this screen, it is read in its place.
    if (missing && asked && shownNow) AccessibilityInfo.announceForAccessibility(t('Não consegui abrir este arquivo.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, asked]);
  const waiting = (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
      <ActivityIndicator size="small" color={T.text3} accessibilityLabel={t('Carregando…')} style={{ width: 20, height: 20 }} />
    </View>
  );
  return (
    <View style={[{ minWidth: 160, minHeight: 120, padding: 12, backgroundColor: T.panel, alignItems: 'center', justifyContent: 'center' }, fill ? { alignSelf: 'stretch' } : null, style]}>
      <View>
        <Text
          importantForAccessibility={missing ? 'auto' : 'no-hide-descendants'}
          style={[body(13), { color: T.text2, textAlign: 'center', opacity: missing ? 1 : 0 }]}
        >
          {t('Não consegui abrir este arquivo.')}
        </Text>
        {asked && !missing ? waiting : null}
      </View>
      <Pressable
        onPress={again}
        disabled={!missing}
        // In the viewer, the finger that moves a little is still on the button.
        cancelable={false}
        accessibilityRole="button"
        accessibilityState={{ disabled: !missing, busy: asked && !missing }}
        importantForAccessibility={button ? 'auto' : 'no-hide-descendants'}
        style={({ pressed }) => ({ minHeight: 48, paddingHorizontal: 12, justifyContent: 'center', opacity: !button ? 0 : pressed || !missing ? 0.6 : 1 })}
      >
        <Text style={[body(13, 'semibold'), { color: T.actionText, textAlign: 'center' }]}>{t('Tentar de novo')}</Text>
      </Pressable>
      {button ? null : waiting}
    </View>
  );
}

/** java.net.URLDecoder.decode: "+" is a space, %XX as UTF-8; null when it isn't well written. */
function urlDecoderDecode(s: string): string | null {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/** A picture, full screen: pinch to zoom, share. Always dark, as the iPhone's. */
export function ImageViewer({ path, title, onDismiss }: { path: string; title: string; onDismiss: () => void }) {
  const Overlay = useContext(SheetOverlay);
  const { here, leave } = useShareVisit(useStoreRef());
  const close = () => { leave(); onDismiss(); };
  return (
    <Over visible transparent={false} animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <ThemeProvider appearance="dark">
        <ImageViewerContent path={path} title={title} onDismiss={close} here={here} />
      </ThemeProvider>
      {/* A window of its own, over the one that says what didn't go through. */}
      {Overlay ? <Overlay /> : null}
    </Over>
  );
}

function ImageViewerContent({ path, title, onDismiss, here }: { path: string; title: string; onDismiss: () => void; here: () => boolean }) {
  const store = useStoreRef();
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const share = t('Compartilhar');
  const [there, setThere] = useState<PictureNow>(null);
  const why = there instanceof NotSaved ? there.why : null;
  const sharing = useRef(false);

  // rememberTransformableState: each move's zoom (two fingers apart) and pan (where they went).
  const scale = useRef(new Animated.Value(1)).current;
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const now = useRef({ scale: 1, x: 0, y: 0 });
  const last = useRef<{ count: number; cx: number; cy: number; distance: number } | null>(null);
  const zoom = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          last.current = null;
        },
        onPanResponderMove: (e) => {
          const touches = e.nativeEvent.touches;
          if (touches.length === 0) return;
          let cx = 0;
          let cy = 0;
          for (const t0 of touches) {
            cx += t0.pageX;
            cy += t0.pageY;
          }
          cx /= touches.length;
          cy /= touches.length;
          const distance = touches.length >= 2 ? Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY) : 0;
          const before = last.current;
          last.current = { count: touches.length, cx, cy, distance };
          if (before == null || before.count !== touches.length) return;
          const change = touches.length >= 2 && before.distance > 0 ? distance / before.distance : 1;
          const s = Math.min(5, Math.max(1, now.current.scale * change));
          const next = s === 1 ? { scale: s, x: 0, y: 0 } : { scale: s, x: now.current.x + (cx - before.cx), y: now.current.y + (cy - before.cy) };
          now.current = next;
          scale.setValue(next.scale);
          x.setValue(next.x);
          y.setValue(next.y);
        },
        onPanResponderRelease: () => {
          last.current = null;
        },
        onPanResponderTerminate: () => {
          last.current = null;
        },
      }),
    [scale, x, y],
  );

  /** Shares what is on screen, without asking for it again. With nothing there, says why. */
  function shareIt() {
    if (there == null || sharing.current || !here()) return;
    if (there instanceof NotSaved) {
      store.problem = there.why;
      return;
    }
    sharing.current = true;
    store.launch(async () => {
      try {
        const segment = path.slice(path.lastIndexOf('/') + 1);
        const decoded = urlDecoderDecode(segment) ?? segment;
        const name = decoded.length > 0 ? decoded : 'imagem.jpg';
        const copy = sharedCopy(name, (f) => {
          f.create({ overwrite: true });
          f.writeSync(there.uri.slice(there.uri.indexOf(',') + 1), { encoding: 'base64' });
        });
        await shareFiles([copy], here, (no) => {
          store.problem = no;
        });
      } catch {
        if (here()) store.problem = new NotSaved('failed').why;
      } finally {
        sharing.current = false;
      }
    });
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }} {...zoom.panHandlers}>
        <Animated.View style={{ alignSelf: 'stretch', flex: 1, alignItems: 'center', justifyContent: 'center', transform: [{ translateX: x }, { translateY: y }, { scale }] }}>
          <RemoteImage path={path} name={title} fill onNow={setThere} />
        </Animated.View>
      </View>
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 0,
          backgroundColor: alpha(T.bg, 0.85),
          paddingTop: insets.top,
          paddingHorizontal: 4,
        }}
      >
        <View style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center' }}>
          <Pressable
            onPress={onDismiss}
            accessibilityRole="button"
            android_ripple={{ color: alpha(T.actionText, 0.12) }}
            style={{ minHeight: 40, minWidth: 58, paddingHorizontal: 12, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={[body(16, 'semibold'), { color: T.actionText }]}>{t('Fechar')}</Text>
          </Pressable>
          <Text numberOfLines={1} ellipsizeMode="tail" style={[body(17, 'bold'), { color: T.text, flex: 1, textAlign: 'center' }]}>
            {title}
          </Text>
          <Pressable
            onPress={shareIt}
            disabled={there == null}
            accessibilityRole="button"
            accessibilityLabel={share}
            accessibilityHint={why ?? undefined}
            accessibilityState={{ disabled: there == null }}
            android_ripple={{ color: alpha(T.actionText, 0.12), borderless: true, radius: 24 }}
            style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' }}
          >
            <Icon name={Icons.Share} size={22} color={there == null || why != null ? T.text3 : T.actionText} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

/** A file in a folder of its own, for another app to take: one of the same name, shared before, may still be read. */
function sharedCopy(name: string, write: (file: File) => void): File {
  const file = new File(sharedFolder(), name.replace(/\//g, '_'));
  write(file);
  return file;
}

/**
 * A page of the server's in the app, signed in: a file an agent made, a site it's running. A file of a conversation has
 * a button that shares or saves it, as it was sent.
 */
export function ServerPage({ url, onDismiss }: { url: string; onDismiss: () => void }) {
  const store = useStoreRef();
  const { here, leave } = useShareVisit(store);
  const token = useMemo(() => Secrets.get(store.server.id), [store.server.id]);
  // A link the page opened in a new window: here, in its place (remember(url)).
  const [openedFor, setOpenedFor] = useState<{ url: string; opened: string } | null>(null);
  const opened = openedFor?.url === url ? openedFor.opened : null;
  const title = useMemo(() => pageTitle(url), [url]);
  const page = opened ?? url;
  // What the page shows, for the button to be of what the person sees. null: nothing yet, or the system ended the page.
  const [shown, setShown] = useState<{ page: string; url: string } | null>(null);
  const file = shown?.page === page ? openFile(shown.url, store.server.origin) : null;
  const [saving, setSaving] = useState(false);
  const work = useRef<AbortController | null>(null);
  const stop = () => {
    work.current?.abort();
    work.current = null;
    setSaving(false);
  };
  // Closed in the middle, nothing opens after: neither what the button brings nor what the page downloads.
  const close = () => {
    leave();
    stop();
  };
  useEffect(() => stop, []);
  const tell = (no: string) => {
    store.problem = no;
  };

  function save() {
    if (file == null || work.current != null || !here()) return;
    const mine = new AbortController();
    work.current = mine;
    setSaving(true);
    store.launch(async () => {
      try {
        const bytes = await store.bring(file, mine.signal);
        if (mine.signal.aborted || !here()) return;
        // It stays until the person signs out or the app opens again (eraseExports): the chooser ends before the app that takes it has read it.
        await shareDownload(writeExport(file.name, bytes), here, tell);
      } catch (e) {
        if (!mine.signal.aborted && here()) tell((e instanceof NotSaved ? e : new NotSaved('failed')).why);
      } finally {
        if (work.current === mine) stop();
      }
    });
  }

  return (
    <Sheet onDismiss={onDismiss} onClosing={close} title={title} cancel={t('Fechar')} confirm={file != null ? t('Compartilhar') : null} working={saving ? t('Baixando o arquivo…') : null} onConfirm={save}>
      {token != null ? (
        <ServerWebView
          key={page}
          server={store.server}
          token={token}
          start={page}
          onOpenWindow={(u) => setOpenedFor({ url, opened: u })}
          onShown={(u) => setShown(u === null ? null : { page, url: u })}
          // What it downloaded, to keep or send on: the system's share sheet.
          onDownloaded={(came) => shareDownload(came, here, tell)}
          style={{ flex: 1 }}
        />
      ) : null}
    </Sheet>
  );
}

/** The sheet's title: "Prévia" for a page an agent serves, else the file's name. */
function pageTitle(url: string): string {
  const u = parseURI(url);
  if (u == null) return '';
  if (u.host?.startsWith(String(u.port < 0 ? 0 : u.port)) === true) return t('Prévia');
  // URI.getPath (its escapes decoded), then the last part, decoded as URLDecoder does.
  const path = pathDecode(u.rawPath ?? '').replace(/\/+$/, '');
  const last = path.slice(path.lastIndexOf('/') + 1);
  return urlDecoderDecode(last) ?? last;
}

/** java.net.URI's decoding of a path: each run of %XX as UTF-8. */
function pathDecode(s: string): string {
  return s.replace(/(%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

