// Signing in by email at the door (docs/adr/0013): the page a browser reads
// when it isn't signed in, POST /sign-in from its forms, and the same in JSON
// for the desktop app.
//
// A browser holds the secret of its request in a cookie another site can
// neither send nor plant, and its forms count only from this origin, so nobody
// signs someone else's browser in as themselves. Every request gets a new
// secret, and so does an address once proved: one planted before opens nothing.
import type { IncomingMessage, ServerResponse } from "node:http";

import { hashSecret } from "../core/people-rules";
import type { Wrong } from "../core/postgres/email-codes";
import type { EmailSignIn, Flow } from "../core/postgres/email-sign-in";
import { KNOWN_MS } from "../core/postgres/known-browsers";
import { inLang, isLang, L } from "../shared/lang";
import type { Lang } from "../shared/lang";
import { signInEmail } from "../shared/sign-in-email";
import type { InviteInfo } from "../shared/types";
import type { PageBrand } from "./brand";
import { forgettingPage } from "./forget-texts";
import { BASE_HEADERS, sameOrigin } from "./guard";
import { browserName, deviceLabel } from "./pair-codes";
import { cookieFor, htmlPage } from "./pair-http";
import { roleLine } from "./people";
import { askedFrom } from "./sign-in-email";
import { signInPage } from "./sign-in-page";
import type { SignInStep } from "./sign-in-page";
import { formText } from "./too-large";

export interface SignInDoor {
  // The link that opens this server's invite in the desktop app.
  appLink?: ((code: string) => string | undefined) | undefined;
  // The folder this server answers in (src/shared/base-path.ts).
  base: string;
  brand: PageBrand;
  // Whether people may come in with the company's account too (docs/adr/0014).
  company: boolean;
  // Unset on a server with no SMTP server: nobody signs in by email there.
  emails?: EmailSignIn | undefined;
  langOf: (req: IncomingMessage, picked: unknown) => Lang;
  // Whoever is signed in on the browser that asks.
  me: (req: IncomingMessage) => Promise<object | undefined>;
}

// The link a visit is about, by its code: one person's invite (`own`), or the
// one for several people (docs/adr/0020).
export interface OpenedLink {
  code: string;
  own: boolean;
}

export interface Visit {
  door: SignInDoor;
  ip: string;
  link?: OpenedLink | undefined;
  req: IncomingMessage;
  res: ServerResponse;
}

type Fields = Partial<
  Record<
    | "about"
    | "changed"
    | "code"
    | "do"
    | "email"
    | "flow"
    | "invite"
    | "lang"
    | "name"
    | "person"
    | "platform"
    | "shown",
    string
  >
>;
const FIELDS = [
  "about",
  "changed",
  "code",
  "do",
  "email",
  "flow",
  "invite",
  "lang",
  "name",
  "person",
  "platform",
  "shown",
] as const;

const MAX_BODY = 8 * 1024;
const LONGEST = 1000;
const FLOW_SECONDS = 40 * 60;

// The path answers a program before anyone signs in: whose server this is, and
// whether it takes emails.
export interface ServerHello {
  email: boolean;
  name: string;
  server: "popos";
}

// ---------- cookies ----------

const secure = (req: IncomingMessage): boolean =>
  req.headers["x-forwarded-proto"] === "https";
const cookieName = (req: IncomingMessage, name: string): string =>
  secure(req) ? `__Host-popos-${name}` : `popos-${name}`;

export function cookie(req: IncomingMessage, name: string): string | undefined {
  const prefix = `${cookieName(req, name)}=`;
  return (req.headers.cookie ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(prefix))
    ?.slice(prefix.length);
}

// `sameSite`: Lax for the one that must come back with someone another site
// sends here (company-sign-in-http.ts).
export const setCookie = (
  req: IncomingMessage,
  name: string,
  value: string,
  seconds: number,
  sameSite: "Lax" | "Strict" = "Strict"
): string =>
  `${cookieName(req, name)}=${value}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${seconds}${secure(req) ? "; Secure" : ""}`;

// ---------- answers ----------

const json = (res: ServerResponse, status: number, value: unknown): void => {
  res
    .writeHead(status, {
      ...BASE_HEADERS,
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
    })
    .end(JSON.stringify(value));
};

export const empty = (res: ServerResponse, status: number): void => {
  res.writeHead(status, BASE_HEADERS).end();
};

