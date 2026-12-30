// Only on an installation that opted in. Its own host and root URL are checked
// by the caller. No browser can call the directory endpoint, and the only
// cross-origin POST allowed is a form from the configured Cloud portal.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Pool } from "pg";

import { CloudMembers } from "../core/postgres/cloud-member";
import { sameText } from "../core/postgres/email-secrets";
import { inLang, L, lang, langOf } from "../shared/lang";
import { NEW_INSTALL_SKIN } from "../shared/skins";
import { DEFAULT_PAGE_BRAND } from "./brand";
import { CLOUD_TOKEN, objectOf } from "./cloud-config";
import { BASE_HEADERS, PERSON_KEY } from "./guard";
import { heldKey } from "./key-cookie";
import { browserName, deviceLabel } from "./pair-codes";
import { cookieFor, htmlPage } from "./pair-http";
import { esc } from "./people";
import { signInCard } from "./sign-in-page";
import { formText } from "./too-large";

interface Options {
  cloud: string;
  origin: string;
  secret: string;
}

const token = (value: unknown): value is string =>
  typeof value === "string" && CLOUD_TOKEN.test(value);

function mode(
  req: IncomingMessage,
  path: string,
  options: Options
): "member" | "app" | "browser" | number {
  if (req.method !== "POST") {
    return 405;
  }
  const type = req.headers["content-type"]
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const { origin, authorization } = req.headers;
  if (path === "/cloud/enter" && type === "application/x-www-form-urlencoded") {
    return origin === options.cloud ? "browser" : 403;
  }
  if (type !== "application/json") {
    return 415;
  }
  if (origin !== undefined) {
    return 403;
  }
  if (path === "/cloud/member") {
    return sameText(authorization ?? "", `Bearer ${options.secret}`)
      ? "member"
      : 401;
  }
  return path === "/cloud/enter" ? "app" : 404;
}

const empty = (res: ServerResponse, status: number): void => {
  res.writeHead(status, BASE_HEADERS).end();
};

const json = (res: ServerResponse, response: object | undefined): void => {
  if (!response) {
    empty(res, 410);
    return;
  }
  res
    .writeHead(200, {
      ...BASE_HEADERS,
      "content-type": "application/json; charset=utf-8",
    })
    .end(JSON.stringify(response));
};

function fields(text: string): Record<string, unknown> {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return {};
  }
}

async function directory(
  members: CloudMembers,
  text: string,
  res: ServerResponse
): Promise<void> {
  const asked = fields(text);
  const { lookup, stamp } = asked;
  if (
    !token(lookup) ||
    (stamp !== undefined && !token(stamp)) ||
    Object.keys(asked).length !== (stamp === undefined ? 1 : 2)
  ) {
    empty(res, 400);
    return;
  }
  json(
    res,
    stamp === undefined
      ? { member: await members.member(lookup) }
      : await members.issue(lookup, stamp)
  );
}

async function app(
  members: CloudMembers,
  text: string,
  res: ServerResponse
): Promise<void> {
  const asked = fields(text);
  const { name, platform, ticket } = asked;
  if (
    !token(ticket) ||
    typeof name !== "string" ||
    typeof platform !== "string" ||
    Object.keys(asked).length !== 3
  ) {
    empty(res, 400);
    return;
  }
  json(res, await members.enter(ticket, deviceLabel(name, platform)));
}

export function makeCloudMember(pool: Pool, options: Options) {
  const members = new CloudMembers(pool, options.secret);
  const headers = {
    "x-forwarded-proto": new URL(options.origin).protocol.slice(0, -1),
  };

  function again(
    req: IncomingMessage,
    res: ServerResponse,
    status: 400 | 410 | 503
  ): void {
    const first = req.headers["accept-language"]?.split(/[,;]/u, 1)[0]?.trim();
    const language =
      first === undefined || first === "" ? lang() : langOf(first);
    const page = inLang(language, () => {
      const title =
        status === 503
          ? L("server.companySignIn.laterTitle")
          : L("server.companySignIn.againTitle");
      return signInCard({
        brand: { ...DEFAULT_PAGE_BRAND, skin: NEW_INSTALL_SKIN },
        inner: `<a class="go alone" href="${esc(options.cloud)}/?login=1">${esc(L("server.account.retry"))}</a>`,
        lang: language,
        tab: title,
        text:
          status === 503
            ? L("main.door.spaceUnavailable")
            : L("main.door.expiredSpace"),
        title,
      });
    });
    htmlPage(res, page, status);
  }

  async function browser(
    req: IncomingMessage,
    res: ServerResponse,
    text: string
  ): Promise<void> {
    const form = new URLSearchParams(text);
    const resume = form.get("resume");
    if (form.size === 1 && token(resume)) {
      const key = heldKey(req, "/");
      if (
        key === undefined ||
        !PERSON_KEY.test(key) ||
        !(await members.resume(key, resume))
      ) {
        again(req, res, 410);
        return;
      }
      res.writeHead(303, { ...BASE_HEADERS, location: "/" }).end();
      return;
    }
    const ticket = form.get("ticket");
    if (form.size !== 1 || !token(ticket)) {
      again(req, res, 400);
      return;
    }
    const name = browserName(req.headers["user-agent"] ?? "");
    const entered = await members.enter(ticket, deviceLabel(name, "browser"));
    if (!entered) {
      again(req, res, 410);
      return;
    }
    res
      .writeHead(303, {
        ...BASE_HEADERS,
        location: "/",
        "set-cookie": cookieFor({ headers }, entered.key, "/"),
      })
      .end();
  }

  return {
    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      path: string
    ): Promise<void> {
      res.setHeader("cache-control", "no-store");
      const from = mode(req, path, options);
      if (typeof from === "number") {
        empty(res, from);
        return;
      }
      const late = setTimeout(() => {
        req.destroy();
      }, 10_000);
      const text = await formText(req, res, 4096);
      clearTimeout(late);
      if (text === undefined) {
        return;
      }
      try {
        if (from === "member") {
          await directory(members, text, res);
        } else if (from === "browser") {
          await browser(req, res, text);
        } else {
          await app(members, text, res);
        }
      } catch {
        if (from === "browser") {
          again(req, res, 503);
        } else {
          empty(res, 503);
        }
      }
    },
  };
}
