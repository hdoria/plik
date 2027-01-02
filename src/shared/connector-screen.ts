// What a connected service's own interface (MCP Apps, docs/adr/0011) may say to
// the app around it, and the cage its page runs in: a frame with no origin of
// its own, no web request and no way out but messages to the window that shows it
// (renderer/src/components/ConnectorScreen.tsx). The page is the service's: it
// is never trusted, and nothing it says counts as the person's yes.

export const SCREEN_LIMITS = {
  // At the same time, from one card and for one person.
  atOnce: 3,
  // What one opening of a card may ask of the service.
  calls: 50,
  height: 520,
  // One message from the page, as JSON.
  message: 64_000,
  // Messages in ten seconds. Past this the card closes.
  messages: 200,
  // The page itself, in bytes.
  page: 1_000_000,
  // What one person's cards may ask of every service, in a minute.
  perMinute: 60,
  // What a tool answers to the page, as JSON.
  result: 256_000,
} as const;

// The code of a refusal after which no other try helps: the card closes.
export const SCREEN_CLOSED = "screen-closed";

// As a header, on top of the frame's own sandbox attribute: scripts run, and
// reach nothing. Forms work inside the page; none of them goes anywhere.
const RULES =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; webrtc 'block'";
export const SCREEN_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "content-security-policy": `${RULES}; frame-ancestors 'self'; sandbox allow-scripts allow-forms`,
  "content-type": "text/html; charset=utf-8",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), usb=(), serial=(), hid=(), payment=()",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-dns-prefetch-control": "off",
};
export const SCREEN_SANDBOX = "allow-scripts allow-forms";

// The app's own page as a server gives it: its frames hold pages of that server
// and no other. This computer's ports are for the panel of the desktop app, and
// a service's page could go there with what it read.
export const servedFrames = (html: string): string =>
  html.replace(
    "frame-src tucano: http://127.0.0.1:*",
    "frame-src 'self' tucano:"
  );

// Where one opening's page is, for the one frame it was opened for.
const SCREEN_PATH = "/connector-screen/";
const SCREEN_ID = /^[\da-f-]{36}$/u;
export const screenPath = (id: string): string => `.${SCREEN_PATH}${id}`;
export const screenIdOf = (path: string): string | undefined => {
  const id = path.startsWith(SCREEN_PATH) ? path.slice(SCREEN_PATH.length) : "";
  return SCREEN_ID.test(id) ? id : undefined;
};

// What our own words in the page tell the window around it: that it loaded, that
// it went away, that somebody touched it or pressed a key that answers a form,
// and Escape, which a frame keeps to itself, as the way back to the
// conversation. Each opening has a key of its own, gone from the page before
// the service's words start: they can't say any of this.
const CARD = "ui/notifications/card";
const CARD_NEWS = ["gone", "here", "leave", "touched", "typed"] as const;
export type CardNews = (typeof CARD_NEWS)[number];

// Before anything of the service's, whatever it writes. It also takes peer
// connections away from the page, which the policy asks for and browsers don't
// do. A frame that the page makes still has them (docs/adr/0011). Strict, or an
// error's stack would hand these functions to the page, with the key in them;
// and an event is read as the browser made it, whatever the page put in the
// place of its parts.
const kit = (key: string): string => `<!doctype html><script>(() => {
  "use strict"
  document.currentScript.remove()
  const { apply } = Reflect
  const part = (made, name) => {
    const { get } = Object.getOwnPropertyDescriptor(made.prototype, name)
    return (e) => apply(get, e, [])
  }
  const type = part(Event, "type")
  const target = part(Event, "target")
  const pressed = part(KeyboardEvent, "key")
  const repeats = part(KeyboardEvent, "repeat")
  for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport"]) {
    try { Object.defineProperty(window, k, { value: undefined, writable: false, configurable: false }) } catch {}
  }
  const up = window.parent
  const tell = (what) => up.postMessage({ jsonrpc: "2.0", method: ${JSON.stringify(CARD)}, params: { key: ${JSON.stringify(key)}, what } }, "*")
  const on = (event, what) => addEventListener(event, (e) => {
    const said = e.isTrusted && type(e) === event && what(e)
    if (said) tell(said)
  }, true)
  on("load", (e) => target(e) === document && "here")
  on("pagehide", () => "gone")
  // A finger that scrolls over it ends in neither.
  on("mousedown", () => "touched")
  on("pointerup", () => "touched")
  on("keydown", (e) => {
    const key = pressed(e)
    if (key === "Escape") return "leave"
    if (!repeats(e) && (key === "Enter" || key === " ")) return "typed"
  })
})()</script>
`;
export const screenPage = (page: string, key: string): string =>
  kit(key) + page;