export function back(
  res: ServerResponse,
  to: string,
  cookies: readonly string[] = []
): void {
  res
    .writeHead(303, {
      ...BASE_HEADERS,
      "cache-control": "no-store",
      location: to,
      ...(cookies.length > 0 ? { "set-cookie": [...cookies] } : {}),
    })
    .end();
}

const seconds = (until: number): number =>
  Math.max(0, Math.ceil((until - Date.now()) / 1000));

const limitedText = (retryAt: number): string =>
  L("shared.signIn.limited", { minutes: Math.ceil(seconds(retryAt) / 60) });

const wrongText = ({ left }: Wrong): string =>
  left > 0
    ? L("shared.signIn.wrongCode", { left })
    : L("shared.signIn.noTriesLeft");

// ---------- the page ----------

// Where someone at a link starts, or that it stopped. The same for every address,
// since it is read before anyone says theirs.
async function linkStep(
  emails: EmailSignIn,
  { code, own }: OpenedLink,
  email?: string
): Promise<SignInStep> {
  if (own) {
    const invite = await emails.ownInvite(code);
    return invite.codeTo === undefined
      ? { step: "dead" }
      : { info: invite, sentTo: invite.codeTo, step: "invite" };
  }
  const info = await emails.link(code);
  return info?.role === undefined
    ? { step: "dead" }
    : { ...(email === undefined ? {} : { email }), info, step: "email" };
}

// What this browser asked for, when it is what this page is about: one asked for
// by another way is not this link's, and one made from an invite is only at that
// invite's page.
const askedHere = (
  asking: Flow | undefined,
  link: OpenedLink | undefined
): Flow | undefined => {
  const isHere =
    link === undefined
      ? asking?.own !== true
      : asking?.link === hashSecret(link.code);
  return isHere ? asking : undefined;
};

async function stepOf(
  { door, link }: Visit,
  secret: string | undefined,
  asking: Flow | undefined
): Promise<SignInStep> {
  if (!door.emails) {
    return { step: "no-email" };
  }
  const start: SignInStep =
    link === undefined ? { step: "email" } : await linkStep(door.emails, link);
  const flow = askedHere(asking, link);
  if (flow?.proven === true) {
    const offer = await door.emails.invite(secret);
    // An invite of their own may wait for them, even with the link stopped.
    return link !== undefined && offer.info.role === undefined
      ? start
      : { ...offer, step: "join" };
  }
  return !flow || start.step === "dead"
    ? start
    : { email: flow.email, resendIn: seconds(flow.resendAt), step: "code" };
}

function show(
  v: Visit,
  lang: Lang,
  step: SignInStep,
  o: { error?: string; forgets?: boolean; removed?: boolean; status: number }
): void {
  // Of a link that stopped there is one thing to say, and not what was typed.
  const dead = step.step === "dead";
  const html = inLang(lang, () =>
    signInPage(
      {
        brand: v.door.brand,
        company: v.door.company,
        error: dead ? undefined : o.error,
        lang,
        link:
          v.link === undefined
            ? undefined
            : { ...v.link, app: v.door.appLink?.(v.link.code) },
        removed: o.removed,
      },
      step
    )
  );
  (o.forgets === true ? forgettingPage : htmlPage)(
    v.res,
    html,
    dead ? 410 : o.status
  );
}

// GET / with no one signed in, for a browser. It is refused all the same: what
// asks as a program reads the 401 it always did (src/server/index.ts).
export async function signInDoorPage(
  v: Visit,
  picked: string | null,
  removed: boolean
): Promise<void> {
  const secret = cookie(v.req, "signin");
  const flow = await v.door.emails?.flow(secret);
  const lang =
    flow && !isLang(picked) ? flow.lang : v.door.langOf(v.req, picked);
  // Someone signed in gets this page too, when their address has wrong keys
  // waiting and a link adds one more (guard.ts). What they wrote stays.
  const forgets = (await v.door.me(v.req)) === undefined;
  const step = await stepOf(v, secret, flow);
  show(v, lang, step, { forgets, removed, status: 401 });
}

// GET /?invite= with the code of a link that asks for a code by email first.
// Opening it spends nothing, and every step of coming in by it stays at this
// address. `isOpen`: whether the link still lets someone in, which is all there is
// to say where its code can't go out.
export async function linkPage(
  v: Visit & { link: OpenedLink },
  picked: string | null,
  isOpen: boolean
): Promise<void> {
  const secret = cookie(v.req, "signin");
  const flow = await v.door.emails?.flow(secret);
  const without: SignInStep = { step: isOpen ? "no-code" : "dead" };
  const step = v.door.emails ? await stepOf(v, secret, flow) : without;
  show(v, v.door.langOf(v.req, picked), step, { status: 200 });
}

