import { requireOptionalNativeModule } from 'expo';
import type { ComponentRef } from 'react';
import { findNodeHandle, Platform, type View } from 'react-native';

/**
 * Certificate pinning for a Tucano on a computer at home (android/core Pin.kt), done natively: the
 * app's one OkHttp client (fetch, XMLHttpRequest, WebSocket) holds each place that has a pin to the
 * certificate whose fingerprint the QR code carried, and leaves every other place to the system.
 * On iOS and the web there is nothing native here: these do nothing.
 */
type Native = {
  setPins(pins: Record<string, string>): void;
  pinWebView(tag: number): Promise<boolean>;
  takeDownloads(tag: number): Promise<boolean>;
  askPage(tag: number, expression: string): Promise<string | null>;
  setCookie(url: string, cookie: string): Promise<boolean>;
  copyLink(link: string): void;
  copiedLink(): { since: Moment; now: Moment } | null;
  clearCopiedLink(at: number, boot: number): void;
  addListener(event: 'onDownload', listener: (e: DownloadEvent) => void): { remove(): void };
  addListener(event: 'onNetwork', listener: (e: { network: string | null }) => void): { remove(): void };
};

/** How long the phone had been on (ms, asleep too), the `boot`th time it was turned on: a clock no one sets. */
type Moment = { readonly at: number; readonly boot: number };

/** A download a WebView handed over: the address, and what the server said it is. */
export type DownloadEvent = { tag: number; url: string; disposition: string | null; mime: string | null };

const native: Native | null = Platform.OS === 'android' ? requireOptionalNativeModule<Native>('TucanoPin') : null;

/**
 * Every place with a pin: "host:port" (a host alone means 443) → its certificate's fingerprint,
 * base64url(sha256(DER)) without padding (the QR code's `fp`). Replaces the ones before.
 */
export function setPins(pins: Record<string, string>): void {
  native?.setPins(pins);
}

/**
 * A react-native-webview (the ref of the View it is in, or a native tag) told to take the pinned certificate of the
 * place it loads, as the Kotlin WebView's onReceivedSslError did (Pin.answer). Call it once the
 * WebView is mounted and before it loads a pinned server's page (a page that already failed has to
 * be loaded again). Resolves whether it was done.
 */
export async function pinWebView(view: number | ComponentRef<typeof View> | null | undefined): Promise<boolean> {
  if (!native || view == null) return false;
  const tag = typeof view === 'number' ? view : findNodeHandle(view);
  if (tag == null) return false;
  try {
    return await native.pinWebView(tag);
  } catch {
    return false;
  }
}

/**
 * A react-native-webview (the ref of the View it is in) whose downloads come to `onDownload` instead of going to the
 * phone's Downloads folder by themselves (Android), as the Kotlin's WebView's download listener.
 * Call it once the WebView is mounted. Returns what stops listening, or null where it wasn't done
 * (iOS, or no WebView there yet): there react-native-webview's onFileDownload stays.
 */
export async function takeDownloads(
  view: number | ComponentRef<typeof View> | null | undefined,
  onDownload: (url: string, disposition: string | null, mime: string | null) => void,
): Promise<(() => void) | null> {
  if (!native || view == null) return null;
  const tag = typeof view === 'number' ? view : findNodeHandle(view);
  if (tag == null) return null;
  const sub = native.addListener('onDownload', (e) => {
    if (e.tag === tag) onDownload(e.url, e.disposition ?? null, e.mime ?? null);
  });
  try {
    if (await native.takeDownloads(tag)) return () => sub.remove();
  } catch {}
  sub.remove();
  return null;
}

/**
 * What an expression is worth, as JSON, in the page that a react-native-webview (the ref of the View it is in) has now
 * (Android): asked once, and the page gets nothing to call back with. Null where no page answered.
 */
export async function askPage(view: number | ComponentRef<typeof View> | null | undefined, expression: string): Promise<string | null> {
  if (!native || view == null) return null;
  const tag = typeof view === 'number' ? view : findNodeHandle(view);
  if (tag == null) return null;
  try {
    return await native.askPage(tag, expression);
  } catch {
    return null;
  }
}

/**
 * A cookie for an address in the CookieManager the WebView reads (Android): the server page's
 * sign-in, HttpOnly, as the Kotlin set it. False where there's nothing native (iOS, web) or it failed.
 */
export async function setCookie(url: string, cookie: string): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.setCookie(url, cookie);
  } catch {
    return false;
  }
}

/**
 * A link that lets someone in, on the clipboard (Android): marked, so the system's preview hides it
 * and the app knows it again. False where there's nothing native (iOS, web), and nothing was copied.
 */
export function copyLink(link: string): boolean {
  if (!native) return false;
  try {
    native.copyLink(link);
    return true;
  } catch {
    return false;
  }
}

/** When the link on the clipboard was copied, and now. Null: it's something else, or the system lets no one look now. */
export function copiedLink(): { since: Moment; now: Moment } | null {
  try {
    return native?.copiedLink() ?? null;
  } catch {
    return null;
  }
}

/** Empties the clipboard, if it still has the link copied then. */
export function clearCopiedLink({ at, boot }: Moment): void {
  try {
    native?.clearCopiedLink(at, boot);
  } catch {}
}

/** Hears which network the phone is on, as it changes (Android): a name for it, and null with none. Returns what stops it. */
export function watchNetwork(heard: (network: string | null) => void): () => void {
  if (!native) return () => {};
  const sub = native.addListener('onNetwork', (e) => heard(e.network ?? null));
  return () => sub.remove();
}

/** Whether cookies can be set natively here (Android). */
export const hasNativeCookies = native != null;

export default { setPins, pinWebView, takeDownloads, askPage, setCookie, hasNativeCookies, copyLink, copiedLink, clearCopiedLink, watchNetwork };