// A tool's answer as the page gets it.
export interface ScreenResult {
  content: unknown[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}
// What opening a card brings: where its page is, once, and the reading it is
// about, made again.
export interface OpenedScreen {
  arguments: Record<string, unknown>;
  // What only our own words in that page know.
  key: string;
  page: string;
  // The tools its page may call that only read: they leave no request behind.
  reads: string[];
  result: ScreenResult;
}
// What its page asked for: done, or waiting for the person, by the request's id.
export type ScreenAnswer = { approval: string } | { result: ScreenResult };

// ---------- what the page says ----------

export type ScreenId = number | string;
export type ScreenMessage =
  | {
      kind: "call";
      id: ScreenId;
      tool: string;
      arguments: Record<string, unknown>;
    }
  | { kind: "card"; key: string; news: CardNews }
  | { kind: "display"; id: ScreenId }
  // Too much of it to read.
  | { kind: "heavy" }
  | { kind: "initialize"; id: ScreenId }
  | { kind: "ping"; id: ScreenId }
  | { kind: "ready" }
  | { kind: "size"; height: number }
  // Asked for, and not something a card does.
  | { kind: "unknown"; id: ScreenId };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is ScreenId =>
  (typeof v === "number" && Number.isSafeInteger(v)) ||
  (typeof v === "string" && v.length <= 100);

// A message is a copy, and may hold what JSON doesn't: a cycle, a BigInt.
const plain = (
  data: unknown
): Record<string, unknown> | "heavy" | undefined => {
  try {
    const text = JSON.stringify(data) as string | undefined;
    if (text === undefined) {
      return undefined;
    }
    if (text.length > SCREEN_LIMITS.message) {
      return "heavy";
    }
    const said: unknown = JSON.parse(text);
    return isObject(said) ? said : undefined;
  } catch {
    return undefined;
  }
};

const notified = (
  method: string,
  params: Record<string, unknown>
): ScreenMessage | undefined => {
  if (method === "ui/notifications/initialized") {
    return { kind: "ready" };
  }
  const { height, key, what } = params;
  const news = CARD_NEWS.find((one) => one === what);
  if (method === CARD) {
    return typeof key === "string" && news !== undefined
      ? { key, kind: "card", news }
      : undefined;
  }
  return method === "ui/notifications/size-changed" &&
    typeof height === "number" &&
    Number.isFinite(height)
    ? { height, kind: "size" }
    : undefined;
};

// Undefined: nothing that a card answers.
export function screenMessage(data: unknown): ScreenMessage | undefined {
  const said = plain(data);
  if (said === "heavy") {
    return { kind: "heavy" };
  }
  if (said?.jsonrpc !== "2.0" || typeof said.method !== "string") {
    return undefined;
  }
  const params = isObject(said.params) ? said.params : {};
  if (!("id" in said)) {
    return notified(said.method, params);
  }
  const { id, method } = said;
  if (!isId(id)) {
    return undefined;
  }
  if (method === "ui/initialize") {
    return { id, kind: "initialize" };
  }
  if (method === "ping") {
    return { id, kind: "ping" };
  }
  if (method === "ui/request-display-mode") {
    return { id, kind: "display" };
  }
  const args = params.arguments ?? {};
  return method === "tools/call" &&
    typeof params.name === "string" &&
    isObject(args)
    ? { arguments: args, id, kind: "call", tool: params.name }
    : { id, kind: "unknown" };
}

// ---------- what it is told ----------

const PROTOCOL = "2026-01-26";
type Message = Record<string, unknown>;

export const screenAnswer = (id: ScreenId, result: unknown): Message => ({
  id,
  jsonrpc: "2.0",
  result,
});
// JSON-RPC's own: no such method.
export const screenRefusal = (id: ScreenId): Message => ({
  error: { code: -32_601, message: "Not available here" },
  id,
  jsonrpc: "2.0",
});
const screenNews = (method: string, params: unknown): Message => ({
  jsonrpc: "2.0",
  method,
  params,
});

export const screenWelcome = (
  id: ScreenId,
  at: { dark: boolean; locale: string; product: string }
): Message =>
  screenAnswer(id, {
    hostCapabilities: { serverTools: {} },
    hostContext: {
      availableDisplayModes: ["inline"],
      containerDimensions: { maxHeight: SCREEN_LIMITS.height },
      displayMode: "inline",
      locale: at.locale,
      platform: "web",
      theme: at.dark ? "dark" : "light",
    },
    hostInfo: { name: at.product, version: "1.0.0" },
    protocolVersion: PROTOCOL,
  });
export const screenTheme = (dark: boolean): Message =>
  screenNews("ui/notifications/host-context-changed", {
    theme: dark ? "dark" : "light",
  });
// What it opened with, in the order the extension asks for.
export const screenOpening = ({
  arguments: args,
  result,
}: OpenedScreen): Message[] => [
  screenNews("ui/notifications/tool-input", { arguments: args }),
  screenNews("ui/notifications/tool-result", result),
];
// A call that got no answer of the service's, in words of ours.
export const screenSaid = (text: string, failed: boolean): ScreenResult => ({
  content: [{ text, type: "text" }],
  ...(failed ? { isError: true } : {}),
});