// ---------- what was posted ----------

// Undefined: it was refused, and there is nothing left to answer.
async function fieldsOf(
  v: Visit,
  isForm: boolean
): Promise<Fields | undefined> {
  const text = await formText(v.req, v.res, MAX_BODY);
  if (text === undefined) {
    return undefined;
  }
  let sent: Record<string, unknown> = {};
  try {
    const parsed: unknown = isForm
      ? Object.fromEntries(new URLSearchParams(text))
      : JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) {
      sent = { ...parsed };
    }
  } catch {
    empty(v.res, 400);
    return undefined;
  }
  return Object.fromEntries(
    FIELDS.flatMap((name) => {
      const value = sent[name];
      return typeof value === "string" ? [[name, value.slice(0, LONGEST)]] : [];
    })
  );
}

interface Posted extends Visit {
  emails: EmailSignIn;
  fields: Fields;
  lang: Lang;
}

// ---------- a browser's forms ----------

const here = ({ lang, link }: Pick<Posted, "lang" | "link">): string =>
  `./?${link === undefined ? "" : `invite=${encodeURIComponent(link.code)}&`}lang=${lang}`;

async function atEmail(
  p: Posted,
  email: string,
  error: string,
  status = 400
): Promise<void> {
  const step: SignInStep =
    p.link === undefined
      ? { email, step: "email" }
      : await linkStep(p.emails, p.link, email);
  show(p, p.lang, step, { error, status });
}

const atDeadLink = (p: Posted): void => {
  show(p, p.lang, { step: "dead" }, { status: 410 });
};

async function atSameStep(p: Posted, error: string, status = 400) {
  const secret = cookie(p.req, "signin");
  const flow = await p.emails.flow(secret);
  show(p, p.lang, await stepOf(p, secret, flow), { error, status });
}

async function formAsk(p: Posted, typed: string): Promise<void> {
  const email = signInEmail(typed);
  if (email === undefined && p.link?.own !== true) {
    await atEmail(
      p,
      typed,
      inLang(p.lang, () => L("shared.signIn.badEmail"))
    );
    return;
  }
  const secret = cookie(p.req, "signin");
  const asked = await p.emails.ask(
    {
      device: askedFrom.browser(p.req.headers["user-agent"]),
      email,
      ip: p.ip,
      known: cookie(p.req, "known"),
      lang: p.lang,
      link: p.link?.code,
    },
    secret
  );
  if (asked.status === "closed") {
    atDeadLink(p);
    return;
  }
  if (asked.status === "limited") {
    const error = inLang(p.lang, () => limitedText(asked.retryAt));
    await (p.fields.do === "resend"
      ? atSameStep(p, error, 429)
      : atEmail(p, typed, error, 429));
    return;
  }
  back(
    p.res,
    here(p),
    asked.status === "sent"
      ? [setCookie(p.req, "signin", asked.flow, FLOW_SECONDS)]
      : []
  );
}

// In: this browser's own key, and the secret that says it signed in here before.
async function formIn(p: Posted, key: string): Promise<void> {
  const known = await p.emails.remember(key, cookie(p.req, "known"));
  back(p.res, "./", [
    cookieFor(p.req, key, p.door.base),
    setCookie(p.req, "signin", "", 0),
    setCookie(p.req, "known", known, KNOWN_MS / 1000),
  ]);
}

// Already in, by an answer that came just before: the browser kept the key and let
// go of its request, and the form went again before the page changed.
async function alreadyIn(p: Posted): Promise<boolean> {
  const asking = cookie(p.req, "signin") !== undefined;
  if (asking || (await p.door.me(p.req)) === undefined) {
    return false;
  }
  back(p.res, "./", []);
  return true;
}

const browserLabel = (p: Posted): string =>
  deviceLabel(browserName(p.req.headers["user-agent"] ?? ""), "browser");

