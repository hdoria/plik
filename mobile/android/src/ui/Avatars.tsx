import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode, type RefAttributes } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageProps } from 'expo-image';
import { WebView as RNWebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { Agent, JSON as Json } from '../core/Models';
import { avatarScript } from '../generated/avatar';
import { agentHex } from './Components';

/** What the views here ask of a WebView. */
interface WebHandle { injectJavaScript(script: string): void }
// The library's class is typed `WebView<P = undefined>` (its props come out `never` under strict TS): typed here as it is.
const WebView = RNWebView as unknown as ComponentType<WebViewProps & RefAttributes<WebHandle>>;

/**
 * The drawn characters (open-bot-avatar, MIT), the same the desktop and the iPhone draw. The
 * library is JavaScript, so it runs in a WebView: a still one is drawn once, off screen, into a
 * picture kept on disk; a live one (blinking, thinking, happy) is a small transparent page. (Avatars.swift)
 *
 * The off-screen page is `<AvatarArtHost />`, mounted once by App.tsx: a WebView only runs inside
 * the tree, so the stills get drawn while it's there.
 */
export const AvatarArt = {
  SIDE: 240, // px: sharp up to the biggest still one

  /** The library, bundled (avatar.js): `window.OBA = { renderAvatarSvg, mountAvatar }`. */
  script(): string {
    return avatarScript;
  },

  /** The picture (its address: a file on disk, or a data: URL), if drawn; otherwise it gets drawn and the views that asked redraw. */
  image(definition: Json, color: string): string | null {
    const source = AvatarArt.source(definition);
    const known = keys.get(source + color);
    if (known != null) {
      const img = images.get(known);
      if (img != null) return img;
    }
    const want = source + color;
    if (!pending.has(want)) {
      pending.add(want);
      void (async () => {
        const key = await (known ?? keyOf(source, color)); // a wait either way: what comes next tells the views, and this can be one of them drawing
        keys.set(want, key);
        const ok = await draw(source, color, key);
        if (!ok) pending.delete(want);
      })();
    }
    return null;
  },

  /**
   * The picture couldn't be shown: the system can clear the files it's kept in with the app open. It's drawn again, once,
   * and shows from memory until the app closes, so that a phone that keeps losing the file isn't asked without end.
   */
  lost(definition: Json, color: string): void {
    const want = AvatarArt.source(definition) + color;
    const key = keys.get(want);
    if (key == null || lost.has(key)) return;
    lost.add(key);
    images.delete(key);
    pending.delete(want);
    changed();
  },

  /** The definition as JSON text with sorted keys: the same character is the same text, the same picture on disk. */
  source(definition: Json): string {
    return JSON.stringify(sorted(definition));
  },

  /** Only #rgb / #rrggbb goes into a page. */
  safeColor(c: string): string {
    return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c) ? c : '#5d6470';
  },
};

const images = new Map<string, string>();
const keys = new Map<string, string>(); // source + color → key
const pending = new Set<string>();
const lost = new Set<string>(); // the keys whose file couldn't be shown
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version++;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** Redraws the caller when a picture comes in. */
function useArtVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

function sorted(e: Json): Json {
  if (Array.isArray(e)) return e.map(sorted);
  if (e !== null && typeof e === 'object') {
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(e).sort()) out[k] = sorted(e[k]);
    return out;
  }
  return e;
}

async function keyOf(source: string, color: string): Promise<string> {
  const hex = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, source + color);
  return hex.slice(0, 24); // the first 12 bytes
}

/**
 * How many pages can end on the same drawing, or one right after the other on the same live character. The system ends
 * them to free memory, and one more is enough then. What ends each page it's in would go on without end.
 */
const PAGES = 3;

// The off-screen page (AvatarArtHost), by its number. Null: the system ended it, and no drawing has asked for another.
let pageNow: number | null = 1;
let pages = 1;
let host: WebHandle | null = null; // once it loads

interface Drawing {
  js: string;
  /** The page it was asked of. */
  on: WebHandle | null;
  /** How many pages ended on it. */
  ended: number;
  /** Null: the page can't make it. Undefined: PAGES of them ended on it. */
  done: (url: string | null | undefined) => void;
}
/** The drawings with no answer yet, by their keys. */
const waiting = new Map<string, Drawing>();

function ask(key: string, js: string): Promise<string | null | undefined> {
  return new Promise((done) => {
    waiting.set(key, { js, on: null, ended: 0, done });
    if (pageNow === null) anotherPage();
    askPage();
  });
}

function anotherPage() {
  pageNow = ++pages;
  changed();
}

