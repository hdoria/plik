// This browser told of what arrives while the app is closed
// (docs/postgres-push.md): whether it can be, its subscription, and what the
// server keeps of it. The worker is /sw.js (src/server/push-worker.ts). The
// desktop app has no such service: its page is told down its own line, and has
// the app show it (src/preload/server.ts).
import { L, lang } from "../../shared/lang";
import type { PushLevel, PushNote, PushSubscribed } from "../../shared/push";
import { inTheApp } from "./call-devices";
import { call } from "./rpc";
import { serves } from "./served";

// What the desktop app draws of a notice.
type Shown = Pick<PushNote, "again" | "body" | "tag" | "title">;

// Why this browser can't be told, or that it can.
export type PushPlace =
  | "blocked"
  | "insecure"
  | "install"
  | "outdated"
  | "ready"
  | "unsupported";

export const offersPush = (): boolean => serves("webPush", "setWebPush");

// What the desktop app does for this page, when it does. One from before shows
// none of these notices.
function inApp(
  what: "front" | "tell"
): ((note?: Shown) => unknown) | undefined {
  const desktop: unknown = Reflect.get(window, "tucanoDesktop");
  const does: unknown =
    typeof desktop === "object" && desktop !== null
      ? Reflect.get(desktop, what)
      : undefined;
  return typeof does === "function"
    ? (...said): unknown => Reflect.apply(does, desktop, said)
    : undefined;
}

// An iPad says it is a Mac, one with a touch screen.
const isIos = (): boolean =>
  /iPhone|iPad|iPod/u.test(navigator.userAgent) ||
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

export function pushPlace(): PushPlace {
  if (inTheApp()) {
    return inApp("tell") === undefined ? "outdated" : "ready";
  }
  if (!window.isSecureContext) {
    return "insecure";
  }
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    // An iPhone only has them once the page is on its Home Screen.
    return isIos() ? "install" : "unsupported";
  }
  return Notification.permission === "denied" ? "blocked" : "ready";
}

export const pushAllowed = (): boolean =>
  pushPlace() === "ready" &&
  (inTheApp() || Notification.permission === "granted");

// What the computer did with the last notice of the desktop app, as the app
// says: nothing else tells whether they are allowed.
let system: unknown;
export const pushRefused = (): boolean => system === "refused";

async function shows(note: Shown): Promise<boolean> {
  system = await inApp("tell")?.(note);
  return !pushRefused();
}

const bytesOf = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(
    atob(key.replaceAll("-", "+").replaceAll("_", "/")),
    (char) => char.codePointAt(0) ?? 0
  );

const sameKey = (one: PushSubscription, key: Uint8Array): boolean => {
  const own = one.options.applicationServerKey;
  if (own === null) {
    return false;
  }
  const bytes = new Uint8Array(own);
  return bytes.length === key.length && bytes.every((b, i) => b === key[i]);
};

// One change at a time: an opening that finds nothing to be told of must not
// undo what the person just chose.
let last: Promise<unknown> = Promise.resolve();
async function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const before = last;
  const work = (async () => {
    try {
      await before;
    } catch {
      // Whoever asked for that one was told.
    }
    return await job();
  })();
  last = work;
  return await work;
}

// This server's worker. In a folder of an address, where it has none yet the
// browser answers with the one at the root: another system's, not to be touched.
const ours = async (): Promise<ServiceWorkerRegistration | undefined> => {
  const worker = await navigator.serviceWorker.getRegistration("./");
  const folder = new URL("./", window.location.href).href;
  return worker?.scope === folder ? worker : undefined;
};

const mine = async (): Promise<PushSubscription | undefined> => {
  const worker = await ours();
  return (await worker?.pushManager.getSubscription()) ?? undefined;
};