async function formCode(p: Posted): Promise<void> {
  if (await alreadyIn(p)) {
    return;
  }
  const secret = cookie(p.req, "signin");
  const flow = askedHere(await p.emails.flow(secret), p.link);
  const used = await p.emails.use(secret, p.fields.code, browserLabel(p));
  if (used.status === "in") {
    await formIn(p, used.key);
  } else if (used.status === "join") {
    back(
      p.res,
      here(p),
      used.flow === undefined
        ? []
        : [setCookie(p.req, "signin", used.flow, FLOW_SECONDS)]
    );
  } else if (used.status === "wrong") {
    const error = inLang(p.lang, () => wrongText(used));
    await (used.left > 0
      ? atSameStep(p, error)
      : atEmail(p, flow?.email ?? "", error));
  } else if (used.status === "closed") {
    atDeadLink(p);
  } else {
    const error = inLang(p.lang, () => L("shared.signIn.late"));
    await atEmail(p, "", error);
  }
}

async function formJoin(p: Posted): Promise<void> {
  if (await alreadyIn(p)) {
    return;
  }
  const secret = cookie(p.req, "signin");
  const { about, changed, name = "", shown } = p.fields;
  const joined = await p.emails.join(secret, name, {
    about,
    label: browserLabel(p),
    lang: p.lang,
    shown,
  });
  if ("key" in joined) {
    await formIn(p, joined.key);
    return;
  }
  const typed = { name, ...(about === undefined ? {} : { about }) };
  if ("changed" in joined) {
    const step = { ...joined.changed, ...typed, changed: true };
    show(p, p.lang, { ...step, step: "join" }, { status: 400 });
    return;
  }
  // As it is after the answer: one that was used, and refused now, is gone.
  const step = await stepOf(p, secret, await p.emails.flow(secret));
  show(
    p,
    p.lang,
    step.step === "join"
      ? {
          ...step,
          ...typed,
          // Still, or only now, since the name was refused.
          changed: changed !== undefined || step.shown !== shown,
        }
      : step,
    { error: joined.error, status: 400 }
  );
}

async function formChange(p: Posted): Promise<void> {
  await p.emails.forget(cookie(p.req, "signin"));
  back(p.res, here(p), [setCookie(p.req, "signin", "", 0)]);
}

async function formEmail(p: Posted): Promise<void> {
  await formAsk(p, p.fields.email ?? "");
}

async function formResend(p: Posted): Promise<void> {
  const secret = cookie(p.req, "signin");
  const flow = askedHere(await p.emails.flow(secret), p.link);
  if (flow) {
    await formAsk(p, flow.email);
    return;
  }
  const error = inLang(p.lang, () => L("shared.signIn.late"));
  await atEmail(p, "", error);
}

const FORMS = new Map<string | undefined, (p: Posted) => Promise<void>>([
  ["change", formChange],
  ["code", formCode],
  ["email", formEmail],
  ["join", formJoin],
  ["resend", formResend],
]);

// ---------- the desktop app's JSON ----------

// What the app shows of an invite before the name: never who else is there.
const inviteWords = (p: Posted, info: InviteInfo) => {
  const { about, by, name, role } = info;
  return {
    ...(about === undefined ? {} : { about }),
    ...(by === undefined ? {} : { by }),
    joinsAs: inLang(p.lang, () => roleLine(info, p.door.brand.name)),
    ...(name === undefined ? {} : { name }),
    role,
  };
};

// Once the address is proved, an app's `flow` is the request's secret with the
// invite it was told of right after. Every app gives it back as it came, so the
// server knows what each one showed, the ones already installed too. The secret
// of a request made from one person's invite is longer (email-sign-in.ts), and
// only the whole length tells them apart.
const SECRET_LENGTH = 43;
const OWN_LENGTH = 2 * SECRET_LENGTH + 1;
const heldBy = ({ flow = "" }: Fields) => {
  const own = [OWN_LENGTH, OWN_LENGTH + SECRET_LENGTH].includes(flow.length);
  const cut = own ? OWN_LENGTH : SECRET_LENGTH;
  return { secret: flow.slice(0, cut), shown: flow.slice(cut) };
};

async function jsonAsk(p: Posted): Promise<void> {
  const email = signInEmail(p.fields.email);
  if (email === undefined && p.link?.own !== true) {
    json(p.res, 400, { error: "email" });
    return;
  }
  const asked = await p.emails.ask(
    {
      device: askedFrom.app(p.fields.platform, p.door.brand.name),
      email,
      ip: p.ip,
      lang: p.lang,
      link: p.link?.code,
    },
    heldBy(p.fields).secret
  );
  if (asked.status === "closed") {
    json(p.res, 410, { error: "invite" });
    return;
  }
  if (asked.status === "limited") {
    json(p.res, 429, { error: "limited", retryIn: seconds(asked.retryAt) });
    return;
  }
  json(p.res, 200, {
    email: asked.email,
    expiresIn: seconds(asked.expiresAt),
    resendIn: seconds(asked.resendAt),
    ...(asked.status === "sent" ? { flow: asked.flow } : {}),
  });
}

