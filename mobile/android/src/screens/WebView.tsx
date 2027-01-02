import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AppState, BackHandler, Linking, Platform, TurboModuleRegistry, View, type StyleProp, type TurboModule, type ViewStyle } from 'react-native';
import WebView, { type WebViewNavigation } from 'react-native-webview';
import type { FileDownloadEvent, ShouldStartLoadRequest, WebViewErrorEvent, WebViewNavigationEvent, WebViewOpenWindowEvent, WebViewSource } from 'react-native-webview/lib/WebViewTypes';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import TucanoPin, { askPage, pinWebView, takeDownloads } from '../../modules/tucano-pin';
import { PAGES, SOON } from '../core/EndedPages';
import { Http } from '../core/Http';
import { delay } from '../core/L';
import { Navigation } from '../core/Navigation';
import { NotSaved } from '../core/OpenFile';
import { pageFile, type PageFile } from '../core/PageMade';
import { parseURI } from '../core/URI';
import { writeExport, writePieces, type Written } from '../app/ExportFile';
import { Secrets } from '../app/Secrets';
import { Servers, type Server } from '../app/Servers';
import { Icons } from '../ui/Design';
import { t } from '../ui/L10n';
import { YouUnavailable } from './YouForms';

interface ServerWebViewProps {
  server: Server;
  token: string;
  start?: string | null;
  onOpenWindow?: (url: string) => void;
  onShown?: (url: string | null) => void;
  onDownloaded?: (came: Written | NotSaved) => void | Promise<void>;
  style?: StyleProp<ViewStyle>;
}

/** The page that is there, or what is in its place. */
interface Now {
  /** One that ended can't be used or loaded again: another takes its place, with a number of its own. */
  readonly number: number;
  /** Where it opens. */
  readonly start: string | null;
  /** How many in a row ended soon after they showed. */
  readonly early: number;
  /** `away`: the next one waits for the person to come back to the app. `stopped`: it waits for them to ask. */
  readonly is: 'open' | 'away' | 'stopped';
}

/**
 * The server's own page, which brings its own bridge to its core over HTTP. This app gives it
 * nothing of its own (no JavaScript interface: no onMessage, so react-native-webview injects no
 * bridge): a server, even one taken over, reaches nothing on the phone through it. For a file the page
 * made by itself, which no one else can fetch, it is the app that asks (core/PageMade). Signed in with
 * its `tucano` cookie, held to that server; the web and mail leave for the browser. A computer at
 * home is trusted by its pinned certificate only (modules/tucano-pin). (WebView.swift)
 *
 * The system ends the page to free memory, and it comes back by itself, where it was.
 *
 * `onShown`: the address of what is on it now. A file it downloads in place of a first page counts, once that ended.
 * Null: the system ended the page.
 * `onDownloaded`: a file the page downloaded, fetched signed in, for the caller to share or keep, or why it didn't come.
 * Until what it gives back ends, the page asking for that file again is a double tap, and brings no other.
 * (On Android the native module takes the WebView's downloads from react-native-webview, which
 * would put them in the phone's Downloads by itself: modules/tucano-pin takeDownloads.)
 */
export function ServerWebView(props: ServerWebViewProps) {
  const { server, start = null, onShown = () => {}, style } = props;
  const [now, draw] = useState<Now>({ number: 0, start, early: 0, is: 'open' });
  // What an old page still says is told apart from the one there is, also before the next drawing.
  const latest = useRef(now);
  const put = (next: Now) => {
    latest.current = next;
    draw(next);
  };
  const another = (early: number, at = latest.current.start) => put({ number: latest.current.number + 1, start: at, early, is: 'open' });

  const ended = (number: number, at: string, soon: boolean) => {
    const was = latest.current;
    if (was.number !== number || was.is !== 'open') return;
    onShown(null);
    // Another one in the background would only be ended too, and none of those is the page's doing.
    if (AppState.currentState === 'background') return put({ ...was, start: at, is: 'away' });
    const early = soon ? was.early + 1 : 0;
    if (early < PAGES) another(early, at);
    else put({ ...was, start: at, is: 'stopped' });
  };

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && latest.current.is === 'away') another(latest.current.early);
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (now.is === 'away') return <View style={[{ flex: 1 }, style]} />;
  if (now.is === 'stopped') {
    return (
      <View accessibilityLiveRegion="polite" style={[{ flex: 1, justifyContent: 'center' }, style]}>
        <YouUnavailable title={t('Esta página fechou e não voltou sozinha.')} icon={Icons.Refresh} action={t('Tentar de novo')} onAction={() => another(0)} />
      </View>
    );
  }
  return (
    <Page
      key={now.number}
      {...props}
      start={now.start}
      again={now.number > 0}
      onEnded={(at, soon) => ended(now.number, at, soon)}
      onSignedOut={() => {
        if (latest.current.number === now.number) put({ ...latest.current, is: 'stopped' });
      }}
    />
  );
}

