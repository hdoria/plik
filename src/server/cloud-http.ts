// The portal can prove an address and ask for one ticket per space. It has
// no route to a workspace's messages, keys or files.
import type { IncomingMessage, ServerResponse } from "node:http";

import { hashSecret } from "../core/people-rules";
import { inLang, isLang, L, lang, langOf } from "../shared/lang";
import type { Lang } from "../shared/lang";
import { signInEmail } from "../shared/sign-in-email";
import { serveBrand } from "./brand";
import type { ServerBrand } from "./brand";
import { CLOUD_TOKEN, objectOf } from "./cloud-config";
import type { CloudEntry } from "./cloud-entry";
import { choosePage, enterPage, formPage } from "./cloud-page";
import type { View } from "./cloud-page";
import { BASE_HEADERS } from "./guard";
import { askedFrom } from "./sign-in-email";
import { cookie, setCookie } from "./sign-in-http";
import { signInPage } from "./sign-in-page";
import { formText } from "./too-large";

const FLOW = "cloud-step";
const CHOICE = "cloud-spaces";
const TIME = 600;

export interface Portal {
  brand: ServerBrand;
  door: CloudEntry;
  origin: string;
  address: (req: IncomingMessage) => string;
}

interface Visit extends View {
  door: CloudEntry;
  flow: string;
  selection: string;
  req: IncomingMessage;
  app: boolean;
  data: Record<string, unknown>;
  ip: string;
}

const readToken = (value: unknown): string =>
  typeof value === "string" && CLOUD_TOKEN.test(value) ? value : "";

function json(res: ServerResponse, status: number, value: object): void {
  res
    .writeHead(status, {
      ...BASE_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    })
    .end(JSON.stringify(value));
}

function language(req: IncomingMessage, picked: unknown): Lang {
  if (isLang(picked)) {
    return picked;
  }
  const first = req.headers["accept-language"]?.split(/[,;]/u, 1)[0];
  return first === undefined ? lang() : langOf(first);
}

function signIn(v: Visit, status = 200, error?: string): void {
  const { lang: locale, brand, res } = v;
  const pending = v.door.pending(v.flow);
  formPage(
    res,
    inLang(locale, () =>
      signInPage(
        { lang: locale, brand, cloud: true, error },
        pending ? { ...pending, step: "code" } : { step: "email" }
      )
    ),
    status
  );
}

function fail(v: Visit, reason: "gone" | "unavailable"): void {
  const status = reason === "gone" ? 410 : 503;
  if (v.app) {
    json(v.res, status, { error: reason });
    return;
  }
  signIn(
    { ...v, flow: "" },
    status,
    inLang(v.lang, () =>
      reason === "gone"
        ? L("main.door.expiredSpace")
        : L("main.door.spaceUnavailable")
    )
  );
}

function ask(v: Visit): void {
  const { flow, door, req, res, lang: locale, app, data } = v;
  const email =
    data.do === "resend" ? door.pending(flow)?.email : signInEmail(data.email);
  if (email === undefined) {
    if (app) {
      json(res, 400, { error: "email" });
      return;
    }
    signIn(
      { ...v, flow: "" },
      400,
      inLang(locale, () => L("shared.signIn.badEmail"))
    );
    return;
  }
  const device = app
    ? askedFrom.app(data.platform, v.brand.name)
    : askedFrom.browser(req.headers["user-agent"]);
  const sent = door.ask({ device, email, flow, ip: v.ip, lang: locale });
  if ("retryIn" in sent) {
    res.setHeader("retry-after", sent.retryIn);
    if (app) {
      json(res, 429, { error: "limited", retryIn: sent.retryIn });
      return;
    }
    signIn(
      v,
      429,
      inLang(locale, () =>
        L("shared.signIn.limited", { minutes: Math.ceil(sent.retryIn / 60) })
      )
    );
    return;
  }
  if (app) {
    json(res, 200, sent);
    return;
  }
  door.forget(v.selection);
  res.setHeader("set-cookie", [
    setCookie(req, FLOW, sent.flow, sent.expiresIn),
    setCookie(req, CHOICE, "", 0),
  ]);
  signIn({ ...v, flow: sent.flow });
}

async function openSpace(v: Visit, id: unknown): Promise<void> {
  if (typeof id !== "string" || !v.selection) {
    fail(v, "gone");
    return;
  }
  if (!v.app) {
    const resume = v.door.resume(v.selection, id);
    if (resume) {
      enterPage(v, resume);
      return;
    }
  }
  const opened = await v.door.open(v.selection, id);
  if (!opened) {
    fail(v, "gone");
    return;
  }
  if (v.app) {
    json(v.res, 200, { ticket: opened.ticket });
    return;
  }
  enterPage(v, opened);
}

