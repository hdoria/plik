// Form POSTs only. The choice stays in a host-only cookie and the one-shot
// ticket travels in the form body, never in the destination or the referrer.
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

import { hashSecret } from "../core/people-rules";
import { inLang, L } from "../shared/lang";
import type { Lang } from "../shared/lang";
import type { PageBrand } from "./brand";
import type { Listed } from "./cloud-entry";
import { PAGE_HEADERS } from "./guard";
import { htmlPage } from "./pair-http";
import { esc, PAGE_CSP } from "./people";
import { signInCard } from "./sign-in-page";

export interface View {
  brand: PageBrand;
  lang: Lang;
  res: ServerResponse;
}

// The code and each choice are single-use. Don't let a second submit
// abandon the first navigation when a workspace takes a few seconds.
const ONCE = `let sending=false;
addEventListener("submit",event=>{if(sending)event.preventDefault();else sending=true});
addEventListener("pageshow",()=>{sending=false});`;
const ONCE_HASH = createHash("sha256").update(ONCE).digest("base64");

export function formPage(
  res: ServerResponse,
  html: string,
  status = 200
): void {
  htmlPage(
    res,
    html.replace("</html>", `<script>${ONCE}</script></html>`),
    status,
    undefined,
    `'sha256-${ONCE_HASH}'`
  );
}

const STYLE = `<style>
.spaces{display:grid;gap:10px;margin:24px 0 18px}
.space{display:flex;align-items:center;gap:12px;border:1px solid var(--line);border-radius:14px;padding:14px;text-align:left;color:var(--ink);background:transparent;font:inherit;cursor:pointer;width:100%;text-decoration:none;box-sizing:border-box}
.space:hover,.space:focus-visible{border-color:var(--go)}
.space .initial{display:grid;place-items:center;width:38px;height:38px;flex:none;font-weight:750;background:var(--ink);color:var(--card);border-radius:10px}
.space strong,.space small{display:block;overflow-wrap:anywhere}
.space small{font-size:.78rem;color:var(--ink3);margin-top:3px}
.space .arrow{margin-left:auto;font-size:1.15em}
</style>`;

// What is seen as one letter: a flag, or an emoji with its tone, is more than one sign.
const firstLetter = (name: string): string =>
  new Intl.Segmenter().segment(name).containing(0)?.segment ?? "";

function row(space: Listed, lang: Lang, choice: string): string {
  const role = {
    admin: L("server.cloud.admin"),
    member: L("server.cloud.member"),
    owner: L("server.cloud.owner"),
  }[space.role];
  const mark = esc(firstLetter(space.name));
  const label = `<span aria-hidden="true" class="initial">${mark}</span><span><strong>${esc(space.name)}</strong><small>${esc(new URL(space.origin).host)} · ${esc(role)}</small></span><span aria-hidden="true" class="arrow">&#8594;</span>`;
  return `<form action="/sign-in" method="post"><input type="hidden" name="do" value="space"><input type="hidden" name="lang" value="${esc(lang)}"><input type="hidden" name="choice" value="${esc(choice)}"><button class="space" name="id" value="${esc(space.id)}" type="submit">${label}</button></form>`;
}

export function choosePage(
  { res, lang, brand }: View,
  selection: string,
  spaces: Listed[]
): void {
  const choice = hashSecret(selection);
  const page = inLang(lang, () => {
    const title = L("server.cloud.choose");
    const buttons = spaces.map((s) => row(s, lang, choice)).join("");
    return signInCard({
      lang,
      brand,
      title,
      tab: `${title} · ${brand.name}`,
      text: L("server.cloud.detail"),
      inner: `${STYLE}<div class="spaces">${buttons}</div><form method="post" action="/sign-in"><input type="hidden" name="lang" value="${esc(lang)}"><button type="submit" class="link" name="do" value="change">${esc(L("shared.signIn.changeEmail"))}</button></form>`,
    });
  });
  formPage(res, page);
}

const SEND = 'document.getElementById("open-space").submit()';
const SCRIPT = createHash("sha256").update(SEND).digest("base64");

export function enterPage(
  { res, lang, brand }: View,
  handoff: { origin: string; name: string } & (
    | { ticket: string }
    | { resume: string }
  )
): void {
  const { name, origin } = handoff;
  const [field, value] =
    "ticket" in handoff
      ? (["ticket", handoff.ticket] as const)
      : (["resume", handoff.resume] as const);
  const page = inLang(lang, () => {
    const title = L("server.cloud.opening", { space: name });
    const inner = `<form method="post" action="${esc(origin)}/cloud/enter" id="open-space"><input type="hidden" name="${field}" value="${esc(value)}"><button class="go" type="submit">${esc(L("shared.signIn.enter"))}</button></form><script>${SEND}</script>`;
    return signInCard({
      brand,
      lang,
      title,
      tab: title,
      text: new URL(origin).host,
      inner,
    });
  });
  // 'same-origin' or 'no-referrer' would send a null Origin to the workspace.
  const policy = PAGE_CSP.replace(
    "form-action 'self'",
    `form-action ${origin}`
  );
  res
    .writeHead(200, {
      ...PAGE_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "origin",
      "cache-control": "no-store, no-transform",
      "content-security-policy": `${policy}; base-uri 'none'; script-src 'sha256-${SCRIPT}'`,
    })
    .end(page);
}