/** Asks the page for all that waits. What a page ended on goes one at a time: one that ends them all takes no other with it. */
function askPage() {
  const web = host;
  if (web === null) return;
  for (const d of waiting.values()) {
    if (d.on === web) continue;
    if (d.ended > 0 && [...waiting.values()].some((o) => o.ended > 0 && o.on === web)) continue;
    d.on = web;
    web.injectJavaScript(d.js);
  }
}

function pageEnded() {
  const web = host;
  pageNow = null;
  host = null;
  for (const [key, d] of waiting) {
    // One that ends before it loads leaves all of them waiting.
    if (web !== null && d.on !== web) continue;
    d.ended++;
    if (d.ended < PAGES) continue;
    waiting.delete(key);
    d.done(undefined);
  }
  if (waiting.size > 0) anotherPage();
  else changed();
}

/** The pictures kept, each of them whole. */
const KEPT = 'agent-drawings';
/**
 * Where a picture is written before it goes to KEPT. The versions before kept them here, some cut short under the name
 * of a finished one. So nothing is read from here, and what is left goes with the first picture asked for.
 */
const WRITING = 'avatars';
let swept = false;

function folder(name: string): Directory {
  const d = new Directory(Paths.cache, name);
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
}

/** Where the picture is kept, or goes. Null: the phone has no place for it. */
function place(key: string): File | null {
  try {
    if (!swept) {
      swept = true;
      const left = new Directory(Paths.cache, WRITING);
      if (left.exists) left.delete();
    }
  } catch {
    // left there, and still not read
  }
  try {
    return new File(folder(KEPT), `${key}.png`);
  } catch {
    return null;
  }
}

/** Keeps the picture, under its name only once it's whole. False: it couldn't, and nothing is left of it. */
function keep(file: File, base64: string): boolean {
  let writing: File | null = null;
  try {
    writing = new File(folder(WRITING), file.name);
    // Not `write`, which gives control back before the file has anything, and fails later, with no one listening.
    writing.writeSync(base64, { encoding: 'base64' });
    writing.moveSync(file, { overwrite: true });
    return true;
  } catch {
    // The phone copies what it can't move, and a copy can stop halfway too.
    for (const left of [writing, file]) {
      try {
        if (left?.exists) left.delete();
      } catch {
        // nothing more to do about it
      }
    }
    return false;
  }
}

/** False: a view that draws again can ask for it again. */
async function draw(source: string, color: string, key: string): Promise<boolean> {
  const file = place(key);
  try {
    if (file?.exists && !lost.has(key)) { images.set(key, file.uri); changed(); return true; }
  } catch {
    // drawn again below
  }
  const side = AvatarArt.SIDE;
  const js = `
    (async () => {
      const svg = OBA.renderAvatarSvg(JSON.parse(${JSON.stringify(source)}), { color: ${JSON.stringify(AvatarArt.safeColor(color))}, size: ${side} });
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      const c = document.createElement('canvas');
      c.width = ${side}; c.height = ${side};
      c.getContext('2d').drawImage(img, 0, 0, ${side}, ${side});
      window.__done(${JSON.stringify(key)}, c.toDataURL('image/png'));
    })().catch(() => window.__done(${JSON.stringify(key)}, null));
    true;
  `;
  const url = await ask(key, js);
  if (url === undefined) return true; // not again until the app opens
  if (url === null || !url.startsWith('data:image/png')) return false;
  // Not kept, it shows from memory, and gets drawn again when the app opens.
  const kept = file !== null && keep(file, url.slice(url.indexOf(',') + 1));
  images.set(key, kept && !lost.has(key) ? file.uri : url);
  changed();
  return true;
}

const hostPage = `<!doctype html><meta charset=utf-8><script>${avatarScript.replace(/<\/script/gi, '<\\/script')}</script><script>window.__done=(k,u)=>window.ReactNativeWebView.postMessage(JSON.stringify({k:k,u:u}))</script>`;

/**
 * The off-screen page the stills are drawn in: mount it once, anywhere (App.tsx). A page the system ended can't be used
 * or loaded again: it leaves the screen, and another takes its place, by its key, when there's something to draw.
 */