async function prove(v: Visit): Promise<void> {
  const { flow, door, req, res, data, lang: locale } = v;
  const value = data.code;
  const result = await door.prove(flow, typeof value === "string" ? value : "");
  if ("error" in result) {
    if (result.error !== "code") {
      fail(v, result.error);
      return;
    }
    if (v.app) {
      json(res, 400, result);
      return;
    }
    const { left } = result;
    signIn(
      v,
      400,
      inLang(locale, () =>
        left
          ? L("shared.signIn.wrongCode", { left })
          : L("shared.signIn.noTriesLeft")
      )
    );
    return;
  }
  if (v.app) {
    json(res, 200, result);
    return;
  }
  const { selection, spaces } = result;
  door.forget(v.selection);
  const single = spaces.length === 1 ? spaces[0] : undefined;
  const handoff = single ? await door.open(selection, single.id) : undefined;
  if (single && !handoff) {
    fail(v, "gone");
    return;
  }
  res.setHeader("set-cookie", [
    setCookie(req, FLOW, "", 0),
    setCookie(req, CHOICE, selection, TIME),
  ]);
  if (handoff) {
    enterPage(v, handoff);
    return;
  }
  choosePage(v, selection, spaces);
}

async function submit(v: Visit): Promise<void> {
  const { data, selection, app, req, res } = v;
  switch (data.do) {
    case "email":
    case "resend": {
      ask(v);
      return;
    }
    case "code": {
      await prove(v);
      return;
    }
    case "space": {
      // Another tab may have switched to a different account.
      if (!app && data.choice !== hashSecret(selection)) {
        fail(v, "gone");
        return;
      }
      await openSpace(v, data.id);
      return;
    }
    case "change": {
      if (!app) {
        v.door.cancel(v.flow);
        v.door.forget(selection);
        res.setHeader("set-cookie", [
          setCookie(req, FLOW, "", 0),
          setCookie(req, CHOICE, "", 0),
        ]);
        signIn({ ...v, flow: "" });
        return;
      }
      break;
    }
    default: {
      break;
    }
  }
  json(res, 400, { error: "request" });
}

function fields(text: string, app: boolean): Record<string, unknown> {
  if (!app) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return {};
  }
}

function visit(
  portal: Portal,
  req: IncomingMessage,
  res: ServerResponse,
  app: boolean,
  data: Record<string, unknown>
): Visit {
  return {
    req,
    res,
    app,
    data,
    ip: portal.address(req),
    door: portal.door,
    brand: portal.brand.page,
    lang: language(req, data.lang),
    flow: readToken(app ? data.flow : cookie(req, FLOW)),
    selection: readToken(app ? data.selection : cookie(req, CHOICE)),
  };
}

async function post(
  portal: Portal,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const type = req.headers["content-type"]
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const app = type === "application/json";
  if (!app && type !== "application/x-www-form-urlencoded") {
    json(res, 415, { error: "request" });
    return;
  }
  if (req.headers.origin !== (app ? undefined : portal.origin)) {
    json(res, 403, { error: "request" });
    return;
  }
  const timer = setTimeout(() => {
    req.destroy();
  }, 10_000);
  const text = await formText(req, res, 8192).finally(() => {
    clearTimeout(timer);
  });
  if (text === undefined) {
    return;
  }
  const v = visit(portal, req, res, app, fields(text, app));
  await submit(v).catch(() => {
    if (!res.headersSent) {
      fail(v, "unavailable");
    }
  });
}

export async function cloudHttp(
  portal: Portal,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const site = new URL(portal.origin);
  const url = URL.parse(req.url ?? "/", site);
  res.setHeader("cache-control", "no-store");
  if (!url || url.origin !== site.origin || req.headers.host !== site.host) {
    json(res, 404, { error: "request" });
    return;
  }
  // Select __Host- and Secure from the fixed public origin, never a forwarded
  // header supplied by a visitor. Loopback tests run on plain HTTP.
  req.headers["x-forwarded-proto"] = site.protocol.slice(0, -1);
  if (serveBrand(portal.brand, req, res, url)) {
    return;
  }
  if (url.pathname === "/sign-in" && req.method === "POST" && !url.search) {
    await post(portal, req, res);
    return;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    if (url.pathname === "/sign-in") {
      json(res, 200, {
        server: "popos",
        name: portal.brand.page.name,
        email: true,
        cloud: true,
      });
      return;
    }
    if (url.pathname === "/" || url.pathname === "/spaces") {
      const v = visit(portal, req, res, false, {
        lang: url.searchParams.get("lang"),
      });
      const spaces = v.door.list(v.selection);
      if (spaces && spaces.length > 0 && !url.searchParams.has("login")) {
        choosePage(v, v.selection, spaces);
        return;
      }
      signIn(v);
      return;
    }
  }
  json(res, 404, { error: "request" });
}
