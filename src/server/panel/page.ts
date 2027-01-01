// The pages of the panel (docs/installations-panel.md): the way in, how every
// server is and what was wrong with one. Each is whole when it arrives and
// works without script, but for the way in, which takes the code out of the
// link by itself. Nothing a server says is ever part of the page's own markup.
import { createHash } from "node:crypto";

import { L, lang, locale, tagOf } from "../../shared/lang";
import { PRODUCT } from "../../shared/product";
import type { Person, Server } from "./access";
import {
  GONE,
  GONE_DAYS,
  isSilent,
  KEEP_DAYS,
  serverState,
  SILENCE,
  stateOf,
  STATES,
} from "./record";
import type { Ended, ServerRecord, State, Trouble } from "./record";
import type { InstallationSummary, Measured } from "./summary";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REFRESH_SECONDS = 60;

// Only what this tag made goes in as it is. Anything else is text.
class Html {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}
type Part = Html | Html[] | number | string | undefined;

const SIGNS: Record<string, string> = {
  "&": "&amp;",
  '"': "&quot;",
  "'": "&#39;",
  "<": "&lt;",
  ">": "&gt;",
};
function written(part: Part): string {
  if (part instanceof Html) {
    return part.text;
  }
  return Array.isArray(part)
    ? part.map(written).join("")
    : String(part ?? "").replaceAll(/["&'<>]/gu, (sign) => SIGNS[sign] ?? "");
}
const html = (texts: TemplateStringsArray, ...parts: Part[]): Html =>
  new Html(texts.map((text, i) => text + written(parts[i])).join(""));

const STYLE = `
:root{color-scheme:light dark;--bg:#f8f8fa;--panel:#fff;--line:#e0e1e8;--edge:#c9cad8;--ink:#1d1e2c;--ink2:#41445a;--ink3:#5c5f74;--link:#5b34d6;--go:#ffc928;--ok:#0f6b38;--ok-soft:#1f9d551f;--warn:#7a4d06;--warn-soft:#c27c0e24;--bad:#a82020;--bad-soft:#d23b3b1a;--off-soft:#5c5f741a}
@media(prefers-color-scheme:dark){:root{--bg:#14151b;--panel:#1f2029;--line:#363846;--edge:#53566c;--ink:#f5f6fc;--ink2:#d6d9eb;--ink3:#b9bcd2;--link:#c3b6ff;--ok:#4bd08a;--ok-soft:#4bd08a1f;--warn:#f0b23e;--warn-soft:#f0b23e26;--bad:#ff9c9c;--bad-soft:#d23b3b33;--off-soft:#b9bcd21f}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.page{max-width:1120px;margin:0 auto;padding:36px 24px 64px}
h1,h2,h3,p,ul,dl,dd{margin:0;padding:0}ul{list-style:none}
h1{font-size:28px;line-height:1.2;font-weight:750;letter-spacing:-.015em;text-wrap:balance}
h2{font-size:18px;line-height:1.3;font-weight:700;overflow-wrap:anywhere}
h3{font-size:15px;font-weight:650;overflow-wrap:anywhere}
a{color:var(--link);text-underline-offset:3px;overflow-wrap:anywhere}
:is(a,button,input):focus-visible{outline:2px solid var(--link);outline-offset:2px;border-radius:6px}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px 24px}
.me{display:flex;align-items:center;gap:14px;color:var(--ink3);font-size:14px;overflow-wrap:anywhere}
.quiet{min-height:40px;padding:0 14px;border:0;border-radius:10px;background:transparent;box-shadow:inset 0 0 0 1px var(--edge);color:var(--ink);font:inherit;font-weight:600;white-space:nowrap;cursor:pointer}
.quiet:hover{background:var(--off-soft)}
.sum{margin-top:6px;color:var(--ink2);font-size:16px;text-wrap:pretty}
.counts{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.badge{display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:2px 10px 2px 8px;border-radius:999px;font-size:13px;line-height:1.3;font-weight:650;font-variant-numeric:tabular-nums}
.badge svg{flex:none;width:14px;height:14px}
.problem{color:var(--bad);background:var(--bad-soft)}.silent{color:var(--warn);background:var(--warn-soft)}.unmeasured{color:var(--ink2);background:var(--off-soft)}.waiting{color:var(--ink2);background:transparent;box-shadow:inset 0 0 0 1px var(--edge)}.well{color:var(--ok);background:var(--ok-soft)}
.server{margin-top:20px;border-radius:16px;background:var(--panel);box-shadow:0 0 0 1px var(--line)}
.counts+.server{margin-top:28px}
.server>header{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:18px 20px}
.facts{display:flex;flex-wrap:wrap;gap:2px 18px;margin-left:auto;align-items:center;color:var(--ink3);font-size:14px;font-variant-numeric:tabular-nums}
.facts a{display:inline-flex;align-items:center;min-height:40px}
.note{padding:0 20px 16px;max-width:76ch;color:var(--ink2);text-wrap:pretty}
.wrong{display:grid;gap:10px}
.server>.wrong{padding:0 20px 18px}
.wrong li{padding-left:14px;box-shadow:inset 3px 0 0 var(--bad)}
.wrong .soft{box-shadow:inset 3px 0 0 var(--edge)}
.wrong strong{font-weight:650}.wrong span{color:var(--ink3);font-size:14px;font-variant-numeric:tabular-nums}
.wrong p{color:var(--ink2);font-size:14px;overflow-wrap:anywhere}
.one{display:grid;gap:14px;padding:16px 20px;border-top:1px solid var(--line)}
.who{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px}
.who>:last-child:not(.badge){margin-left:auto;font-size:14px;color:var(--ink3);overflow-wrap:anywhere}
dl{display:grid;grid-template-columns:1.5fr 1.2fr 1.4fr 1.4fr 1fr;gap:12px 20px}
dt{color:var(--ink3);font-size:13px}dd{overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.none{color:var(--ink3)}
.past{margin-top:24px;padding:4px 20px;border-radius:16px;background:var(--panel);box-shadow:0 0 0 1px var(--line)}
.past li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 24px;padding:14px 0}
.past li+li{border-top:1px solid var(--line)}
.past p{grid-column:1;color:var(--ink2);font-size:14px;overflow-wrap:anywhere}
.past span{color:var(--ink3);font-size:14px;font-variant-numeric:tabular-nums}
.back{display:inline-flex;align-items:center;min-height:40px;margin-bottom:8px}
.end{margin-top:24px;color:var(--ink3);font-size:14px;text-wrap:pretty}
.door{display:grid;place-items:center;min-height:100vh;min-height:100dvh;padding:24px 16px}
.door main{width:100%;max-width:420px;padding:32px;border-radius:22px;background:var(--panel);box-shadow:0 0 0 1px var(--line),0 16px 52px -26px #1d1e2c38}
.door p{margin-top:8px;color:var(--ink2);text-wrap:pretty}
.door form{display:grid;gap:16px;margin-top:24px}
.door label{display:grid;gap:6px;font-size:14px;font-weight:600}
.door input{width:100%;height:50px;padding:0 14px;border:1px solid var(--ink3);border-radius:12px;background:var(--panel);color:var(--ink);font:inherit;font-size:16px}
.go{height:50px;border:0;border-radius:12px;background:var(--go);color:#1d1e2c;font:inherit;font-size:16px;font-weight:650;cursor:pointer}
.go:hover{background:#ffd555}
.door .err{padding:12px 14px;border-radius:12px;color:var(--bad);font-weight:550;box-shadow:inset 0 0 0 1px currentColor}
@media(max-width:760px){.page{padding:24px 16px 48px}.facts{margin-left:0;width:100%}.who>:last-child:not(.badge){margin-left:0;width:100%}dl{grid-template-columns:1fr 1fr}.past li{grid-template-columns:1fr}.door main{padding:24px 20px}}
`.replaceAll("\n", "");

// The code is after the "#", which a browser sends to nobody: no proxy writes it
// down and no preview of a link uses it up. The script only puts it in the form.
const SCRIPT = `const code=location.hash.slice(1);if(code){document.querySelector("input").value=code;history.replaceState(null,"",location.pathname)}`;

// Not in the markup below, where the formatter adds spaces: the browser takes
// only the very text of the hash.
const STYLE_TAG = new Html(`<style>${STYLE}</style>`);
const SCRIPT_TAG = new Html(`<script>${SCRIPT}</script>`);
const hashOf = (text: string): string =>
  `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

// Nothing else runs, loads or is sent anywhere, whatever got into a page.
export const CONTENT_POLICY = [
  "default-src 'none'",
  `style-src ${hashOf(STYLE)}`,
  `script-src ${hashOf(SCRIPT)}`,
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const whole = (o: { body: Html; isLive?: boolean; title: string }): string =>
  written(
    html`<!doctype html>
      <html lang="${tagOf(lang())}">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="robots" content="noindex" />
          ${o.isLive === true ? html`<meta http-equiv="refresh" content="${REFRESH_SECONDS}" />` : ""}
          <title>${o.title} · ${PRODUCT.displayName}</title>
          ${STYLE_TAG}
        </head>
        ${o.body}
      </html>`
  );

// The way in, and all that anyone else ever sees.
export function doorPage(isRefused = false): string {
  const title = L("server.panel.title");
  return whole({
    body: html`<body class="door">
      <main>
        <h1>${title}</h1>
        <p>${L("server.panel.doorText")}</p>
        ${
          isRefused
            ? html`<p class="err" role="alert">
                ${L("server.panel.doorRefused")}
              </p>`
            : ""
        }
        <form method="post" action="/enter">
          <label
            >${L("server.panel.code")}<input
              name="code"
              type="password"
              autocomplete="off"
              required
              maxlength="100" /></label
          ><button class="go">${L("server.panel.enter")}</button>
        </form>
      </main>
      ${SCRIPT_TAG}
    </body>`,
    title,
  });
}

// What every page needs to say a time.
export interface Clock {
  now: number;
  timeZone: string;
}

const units = [
  ["day", DAY],
  ["hour", HOUR],
  ["minute", MINUTE],
] as const;

// "3 hr", in the largest unit that fits.
function lasting(ms: number): string {
  const [unit, size] = units.find(([, one]) => ms >= one) ?? ["minute", MINUTE];
  return new Intl.NumberFormat(locale(), {
    style: "unit",
    unit,
    unitDisplay: "short",
  }).format(Math.max(0, Math.floor(ms / size)));
}

const ago = (ms: number): string =>
  ms < MINUTE
    ? L("server.panel.justNow")
    : L("server.panel.ago", { time: lasting(ms) });

const when = (at: number, { timeZone }: Clock): string =>
  new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    timeZone,
    timeZoneName: "short",
  }).format(at);

const gigabytes = (bytes: number): string =>
  new Intl.NumberFormat(locale(), {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
    style: "unit",
    unit: "gigabyte",
  }).format(bytes / 1e9);

const STATE_NAMES: Record<State, () => string> = {
  problem: () => L("server.panel.problem"),
  silent: () => L("server.panel.silent"),
  unmeasured: () => L("server.panel.unmeasured"),
  waiting: () => L("server.panel.waiting"),
  well: () => L("server.panel.well"),
};
// Each has a shape of its own, for whoever doesn't tell the colors apart.
const SHAPES: Record<State, string> = {
  problem: '<path d="M8 1.8 15 14H1z"/><path d="M8 6.2v3.4M8 11.8v.1"/>',
  silent:
    '<path d="M2 2l12 12M4.6 11.4a4.8 4.8 0 0 1 0-6.8M11.4 4.6a4.8 4.8 0 0 1 .6 6M8 8v.1"/>',
  unmeasured:
    '<circle cx="8" cy="8" r="6.2"/><path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.9c-.6.2-.8.6-.8 1.1M8 11.4v.1"/>',
  waiting: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.2 1.6"/>',
  well: '<path d="M2.8 8.6l3.4 3.4 7-7.6"/>',
};
const badge = (state: State, text = STATE_NAMES[state]()): Html =>
  html`<span class="badge ${state}"
    ><svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      ${new Html(SHAPES[state])}</svg
    >${text}</span
  >`;

// The kinds that `npm run installations` gives (ops/installations.ts), and the
// panel's own. One that isn't here is shown by what the server says of it.
const KINDS: Record<string, () => string> = {
  [GONE]: () => L("server.panel.kindGone"),
  [SILENCE]: () => L("server.panel.kindSilence"),
  backup: () => L("server.panel.kindBackup"),
  "backup-brand": () => L("server.panel.kindBackupBrand"),
  "backup-destination": () => L("server.panel.kindOffHost"),
  "backup-lacks": () => L("server.panel.kindBackupBrand"),
  "backup-off-the-host": () => L("server.panel.kindOffHost"),
  "backup-unchecked": () => L("server.panel.kindBackupUnchecked"),
  database: () => L("server.panel.kindDatabase"),
  "database-unchecked": () => L("server.panel.kindDatabaseUnchecked"),
  disk: () => L("server.panel.kindDisk"),
  "disk-unchecked": () => L("server.panel.kindDiskUnchecked"),
  docker: () => L("server.panel.kindDocker"),
  empty: () => L("server.panel.kindEmpty"),
  "registry-copy": () => L("server.panel.kindRegistry"),
  "registry-off-the-host": () => L("server.panel.kindOffHost"),
  replies: () => L("server.panel.kindReplies"),
  restore: () => L("server.panel.kindRestore"),
  server: () => L("server.panel.kindServer"),
  settings: () => L("server.panel.kindSettings"),
  site: () => L("server.panel.kindSite"),
  "site-unchecked": () => L("server.panel.kindSiteUnchecked"),
  unfinished: () => L("server.panel.kindUnfinished"),
  update: () => L("server.panel.kindUpdate"),
  version: () => L("server.panel.kindVersion"),
  "who-may-do-what": () => L("server.panel.kindRegistry"),
};
const nameOf = (kind: string): string => {
  const [name = ""] = kind.split(":");
  return Object.hasOwn(KINDS, name)
    ? (KINDS[name]?.() ?? kind)
    : L("server.panel.kindOther");
};

const textOf = ({ kind, text }: Trouble, clock: Clock, from: number): string =>
  kind === GONE
    ? L("server.panel.goneText", {
        date: when(from + GONE_DAYS * DAY, clock),
      })
    : text;

// `isNamed`: among those of a whole server, whose each one is.
const troubles = (some: Trouble[], clock: Clock, isNamed = false): Html | "" =>
  some.length === 0
    ? ""
    : html`<ul class="wrong">
        ${some.map(
          (one) =>
            html`<li class="${one.kind.endsWith("-unchecked") ? "soft" : ""}">
              <strong
                >${nameOf(one.kind)}${isNamed && one.slug !== null ? `: ${one.slug}` : ""}</strong
              >
              <span
                >${L("server.panel.since", { date: when(one.from, clock), time: lasting(clock.now - one.from) })}</span
              >
              <p>${textOf(one, clock, one.from)}</p>
            </li>`
        )}
      </ul>`;

// Only an address anyone could open, over HTTPS and with nobody's password in
// it, is a link. Anything else a server says there is text.
function address(url: string | null): Html {
  if (url === null) {
    return html`<span>${L("server.panel.noAddress")}</span>`;
  }
  const parsed = URL.parse(url);
  return parsed?.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === ""
    ? html`<a href="${parsed.href}" target="_blank" rel="noopener noreferrer"
        >${url}</a
      >`
    : html`<span>${url}</span>`;
}

const health = (said: string): string =>
  said === "healthy" ? L("server.panel.healthy") : said;
const unknown = (): Html =>
  html`<span class="none">${L("server.panel.unmeasured")}</span>`;

function backup(
  at: InstallationSummary["backupAt"],
  age: number
): Html | string {
  if (at === null) {
    return unknown();
  }
  if (typeof at === "string") {
    return at === "never"
      ? L("server.panel.backupNever")
      : L("server.panel.backupDamaged");
  }
  return ago(age);
}

interface Seen {
  clock: Clock;
  isSilent: boolean;
  last: NonNullable<ServerRecord["last"]>;
  open: Trouble[];
}

function installation(one: InstallationSummary, seen: Seen): Html {
  const { clock, last, open } = seen;
  const fact = (name: string, value: Html | string): Html =>
    html`<div>
      <dt>${name}</dt>
      <dd>${value}</dd>
    </div>`;
  // Both times of a copy's age are by the clock of its own server.
  const age =
    typeof one.backupAt === "number"
      ? last.summary.checkedAt - one.backupAt + clock.now - last.at
      : 0;
  return html`<li class="one">
    <div class="who">
      <h3>${one.slug}</h3>
      ${
        seen.isSilent
          ? badge("silent", L("server.panel.lastKnown"))
          : badge(stateOf(one))
      }${address(one.url)}
    </div>
    <dl>
      ${[
        fact(L("server.panel.version"), one.version ?? unknown()),
        fact(L("server.panel.server"), health(one.server)),
        fact(
          L("server.panel.database"),
          one.databaseBytes === null
            ? health(one.database)
            : `${health(one.database)}, ${gigabytes(one.databaseBytes)}`
        ),
        fact(
          L("server.panel.replies"),
          one.replies
            ? L("server.panel.repliesText", {
                running: one.replies.running,
                waiting: one.replies.waiting,
              })
            : unknown()
        ),
        fact(L("server.panel.backup"), backup(one.backupAt, age)),
      ]}
    </dl>
    ${troubles(
      open.filter(({ slug }) => slug === one.slug),
      clock
    )}
  </li>`;
}

// What nobody measured now: only its name, and never that it is well.
const unseen = (slug: string, seen: Seen): Html =>
  html`<li class="one">
    <div class="who">
      <h3>${slug}</h3>
      ${badge("unmeasured")}
    </div>
    ${troubles(
      seen.open.filter((one) => one.slug === slug),
      seen.clock
    )}
  </li>`;

const disk = ({ disk: room }: Measured): Html =>
  html`<span
    >${
      room
        ? L("server.panel.diskText", {
            free: gigabytes(room.freeBytes),
            percent: Math.floor((room.freeBytes / room.totalBytes) * 100),
            total: gigabytes(room.totalBytes),
          })
        : L("server.panel.diskUnknown")
    }</span
  >`;

const pathOf = (name: string): string => `/servers/${encodeURIComponent(name)}`;

function noteOf(
  state: State,
  { at, last }: { at: number; last: Seen["last"] | null },
  clock: Clock
): string {
  if (!last) {
    return L("server.panel.waitingText", { date: when(at, clock) });
  }
  if (state === "silent") {
    return L("server.panel.silentText", {
      date: when(last.at, clock),
      time: lasting(clock.now - last.at),
    });
  }
  return state === "unmeasured" && "unmeasured" in last.summary
    ? L("server.panel.unmeasuredText")
    : "";
}

export interface Row {
  record: ServerRecord;
  server: Server;
}

function section({ record, server }: Row, clock: Clock): Html {
  const { last, open } = record;
  const state = serverState(record, clock.now);
  const note = noteOf(state, { at: server.at, last }, clock);
  const seen = last && {
    clock,
    isSilent: isSilent(record, clock.now),
    last,
    open,
  };
  const summary = last?.summary;
  const isMeasured = summary !== undefined && !("unmeasured" in summary);
  // Those of installations that aren't in this summary go with the server's.
  const named = isMeasured
    ? summary.installations.map(({ slug }) => slug)
    : (summary?.slugs ?? []);
  const own = open.filter(({ slug }) => slug === null || !named.includes(slug));
  return html`<section class="server" aria-labelledby="server-${server.id}">
    <header>
      <h2 id="server-${server.id}">${server.name}</h2>
      ${badge(state)}
      <div class="facts">
        ${
          last
            ? html`<span
                >${L("server.panel.heard", { time: ago(clock.now - last.at) })}</span
              >`
            : ""
        }${isMeasured ? disk(summary) : ""}<a
          href="${pathOf(server.name)}"
          aria-label="${L("server.panel.historyOf", { name: server.name })}"
          >${L("server.panel.history")}</a
        >
      </div>
    </header>
    ${
      note === "" ? "" : html`<p class="note">${note}</p>`
    }${troubles(own, clock, true)}${
      seen
        ? html`<ul>
            ${
              isMeasured
                ? summary.installations
                    .toSorted(
                      (one, other) =>
                        STATES.indexOf(stateOf(one)) -
                        STATES.indexOf(stateOf(other))
                    )
                    .map((one) => installation(one, seen))
                : named.map((slug) => unseen(slug, seen))
            }
          </ul>`
        : ""
    }
  </section>`;
}

const top = (title: string, person: Person): Html =>
  html`<div class="top">
    <h1>${title}</h1>
    <form class="me" method="post" action="/leave">
      <span>${person.name}</span
      ><button class="quiet">${L("server.panel.leave")}</button>
    </form>
  </div>`;

export function panelPage(rows: Row[], person: Person, clock: Clock): string {
  const all = rows
    .map((row) => ({ ...row, state: serverState(row.record, clock.now) }))
    .toSorted(
      (one, other) =>
        STATES.indexOf(one.state) - STATES.indexOf(other.state) ||
        one.server.name.localeCompare(other.server.name)
    );
  const off = all.filter(({ state }) => state !== "well").length;
  const title = L("server.panel.title");
  const text =
    off === 0
      ? L("server.panel.allWell", { n: all.length })
      : L("server.panel.someOff", { n: off, total: all.length });
  return whole({
    body: html`<body>
      <div class="page">
        ${top(title, person)}
        <main>
          ${
            all.length === 0
              ? html`<p class="sum">${L("server.panel.noServers")}</p>`
              : html`<p class="sum">${text}</p>
                  <div class="counts">
                    ${STATES.map((state) => {
                      const n = all.filter((one) => one.state === state).length;
                      return n === 0
                        ? new Html("")
                        : badge(state, `${STATE_NAMES[state]()}: ${n}`);
                    })}
                  </div>
                  ${all.map((row) => section(row, clock))}`
          }
        </main>
      </div>
    </body>`,
    isLive: true,
    title: off === 0 ? title : `(${off}) ${title}`,
  });
}

export function historyPage(
  { record, server }: Row,
  person: Person,
  clock: Clock
): string {
  const title = L("server.panel.historyOf", { name: server.name });
  const line = (one: Ended | Trouble): Html =>
    html`<li>
      <div>
        <strong>${nameOf(one.kind)}</strong
        >${one.slug === null ? "" : ` · ${one.slug}`}
      </div>
      <span
        >${
          "to" in one
            ? L("server.panel.fromTo", {
                from: when(one.from, clock),
                time: lasting(one.to - one.from),
                to: when(one.to, clock),
              })
            : L("server.panel.since", {
                date: when(one.from, clock),
                time: lasting(clock.now - one.from),
              })
        }</span
      >${one.text === "" ? "" : html`<p>${one.text}</p>`}
    </li>`;
  // Of one that is off, how long is only known once it is back.
  const silence: Trouble[] =
    record.last && isSilent(record, clock.now)
      ? [{ from: record.last.at, kind: SILENCE, slug: null, text: "" }]
      : [];
  const all = [
    ...silence,
    ...record.open.toSorted((one, other) => other.from - one.from),
    ...record.past,
  ];
  return whole({
    body: html`<body>
      <div class="page">
        <a class="back" href="/">${L("server.panel.back")}</a
        >${top(title, person)}
        <main>
          ${
            all.length === 0
              ? html`<p class="sum">${L("server.panel.noHistory")}</p>`
              : html`<ul class="past">
                  ${all.map(line)}
                </ul>`
          }
          <p class="end">${L("server.panel.keptFor", { days: KEEP_DAYS })}</p>
        </main>
      </div>
    </body>`,
    title,
  });
}