/**
 * One page, from its sign-in until it ends. `again`: another one was there before it.
 * `onEnded`: where it was, and whether it ended soon after it showed.
 */
function Page({
  server,
  token,
  start = null,
  again,
  onOpenWindow = () => {},
  onShown = () => {},
  onDownloaded = () => {},
  onEnded,
  onSignedOut,
  style,
}: ServerWebViewProps & { again: boolean; onEnded: (at: string, soon: boolean) => void; onSignedOut: () => void }) {
  const web = useRef<WebView<object>>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  const latest = useRef({ onOpenWindow, onShown, onDownloaded });
  latest.current = { onOpenWindow, onShown, onDownloaded };
  const hasPage = useRef(false);
  // Where another page opens when this one ends. Null: a download took its place, and isn't asked for again by itself.
  const at = useRef<string | null>(start ?? home(server));
  const since = useRef<number | null>(null); // when it first showed something
  const door = useRef<string | null>(null); // the address of a page of this app's own that signs in: never where it was
  const key = useRef(token);
  const [canGoBack, setCanGoBack] = useState(false);
  // Nothing until it's held to its certificate (a computer at home), then the sign-in and the page.
  const [source, setSource] = useState<WebViewSource | null>(null);

  // Each file the page asked for and the person isn't done with, by its address, or by what it is when the page made it: for the
  // screen and session that asked for it last.
  const asked = useRef(new Map<string, typeof onDownloaded>()).current;
  // Downloads: a file an agent made, fetched signed in, then offered to share or save.
  const take = async (url: string, disposition: string | null, mime: string | null) => {
    const by = latest.current.onDownloaded;
    const made = url.startsWith('blob:') ? await pageFile(url, server.origin, (what) => askPage(box.current, what)) : null;
    const file = made === null || made instanceof NotSaved ? url : made.same;
    const again = asked.has(file);
    asked.set(file, by);
    if (again) return;
    if (!hasPage.current) at.current = null;
    const came = made === null ? await download(server, key.current, url, disposition, mime) : made instanceof NotSaved ? made : await bring(made);
    const offered = asked.get(file)?.(came);
    if (!hasPage.current) latest.current.onShown(url);
    await offered;
    asked.delete(file);
  };

  // Made once, as the Kotlin's factory: a new page is a new Page (a key), so one that takes the place of another is
  // given its downloads, its certificate and its sign-in as the first was, in this order.
  useEffect(() => {
    let live = true;
    let stopDownloads: (() => void) | null = null;
    void (async () => {
      // Downloads come here (Android), not to the phone's Downloads folder: fetched signed in, then shared.
      if (Platform.OS === 'android') {
        for (let i = 0; i < 10 && live && stopDownloads == null; i++) {
          stopDownloads = await takeDownloads(box.current, (url, disposition, mime) => void take(url, disposition, mime));
          if (stopDownloads == null) await delay(32);
        }
        if (!live) stopDownloads?.();
      }
      if (server.pin != null) {
        // The native view may come a frame after the commit: a few tries.
        for (let i = 0; i < 10 && live; i++) {
          if (await pinWebView(box.current)) break;
          await delay(32);
        }
      }
      if (!live) return;
      // The person may have signed out since the first page: the cookie would go back in after them.
      const kept = again ? Secrets.get(server.id) : token;
      if (kept == null) return onSignedOut();
      key.current = kept;
      const signed = await signIn(server, kept, start);
      if (!live) return;
      if ('html' in signed) door.current = signed.baseUrl ?? null;
      setSource(signed);
    })();
    return () => {
      live = false;
      stopDownloads?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back inside the page while it can go back; past its first page, back leaves it.
  useEffect(() => {
    if (!canGoBack) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, [canGoBack]);

  const shouldStart = (request: ShouldStartLoadRequest): boolean => {
    // Frames inside the page (an agent's page in the panel) follow the page's own policy.
    if (request.isTopFrame === false) return true;
    const url = request.url;
    // The empty page a WebView starts on (and the sign-in, made at the server's address).
    if (url === 'about:blank') return true;
    switch (Navigation.decide(url, server.origin)) {
      case 'stay':
        return true;
      case 'outside':
        openOutside(url);
        return false;
      default:
        return false;
    }
  };

  // window.open: the server's previews in a sheet of their own (same sign-in); the web, outside.
  const openWindow = (e: WebViewOpenWindowEvent) => {
    const url = e.nativeEvent.targetUrl;
    if (!url || url === 'about:blank') return;
    switch (Navigation.decide(url, server.origin)) {
      case 'stay':
        latest.current.onOpenWindow(url);
        break;
      case 'outside':
        openOutside(url);
        break;
      default:
        break;
    }
  };

  // The page it went to. A download is none: its address comes in no such event (RNCWebViewClient's doUpdateVisitedHistory).
  const shows = (e: WebViewNavigationEvent) => {
    const url = e.nativeEvent.url;
    if (url === 'about:blank') return;
    hasPage.current = true;
    since.current ??= performance.now();
    if (url !== door.current && Navigation.decide(url, server.origin) === 'stay') {
      door.current = null;
      at.current = url;
    }
    latest.current.onShown(url);
  };

  // One that never showed anything ended soon, however long that took.
  const gone = () => {
    if (at.current !== null) onEnded(at.current, since.current === null || performance.now() - since.current < SOON);
  };

  return (
    // The view around it is what the native side finds: the ref of a WebView only has its commands.
    <View ref={box} collapsable={false} style={{ flex: 1 }}>
      <WebView<object>
        ref={web}
        // The page's 100% is the view's height.
        style={[{ flex: 1 }, style]}
        source={source ?? undefined}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback
        setSupportMultipleWindows
        javaScriptCanOpenWindowsAutomatically
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        thirdPartyCookiesEnabled={false}
        sharedCookiesEnabled={false}
        // The page's own errors, in a debug build's inspector (chrome://inspect, Safari's Develop).
        webviewDebuggingEnabled={__DEV__}
        // The microphone, for dictation: the system asks the person the first time (iOS asks per page).
        mediaCapturePermissionGrantType="prompt"
        onShouldStartLoadWithRequest={shouldStart}
        onOpenWindow={openWindow}
        onFileDownload={(e: FileDownloadEvent) => void take(e.nativeEvent.downloadUrl, null, null)}
        onLoadStart={shows}
        onNavigationStateChange={(n: WebViewNavigation) => setCanGoBack(n.canGoBack)}
        // The WebView's own error page stays, as the Kotlin's (no overlay of the library's).
        onError={(e: WebViewErrorEvent) => e.preventDefault()}
        onRenderProcessGone={gone}
      />
    </View>
  );
}

/** The server's first page. */
function home(server: Server): string {
  return server.origin.replace(/\/+$/, '') + '/';
}

/** Out of the app, to the browser (or mail). (YouForms' youOpenOutside) */
function openOutside(url: string): void {
  void Linking.openURL(url).catch(() => {});
}

/**
 * Signed in the way the server's own link would: its cookie, so the token is in no address.
 *
 * On Android, as the Kotlin: the cookie set in the CookieManager (HttpOnly) before loading the page.
 * Where nothing native sets cookies (iOS), the WebView first opens a page of its own made at the
 * server's address (loadDataWithBaseURL / loadHTMLString) that writes the cookie and goes on to the
 * page in its place (location.replace: the sign-in is not in the history); that one can't be HttpOnly.
 * (The server's own `?token=` link only takes the owner's token: a phone's key there counts as a wrong guess.)
 */
async function signIn(server: Server, token: string, start: string | null): Promise<WebViewSource> {
  const base = home(server);
  const https = parseURI(base)?.scheme?.toLowerCase() === 'https';
  if (TucanoPin.hasNativeCookies) {
    let cookie = `tucano=${token}; Path=/; Max-Age=${365 * 86400}; HttpOnly`;
    if (https) cookie += '; Secure';
    if (await TucanoPin.setCookie(base, cookie)) return { uri: start ?? base };
  }
  let cookie = `tucano=${token}; Path=/; Max-Age=${365 * 86400}`;
  if (https) cookie += '; Secure';
  const script = `document.cookie=${literal(cookie)};location.replace(${literal(start ?? base)});`;
  return { html: `<!doctype html><html><head><meta charset="utf-8"><script>${script}</script></head><body></body></html>`, baseUrl: base };
}

/** A string as a JavaScript literal that can't close the <script> it's in. */
function literal(s: string): string {
  return JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

type NetworkingCookies = TurboModule & { readonly clearCookies: (callback: (result: boolean) => void) => void };

/**
 * Forgetting a server: its page's sign-in. (ServerWebView.forget)
 *
 * On Android that one cookie expires in the CookieManager, as the Kotlin did. Without a native
 * cookie API (iOS), RN's networking clears them all; a new sign-in overwrites it anyway.
 */
export function forgetServerPage(server: Server): void {
  const base = home(server);
  if (TucanoPin.hasNativeCookies) {
    void TucanoPin.setCookie(base, 'tucano=; Path=/; Max-Age=0');
    return;
  }
  try {
    const networking = TurboModuleRegistry.get<NetworkingCookies>('Networking');
    networking?.clearCookies(() => {});
  } catch {}
}

// Servers.forget calls it (Kotlin's Servers.kt reaches into screens/WebView): set from here.
Servers.forgetPage = forgetServerPage;

/** What a file is, by its extension (Android's MimeTypeMap, for the files the app shares). */
const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml',
  bmp: 'image/bmp', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  ogg: 'audio/ogg', pdf: 'application/pdf', zip: 'application/zip', json: 'application/json', csv: 'text/csv', txt: 'text/plain',
  md: 'text/markdown', html: 'text/html', htm: 'text/html', xml: 'text/xml', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', js: 'text/javascript', css: 'text/css',
};

/** A file's type by its name's extension, or null when it isn't known. */
export function mimeTypeOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return null;
  return MIME[name.slice(dot + 1).toLowerCase()] ?? null;
}

function extensionOf(mime: string): string | null {
  const m = mime.split(';')[0].trim().toLowerCase();
  for (const [ext, type] of Object.entries(MIME)) if (type === m) return ext;
  return null;
}

/** Android's Uri.decode: %XX as UTF-8, anything that isn't one kept as it is. */
function uriDecode(s: string): string {
  return s.replace(/(%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** Android's URLUtil.guessFileName: the name the server gave, or the address's, with an extension for its type. */
function guessFileName(url: string, disposition: string | null, mime: string | null): string {
  let name: string | null = null;
  if (disposition != null) {
    const m = /attachment;\s*filename\s*=\s*("?)([^"]*)\1\s*$/i.exec(disposition);
    if (m) {
      const n = m[2];
      const slash = n.lastIndexOf('/') + 1;
      name = slash > 0 ? n.slice(slash) : n;
    }
  }
  if (name == null) {
    let decoded = uriDecode(url);
    const q = decoded.indexOf('?');
    if (q > 0) decoded = decoded.slice(0, q);
    if (!decoded.endsWith('/')) {
      const slash = decoded.lastIndexOf('/') + 1;
      if (slash > 0) name = decoded.slice(slash);
    }
  }
  if (name == null || name.length === 0) name = 'downloadfile';
  const dot = name.indexOf('.');
  if (dot < 0) {
    let ext: string | null = null;
    if (mime != null) {
      ext = extensionOf(mime);
      if (ext == null && mime.toLowerCase().startsWith('text/')) ext = mime.toLowerCase().startsWith('text/html') ? 'html' : 'txt';
    }
    name += '.' + (ext ?? 'bin');
  } else if (mime != null) {
    // The type says otherwise (a page served as a .php): the type's extension.
    const last = name.lastIndexOf('.');
    const byName = MIME[name.slice(last + 1).toLowerCase()];
    const typeExt = extensionOf(mime);
    if (byName != null && typeExt != null && byName !== mime.split(';')[0].trim().toLowerCase()) name = name.slice(0, last) + '.' + typeExt;
  }
  return name;
}

/** A file the page made, into the cache, whole, or why it didn't come. */
async function bring(made: PageFile): Promise<Written | NotSaved> {
  const written = await writePieces(made.name, (put) => made.bring(put)).catch(() => null);
  return written ?? new NotSaved('failed');
}

/** A file of the page's, fetched with the page's sign-in into the cache, whole, or why it didn't come. */
async function download(server: Server, token: string, url: string, disposition: string | null, mime: string | null): Promise<Written | NotSaved> {
  const failed = new NotSaved('failed');
  try {
    const name = (guessFileName(url, disposition, mime) || 'file').replace(/\//g, '_');
    if (url.startsWith('data:')) {
      const comma = url.indexOf(',');
      const meta = url.substring(5, Math.max(comma, 5));
      const payload = url.substring(comma + 1);
      return meta.endsWith(';base64') ? writeExport(name, payload, { encoding: 'base64' }) : writeExport(name, uriDecode(payload));
    }
    if (parseURI(url) == null) return failed;
    // Only what is at the server's own address gets the key, which follows no redirect (the system's networking holds a computer at home to its pin).
    const own = Navigation.sameOrigin(url, server.origin);
    // A page an agent serves has a sign-in of its own, a cookie that the phone keeps for that address alone: it goes with the phone's cookies, and nowhere else.
    const signed = own
      ? { headers: { Cookie: `tucano=${token}` }, redirect: 'manual' as const, credentials: 'omit' as const }
      : Navigation.isPreviewDoor(url, server.origin) ? { redirect: 'manual' as const } : { credentials: 'omit' as const };
    // The cookie jar follows host and path across ports. Use only the credential selected above. A minute in which nothing of it comes ends it (Link.bring).
    const r = await Http.default.request({ method: 'GET', url, ...signed, as: 'bytes', timeout: 3_600_000, quiet: 60_000 }).catch(() => null);
    // Of any other address, its connection and its refusals say nothing of this server's.
    if (r === null) return own ? new NotSaved('offline') : failed;
    if (r.status < 200 || r.status > 299) return (own ? NotSaved.of(r.status) : null) ?? failed;
    return writeExport(name, r.bytes);
  } catch {
    return failed;
  }
}

/** The chooser is up with a file of ours, over the whole app. It ends with whether the person was told that it didn't open. */
let choosing: Promise<boolean> | null = null;

/**
 * Offering files to share or save (the iPhone's share sheet): the system's chooser. (ShareSheet)
 * expo-sharing offers one file at a time: several go one after another. A second tap, with the chooser up, offers nothing.
 * `say`: what to tell the person when it doesn't open. One closed with nothing chosen did open: there is nothing to tell.
 */
export async function shareFiles(files: File[], here: () => boolean, say: (why: string) => void): Promise<void> {
  if (files.length === 0 || choosing !== null || !here()) return;
  const now = offer(files, here, say);
  choosing = now;
  try {
    await now;
  } finally {
    choosing = null;
  }
}

async function offer(files: File[], here: () => boolean, say: (why: string) => void): Promise<boolean> {
  try {
    if (!(await Sharing.isAvailableAsync())) throw new Error('No chooser on this phone');
    for (const f of files) {
      if (!here()) break;
      await Sharing.shareAsync(f.uri, { mimeType: mimeTypeOf(f.name) ?? '*/*' });
    }
    return false;
  } catch {
    if (!here()) return false;
    // Once one failed to open, expo-sharing may refuse every other until the app's process ends, which leaving by Back doesn't do.
    say(t('Não consegui abrir as opções de compartilhar. Tente de novo. Se continuar assim, feche o app na lista de apps recentes e abra de novo.'));
    return true;
  }
}

/**
 * What came from a page of the server's (`onDownloaded`, and the button over it), offered as `shareFiles` does, or why it
 * didn't come. There can be several: each waits for the chooser to be done with the one before, and where that one said it
 * doesn't open, no other says it again. One that is offered to no one doesn't stay.
 */
export async function shareDownload(came: Written | NotSaved, here: () => boolean, say: (why: string) => void): Promise<void> {
  let told = false;
  while (choosing !== null) told = await choosing;
  if (came instanceof NotSaved) {
    if (here()) say(came.why);
  } else if (told || !here()) came.erase();
  else await shareFiles([came.file], here, say);
}