// Subscribed with this server's key, again if it had another's: an address
// made for one key takes no message signed with another.
async function subscribed(publicKey: string): Promise<PushSubscribed> {
  const { pushManager } = await navigator.serviceWorker.register("./sw.js");
  await navigator.serviceWorker.ready;
  const key = bytesOf(publicKey);
  let had = await pushManager.getSubscription();
  if (had && !sameKey(had, key)) {
    await had.unsubscribe();
    had = null;
  }
  const now =
    had ??
    (await pushManager.subscribe({
      applicationServerKey: key,
      userVisibleOnly: true,
    }));
  const { endpoint = "", keys = {} } = now.toJSON();
  const { auth = "", p256dh = "" } = keys;
  return { auth, endpoint, p256dh };
}

async function listen(
  level: Exclude<PushLevel, "off">,
  publicKey: string
): Promise<void> {
  if (inTheApp()) {
    await call("setWebPush", { desktop: true, lang: lang(), level });
    return;
  }
  const address = await subscribed(publicKey);
  await call("setWebPush", { ...address, lang: lang(), level });
}

// What this device is told of now. A browser that stopped allowing it is told
// of nothing, whatever the server still keeps.
export async function pushLevel(): Promise<PushLevel> {
  const { level } = await call("webPush");
  return pushAllowed() ? level : "off";
}

async function unsubscribe(): Promise<void> {
  if (!inTheApp()) {
    const had = await mine();
    await had?.unsubscribe();
  }
}

// The desktop app has nobody to ask: it shows one, which also says what they
// look like here.
async function allowed(previous?: PushLevel): Promise<boolean> {
  if (!inTheApp()) {
    return (await Notification.requestPermission()) === "granted";
  }
  return (
    (previous !== "off" && system === "shown") ||
    (await shows({
      again: true,
      body: L("ui.pushCard.sample"),
      tag: "sample",
      title: document.title,
    }))
  );
}

// Changed by the person, from a click: only there may a browser ask whether it
// is allowed. False when they, or the browser, said no.
export async function choosePush(level: PushLevel): Promise<boolean> {
  if (level === "off") {
    await inTurn(async () => {
      await call("setWebPush", { level });
      await unsubscribe();
    });
    return true;
  }
  const desktop = inTheApp();
  if (!desktop && !(await allowed())) {
    return false;
  }
  return await inTurn(async () => {
    const { publicKey, level: previous } = await call("webPush");
    if (desktop && !(await allowed(previous))) {
      return false;
    }
    await listen(level, publicKey);
    return true;
  });
}

// On each opening, and once the language changes: the browser may have a new
// address, and a device signed out of here has nothing more to be told. One that
// is told but has no worker here chose it before the server moved into this
// folder: its notices still wake the worker at the root, another system's now,
// until this one takes their place.
async function refreshed(): Promise<void> {
  if (!offersPush() || !pushAllowed()) {
    return;
  }
  const { level, publicKey } = await call("webPush");
  if (level === "off") {
    await unsubscribe();
    return;
  }
  await listen(level, publicKey);
}

export async function refreshPush(): Promise<void> {
  try {
    await inTurn(refreshed);
  } catch {
    // The next opening tries again.
  }
}

// The server tells this device nothing more until it hears that one was taken,
// or this page has another line: an answer lost on the way is given again.
const AGAIN_MS = [2000, 10_000, 30_000, 60_000, 120_000];
async function took(id: string, tries = 0): Promise<void> {
  try {
    await call("noticeTaken", { id });
  } catch {
    const wait = AGAIN_MS[tries];
    if (wait !== undefined) {
      setTimeout(() => {
        void took(id, tries + 1);
      }, wait);
    }
  }
}

// One came for this page, in the desktop app. `open`: the conversation on
// screen, which is read as it comes while the window is the one in use.
export async function noticeArrived(
  { id, note }: { id: string; note: PushNote },
  open: string | undefined
): Promise<void> {
  void took(id);
  const reading =
    open !== undefined &&
    "conversationId" in note &&
    note.conversationId === open;
  if (reading && (await inApp("front")?.()) === true) {
    return;
  }
  await shows(note);
}