async function jsonCode(p: Posted): Promise<void> {
  const { code, name, platform } = p.fields;
  const { secret } = heldBy(p.fields);
  const used = await p.emails.use(secret, code, deviceLabel(name, platform));
  if (used.status === "in") {
    json(p.res, 200, { key: used.key });
  } else if (used.status === "join") {
    const proved = used.flow ?? secret;
    const { info, shown } = await p.emails.invite(proved);
    if (shown === undefined) {
      json(p.res, 410, { error: "gone" });
    } else {
      json(p.res, 200, { flow: proved + shown, join: inviteWords(p, info) });
    }
  } else if (used.status === "wrong") {
    json(p.res, 400, { error: "code", left: used.left });
  } else if (used.status === "closed") {
    json(p.res, 410, { error: "invite" });
  } else {
    json(p.res, 410, { error: "gone" });
  }
}

async function jsonJoin(p: Posted): Promise<void> {
  const { about, name, person, platform } = p.fields;
  const { secret, shown } = heldBy(p.fields);
  const label = deviceLabel(name, platform);
  const more = { about, label, lang: p.lang, shown };
  const joined = await p.emails.join(secret, person, more);
  if ("key" in joined) {
    json(p.res, 200, { key: joined.key });
  } else if ("changed" in joined) {
    // An app from before this shows only `message` and keeps the `flow` it had,
    // still for the invite it showed. A new code is how it gets to the other.
    json(p.res, 400, {
      error: "changed",
      flow: secret + joined.changed.shown,
      join: inviteWords(p, joined.changed.info),
      message: inLang(p.lang, () =>
        L("server.signIn.changedInApp", {
          button: L("shared.signIn.changeEmail"),
        })
      ),
    });
  } else {
    // The phone apps, and a desktop app from before it, go on by the words alone.
    json(p.res, 400, {
      error: "join",
      message: joined.error,
      ...(joined.closed === true ? { stopped: true } : {}),
    });
  }
}

const PROGRAMS = new Map<string | undefined, (p: Posted) => Promise<void>>([
  ["code", jsonCode],
  ["email", jsonAsk],
  ["join", jsonJoin],
]);

// ---------- the door ----------

// GET /sign-in: a program learns whose server this is; a browser goes to the page.
export function signInHello(v: Visit): void {
  if (/application\/json/u.test(v.req.headers.accept ?? "")) {
    const { name } = v.door.brand;
    json(v.res, 200, {
      email: v.door.emails !== undefined,
      name,
      server: "popos",
    } satisfies ServerHello);
    return;
  }
  back(v.res, "./");
}

export async function signInPost(v: Visit): Promise<void> {
  const type = v.req.headers["content-type"] ?? "";
  const isForm = type.startsWith("application/x-www-form-urlencoded");
  if (!isForm && !type.startsWith("application/json")) {
    empty(v.res, 415);
    return;
  }
  // A browser says where every form comes from: one that doesn't is refused.
  if (!sameOrigin(v.req) || (isForm && v.req.headers.origin === undefined)) {
    empty(v.res, 403);
    return;
  }
  const fields = await fieldsOf(v, isForm);
  if (!fields) {
    return;
  }
  const lang = v.door.langOf(v.req, fields.lang);
  const { invite = "" } = fields;
  const { emails } = v.door;
  if (!emails) {
    if (isForm && invite !== "") {
      // Its page says what became of it.
      back(v.res, here({ lang, link: { code: invite, own: true } }));
    } else if (isForm) {
      show(v, lang, { step: "no-email" }, { status: 503 });
    } else {
      json(v.res, 503, { error: "no-email" });
    }
    return;
  }
  const answer = (isForm ? FORMS : PROGRAMS).get(fields.do);
  if (!answer) {
    empty(v.res, 400);
    return;
  }
  const link =
    invite === ""
      ? undefined
      : { code: invite, own: (await emails.link(invite)) === undefined };
  await answer({ ...v, emails, fields, lang, link });
}