export function AvatarArtHost() {
  const ref = useRef<WebHandle>(null);
  const number = useSyncExternalStore(subscribe, () => pageNow, () => pageNow);
  useEffect(() => () => { host = null; }, []);
  const onMessage = (e: WebViewMessageEvent) => {
    if (number !== pageNow) return;
    try {
      const { k, u } = JSON.parse(e.nativeEvent.data) as { k: string; u: string | null };
      const drawing = waiting.get(k);
      waiting.delete(k);
      drawing?.done(u);
      askPage();
    } catch {
      // not ours
    }
  };
  if (number === null) return null;
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', width: 10, height: 10, left: -100, top: -100, opacity: 0 }}>
      <WebView
        key={number}
        ref={ref}
        source={{ html: hostPage, baseUrl: 'https://avatar.local/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        onMessage={onMessage}
        onLoadEnd={() => {
          if (number !== pageNow) return;
          host = ref.current;
          askPage();
        }}
        onRenderProcessGone={() => { if (number === pageNow) pageEnded(); }}
        style={{ width: 10, height: 10, backgroundColor: 'transparent' }}
      />
    </View>
  );
}

const MOODS = ['idle', 'thinking', 'happy'];

/** A screen can stay open for days and lose its page many times: only a page that ends this soon (ms) counts as the character's doing. */
const SOON = 30_000;

interface LiveProps { definition: Json; color: string; mood?: string; follow?: boolean; style?: StyleProp<ViewStyle> }

/**
 * A character that's alive: it blinks, its eyes wander, it reads while thinking, it squints happy
 * when touched. `follow`: its eyes follow the finger. The system ends its page together with the off-screen one.
 */
export function LiveAvatar(props: LiveProps) {
  const [{ number, early }, setPage] = useState({ number: 0, early: 0 }); // early: how many in a row ended soon after they came
  const since = useRef(0);
  useEffect(() => { since.current = performance.now(); }, [number]);
  if (early >= PAGES) return <View style={props.style}><StillAvatar definition={props.definition} color={props.color} style={{ flex: 1 }} /></View>;
  const onEnd = () => setPage({ number: number + 1, early: performance.now() - since.current < SOON ? early + 1 : 0 });
  return <LivePage key={number} {...props} onEnd={onEnd} />;
}

function LivePage({ definition, color, mood = 'idle', follow = false, style, onEnd }: LiveProps & { onEnd: () => void }) {
  const ref = useRef<WebHandle>(null);
  const source = AvatarArt.source(definition);
  const firstMood = useRef(mood);
  const shown = useRef(mood);
  const page = useMemo(() => {
    const def = source.replace(/<\//g, '<\\/');
    const m = MOODS.includes(firstMood.current) ? firstMood.current : 'idle';
    shown.current = m;
    return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,user-scalable=no">
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}#a{position:absolute;inset:0}</style>
<div id=a></div><script>${avatarScript.replace(/<\/script/gi, '<\\/script')}</script>
<script>
let mood = '${m}', joy = 0, av = null;
// Mounted once the page has a size: a view made during a screen's slide starts at 0 wide,
// and the character, measured then, would never show.
function mount() {
  if (av) return;
  if (innerWidth < 8 || innerHeight < 8) { requestAnimationFrame(mount); return; }
  av = OBA.mountAvatar(document.getElementById('a'), { definition: ${def}, color: '${AvatarArt.safeColor(color)}', mood, followPointer: ${follow}, label: '' });
}
addEventListener('resize', mount);
mount();
window.setMood = m => { mood = m; if (av && !joy) av.update({ mood: m }) };
document.addEventListener('pointerdown', () => { if (!av) return; clearTimeout(joy); av.update({ mood: 'happy' }); joy = setTimeout(() => { joy = 0; av.update({ mood }) }, 1100) });
</script>`;
  }, [source, color, follow]);

  useEffect(() => {
    if (shown.current === mood || !MOODS.includes(mood)) return;
    shown.current = mood;
    ref.current?.injectJavaScript(`window.setMood && setMood('${mood}'); true;`);
  }, [mood]);

  return (
    <View style={style} pointerEvents={follow ? 'auto' : 'none'} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <WebView
        ref={ref}
        source={{ html: page, baseUrl: 'https://avatar.local/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        setSupportMultipleWindows={false}
        contentInsetAdjustmentBehavior="never"
        onRenderProcessGone={onEnd}
        style={{ flex: 1, backgroundColor: 'transparent' }}
        containerStyle={{ backgroundColor: 'transparent' }}
      />
    </View>
  );
}

/** A character's still picture, or `coming` until it's drawn. */
export function StillAvatar({ definition, color, style, coming = null }: { definition: Json; color: string; style?: ImageProps['style']; coming?: ReactNode }) {
  useArtVersion();
  const img = AvatarArt.image(definition, color);
  if (img == null) return coming;
  return <Image source={{ uri: img }} contentFit="contain" style={style} onError={() => AvatarArt.lost(definition, color)} />;
}

/** An agent's drawn character with nothing around it: still, or alive when `live`. */
export function DrawnAgent({ agent, live = false, mood = 'idle', follow = false, style }: { agent: Agent; live?: boolean; mood?: string; follow?: boolean; style?: StyleProp<ViewStyle> }) {
  const def = agent.avatar;
  if (def == null) return null;
  if (live) return <LiveAvatar definition={def} color={agentHex(agent)} mood={mood} follow={follow} style={style} />;
  return <View style={style}><StillAvatar definition={def} color={agentHex(agent)} style={{ flex: 1 }} /></View>;
}
