// The page someone sees when this browser isn't signed in: their email, then
// the code sent to it, then their name when an invite waits for that address
// (docs/adr/0013). Without an SMTP server it only says how to come in. Light and
// dark, and the brand is this server's. It works without script: the one it may
// be sent with only empties the tab (forget-texts.ts).
import { L, LANGS, langName, tagOf } from "../shared/lang";
import type { Lang } from "../shared/lang";
import type { InviteInfo } from "../shared/types";
import { pageHead, pageMark } from "./brand";
import type { PageBrand } from "./brand";
import { esc, roleLine } from "./people";

export type SignInStep =
  // The link they opened lets nobody in any more.
  | { step: "dead" }
  // `info`: who made that link, and what they join as.
  | { email?: string; info?: InviteInfo | undefined; step: "email" }
  // One person's invite, whose code goes to the address it was made for.
  // `sentTo`: that address, in part.
  | { info: InviteInfo; sentTo: string; step: "invite" }
  // `shown`: which invite this is, for the form to bring back. `changed`: it
  // isn't the one they were reading before.
  | {
      about?: string;
      changed?: boolean;
      info: InviteInfo;
      name?: string;
      shown?: string | undefined;
      step: "join";
    }
  | { email: string; resendIn: number; step: "code" }
  // The link asks for a code, and this server sends no email now.
  | { step: "no-code" }
  | { step: "no-email" };

export interface SignInPage {
  brand: PageBrand;
  cloud?: boolean;
  // Whether the company's account opens it too (docs/adr/0014).
  company?: boolean | undefined;
  error?: string | undefined;
  lang: Lang;
  // The link this page is at: one person's invite (`own`), or the one for several
  // people (docs/adr/0020). Its forms and its languages carry the code, so every
  // answer comes back to it.
  link?: { app?: string | undefined; code: string; own: boolean } | undefined;
  // This device's key was taken away.
  removed?: boolean | undefined;
}

const STYLE = `
:root{--bg:#f3f0ea;--card:#fffefb;--ink:#1d1a16;--ink2:#4a443c;--ink3:#6b655c;--line:#e8e3da;--field:#8f877a;--go:#c24a12;--go-ink:#a83c0c;--bad:#b3261e}
@media(prefers-color-scheme:dark){:root{--bg:#141312;--card:#22201e;--ink:#f3efe8;--ink2:#cfc8bd;--ink3:#a39b8f;--line:#34312d;--field:#7d766b;--go:#c24a12;--go-ink:#f08a52;--bad:#ff8a80}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;padding:24px 16px}
main{width:100%;max-width:420px;background:var(--card);border-radius:22px;box-shadow:0 0 0 1px var(--line);padding:32px}
.brand-mark{margin-bottom:20px}
h1{margin:0;font-size:27px;line-height:1.2;font-weight:750;letter-spacing:-.015em;overflow-wrap:anywhere;text-wrap:balance}
p{margin:8px 0 0;color:var(--ink2);overflow-wrap:anywhere;text-wrap:pretty}
form{margin:0}form.main{display:grid;gap:16px;margin-top:24px}
.field{display:grid;gap:6px}label{font-size:14px;font-weight:600}label span{font-weight:400;color:var(--ink3)}
input:not([type=hidden]){width:100%;height:50px;border:1px solid var(--field);border-radius:12px;padding:0 14px;font:inherit;background:var(--card);color:var(--ink)}
input[aria-invalid]{border-color:var(--bad)}
input.code{height:60px;font-size:28px;font-weight:600;letter-spacing:.28em;font-variant-numeric:tabular-nums;padding-left:20px}
.wrap main .go{height:50px;border:0;border-radius:12px;font:inherit;font-weight:650;cursor:pointer;width:100%}
button{background:var(--go);color:#fff}
.wrap main a.go{display:grid;place-items:center;margin-top:16px;height:auto;min-height:50px;padding:12px;text-align:center;text-decoration:none;color:var(--ink);box-shadow:inset 0 0 0 1px var(--field)}
.wrap main a.alone{margin-top:24px;background:var(--go);color:#fff;box-shadow:none}
.wrap main .link{background:none;border:0;padding:0;min-height:44px;font:inherit;font-size:15px;color:var(--go-ink);text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.wrap main a.link{display:inline-flex;align-items:center}
.more{display:flex;flex-wrap:wrap;column-gap:20px;margin-top:12px;align-items:center}
.again{display:grid}.again>*{grid-area:1/1}.again span{color:var(--ink3);font-size:15px;align-self:center;animation:gone 0s var(--wait) forwards}
.again form{visibility:hidden;animation:here 0s var(--wait) forwards}
@keyframes here{to{visibility:visible}}@keyframes gone{to{visibility:hidden}}
:is(input,button,a):focus-visible{outline:2px solid var(--go-ink);outline-offset:2px}
.err,.note{margin:16px 0 0;padding:12px 14px;border-radius:12px;box-shadow:inset 0 0 0 1px var(--line);color:var(--ink)}
.err{color:var(--bad);font-weight:550;box-shadow:inset 0 0 0 1px currentColor}
.langs{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 16px;font-size:14px;color:var(--ink3)}
.langs>*{padding:10px 0}.langs a{color:inherit}.langs strong{color:var(--ink);font-weight:600}
@media(max-width:480px){main{padding:24px 20px}}
`.replaceAll("\n", "");

// The public page knows the installation's look before it knows a person.
// Keep the keys out of the form and leave room for them even on a tall step.
const KEY_STYLE = `
:root{--bg:#f5f6fc;--card:#fff;--ink:#1d1e2c;--ink2:#41445a;--ink3:#5c5f74;--line:#e0e1ee;--field:#858599;--sky:#e7e5fd;--cap:#9185df;--edge:#6552ba;--face:#fff5;--row:#c6bff2;--go:#5b34d6;--go-ink:#5234b7}
@media(prefers-color-scheme:dark){:root{--bg:#14151b;--card:#20212f;--ink:#f5f6fc;--ink2:#d6d9eb;--ink3:#b9bcd2;--line:#363846;--field:#777a96;--sky:#282448;--cap:#413778;--edge:#2e255c;--face:#fff2;--row:#403a76;--go:#7debc3;--go-ink:#7debc3}}
.wrap{position:relative;padding-bottom:88px;background:linear-gradient(var(--bg) 60%,var(--sky))}
.wrap main{box-shadow:0 0 0 1px var(--line),0 16px 52px -26px #1d1e2c38}
.wrap main button.go,.wrap main a.alone{background:#ffc928;color:#1d1e2c}
.wrap main button.go:hover,.wrap main a.alone:hover{background:#ffd555}
.keys{display:flex;justify-content:center;gap:4px;position:absolute;bottom:0;left:0;right:0;height:82px;overflow:hidden;pointer-events:none}
.keys span{flex:0 0 56px;height:90px;margin-top:38px;border-radius:12px;background:var(--cap);box-shadow:inset 0 -39px 0 var(--edge),25px -20px 0 -2px var(--row)}
.keys span:nth-child(3n){margin-top:29px}
.keys span:nth-child(4n){margin-top:45px}
.keys span:nth-child(5n){margin-top:35px}
.keys span::before{content:attr(data-key);display:grid;place-items:center;border-radius:9px;margin:4px;height:42px;background:var(--face);color:#1d1e2c;font-size:20px;font-weight:750}
.keys span[data-key]{margin-top:20px;--face:#fff3}
.keys [data-key="esc"]{--cap:#ff73b9;--edge:#d94794}
.keys [data-key="F5"]{--cap:#ffc928;--edge:#d49b12}
.keys [data-key="#"]{--cap:#7debc3;--edge:#48ba94}
.keys [data-key="@"]{--cap:#5fc5fa;--edge:#319bcc}
@media(max-width:560px){.keys{gap:3px;height:68px}.keys span{flex-basis:44px;border-radius:10px}.keys span::before{height:35px;font-size:16px;margin:3px}.wrap{padding-bottom:74px}}
@media(max-height:640px){.keys{display:none}.wrap{padding-bottom:24px}}
`.replaceAll("\n", "");

const blank = "<span></span>";
const row = [
  blank.repeat(14),
  '<span data-key="esc"></span>',
  blank.repeat(4),
  '<span data-key="F5"></span>',
  blank.repeat(5),
  '<span data-key="#"></span>',
  blank.repeat(4),
  '<span data-key="@"></span>',
  blank.repeat(14),
].join("");
const KEYBOARD = `<div class="keys" aria-hidden="true">${row}</div>`;

const hidden = (name: string, value: string): string =>
  `<input type="hidden" name="${name}" value="${esc(value)}">`;

// One of the page's forms: what it asks for, and in which language to answer.
const form = (
  what: string,
  { lang, link }: SignInPage,
  inner: string,
  cls = ""
): string =>
  `<form method="post" action="./sign-in"${cls ? ` class="${cls}"` : ""}>${hidden("do", what)}${hidden("lang", lang)}${link ? hidden("invite", link.code) : ""}${inner}</form>`;

const go = (text: string): string =>
  `<button class="go" type="submit">${esc(text)}</button>`;

// The link this page is at, in the address of another one.
const atLink = ({ link }: SignInPage): string =>
  link ? `invite=${esc(encodeURIComponent(link.code))}&amp;` : "";

type Checked = Pick<SignInPage, "error">;

const wrong = (page: Checked): string =>
  page.error === undefined ? "" : ' aria-invalid="true" aria-describedby="err"';

export const wrongNote = (page: Checked): string =>
  page.error === undefined
    ? ""
    : `<p class="err" id="err" role="alert">${esc(page.error)}</p>`;

// The way in with the company's account: a link, so it takes no script. Alone,
// it is the page's one way in. The company's account takes one person's invite,
// and not the link for several people (docs/adr/0020): with that one, whoever has
// an invite of their own would be told that it stopped.
function companyLink(page: SignInPage, alone: boolean): string {
  const text = esc(L("shared.signIn.company"));
  return page.company === true
    ? `<a class="go${alone ? " alone" : ""}" href="./sign-in/company?${page.link?.own === true ? atLink(page) : ""}lang=${esc(page.lang)}">${text}</a>`
    : "";
}

// Another address, for whoever may give one: an invite's code goes only to the
// one it was made for.
const change = (page: SignInPage): string =>
  page.link?.own === true
    ? ""
    : form(
        "change",
        page,
        `<button class="link" type="submit">${esc(L("shared.signIn.changeEmail"))}</button>`
      );

function emailStep(page: SignInPage, email: string): string {
  const field = `<div class="field"><label for="email">${esc(L("shared.signIn.email"))}</label><input id="email" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" required autofocus value="${esc(email)}"${wrong(page)}></div>`;
  return form("email", page, field + go(L("shared.signIn.sendCode")), "main");
}

function codeStep(page: SignInPage, resendIn: number): string {
  const field = `<div class="field"><label for="code">${esc(L("shared.signIn.code"))}</label><input id="code" class="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="\\s*(?:[0-9][\\s\\-]*){6}" title="${esc(L("shared.signIn.codeShape"))}" maxlength="20" required autofocus${wrong(page)}></div>`;
  const resend = form(
    "resend",
    page,
    `<button class="link" type="submit">${esc(L("shared.signIn.resend"))}</button>`
  );
  const wait = `<span>${esc(L("shared.signIn.resendSoon"))}</span>`;
  return `${form("code", page, field + go(L("shared.signIn.enter")), "main")}<div class="more"><div class="again" style="--wait:${Math.max(0, Math.ceil(resendIn))}s">${wait}${resend}</div>${change(page)}</div>`;
}

// What someone new says of themselves, filled in with what they typed or what the
// invite says, on the company account's page too.
export function newcomerFields(
  page: Checked,
  { about, info, name }: { about?: string; info: InviteInfo; name?: string }
): string {
  return [
    `<div class="field"><label for="name">${esc(L("shared.invite.yourName"))}</label><input id="name" name="name" autocomplete="name" maxlength="60" required autofocus value="${esc(name ?? info.name ?? "")}"${wrong(page)}></div>`,
    `<div class="field"><label for="about">${esc(L("shared.invite.whatYouDo"))} <span>${esc(L("shared.invite.aboutHintOptional"))}</span></label><input id="about" name="about" maxlength="200" value="${esc(about ?? info.about ?? "")}"></div>`,
  ].join("");
}

// Who invited them, when it is known, and what they join as.
export function invitedText(info: InviteInfo, product: string): string {
  const { by = "" } = info;
  const invited =
    by === ""
      ? L("shared.invite.youWereInvited", { product })
      : L("shared.invite.byInvitedYou", { by });
  return `${invited}. ${roleLine(info, product)}`;
}

function joinStep(
  page: SignInPage,
  step: Extract<SignInStep, { step: "join" }>
): string {
  const { changed, shown = "" } = step;
  const answer = [
    hidden("shown", shown),
    changed === true ? hidden("changed", "yes") : "",
    newcomerFields(page, step),
    go(L("shared.invite.joinTheTeam")),
  ].join("");
  return `${form("join", page, answer, "main")}<div class="more">${change(page)}</div>`;
}

interface Said {
  inner: string;
  text: string;
  title: string;
}

// Of one person's invite that stopped, the page says the same whatever became of
// it: that it was used would tell whoever holds a forwarded link that the address
// is of someone here. So the way in for whoever used it is on it always.
function deadInner(page: SignInPage): string {
  const front = `./?lang=${esc(page.lang)}`;
  return page.link?.own === true
    ? `<p>${esc(L("server.people.deadUsed"))}</p><a class="go alone" href="${front}">${esc(L("server.people.deadSignIn"))}</a>`
    : `<div class="more"><a class="link" href="${front}">${esc(L("server.people.deadOpen", { product: page.brand.name }))}</a></div>`;
}

// What a link that stopped says: which of them it was tells why it may have.
const deadText = ({ link }: SignInPage): string =>
  link?.own === false
    ? L("shared.invite.sharedDeadText")
    : L("shared.invite.deadText");

function joinSaid(
  page: SignInPage,
  step: Extract<SignInStep, { step: "join" }>
): Said {
  if (step.info.role === undefined) {
    return {
      inner: `<div class="more">${change(page)}</div>`,
      text: deadText(page),
      title: L("shared.invite.deadTitle"),
    };
  }
  return {
    inner: joinStep(page, step),
    text: invitedText(step.info, page.brand.name),
    title: L("shared.signIn.joinTitle"),
  };
}

const invitedTitle = ({ by = "" }: InviteInfo, product: string): string =>
  by === ""
    ? L("shared.invite.youWereInvited", { product })
    : L("shared.invite.byInvitedYou", { by });

// Whoever opens it may have the app there, as on the page of any invite.
const appNote = ({ brand, link }: SignInPage): string =>
  link?.app === undefined
    ? ""
    : `<p>${esc(L("server.people.haveApp", { product: brand.name }))} <a class="link" href="${esc(link.app)}">${esc(L("server.people.openInApp"))}</a></p>`;

// The first step of whoever opened the link for several people: who made it and
// what they join as come before their address.
function linkSaid(page: SignInPage, email: string, info: InviteInfo): Said {
  const product = page.brand.name;
  return {
    inner: emailStep(page, email) + appNote(page),
    text: `${roleLine(info, product)} ${L("shared.invite.sharedEmail")}`,
    title: invitedTitle(info, product),
  };
}

// The same of one person's invite. There is no address to type: whoever it isn't
// for needs an invite of their own.
function inviteSaid(
  page: SignInPage,
  { info, sentTo }: Extract<SignInStep, { step: "invite" }>
): Said {
  const product = page.brand.name;
  const send = form("email", page, go(L("shared.signIn.sendCode")), "main");
  return {
    inner: [
      `<p>${esc(L("shared.invite.codeTo", { email: sentTo }))} ${esc(L("shared.invite.notYourEmail"))}</p>`,
      send,
      companyLink(page, false),
      appNote(page),
    ].join(""),
    text: roleLine(info, product),
    title: invitedTitle(info, product),
  };
}

// A link that asks for a code while none can go: nothing of who made it or whom it
// is for. The company's account proves an address without one, so it still takes
// one person's invite.
function noCodeSaid(page: SignInPage): Said {
  if (page.company === true && page.link?.own === true) {
    return {
      inner: companyLink(page, true),
      text: L("shared.invite.noCodeCompany"),
      title: L("shared.invite.youWereInvited", { product: page.brand.name }),
    };
  }
  return {
    inner: "",
    text: L("shared.invite.noCodeText"),
    title: L("shared.invite.noCodeTitle"),
  };
}

function said(page: SignInPage, step: SignInStep): Said {
  const product = page.brand.name;
  if (step.step === "no-code") {
    return noCodeSaid(page);
  }
  if (step.step === "dead") {
    return {
      inner: deadInner(page),
      text: deadText(page),
      title: L("shared.invite.deadTitle"),
    };
  }
  if (step.step === "invite") {
    return inviteSaid(page, step);
  }
  if (step.step === "email" && step.info !== undefined) {
    return linkSaid(page, step.email ?? "", step.info);
  }
  if (step.step === "join") {
    return joinSaid(page, step);
  }
  if (step.step === "code") {
    const sent = L("shared.signIn.codeText", { email: step.email });
    const own = page.link?.own === true;
    const code = codeStep(page, step.resendIn);
    return {
      // An invite's page has no step before this one to go back to.
      inner: own ? code + companyLink(page, false) : code,
      text: own ? `${sent} ${L("shared.invite.notYourEmail")}` : sent,
      title: L("shared.signIn.codeTitle"),
    };
  }
  const asks = step.step === "email";
  const prompt =
    page.cloud === true
      ? L("server.cloud.email")
      : L("shared.signIn.emailText");
  return {
    inner:
      (asks ? emailStep(page, step.email ?? "") : "") +
      companyLink(page, !asks),
    text: asks ? prompt : L("shared.signIn.noEmail", { product }),
    title: L("shared.signIn.title", { product }),
  };
}

// It stays while they put something else right, or they would forget to look.
const changedNote = (step: SignInStep): string =>
  step.step === "join" && step.changed === true && step.info.role !== undefined
    ? `<p class="note" role="alert">${esc(L("shared.invite.changed"))}</p>`
    : "";

const languages = (page: SignInPage): string =>
  LANGS.map((l) =>
    l === page.lang
      ? `<strong aria-current="true">${esc(langName(l))}</strong>`
      : `<a href="./?${atLink(page)}lang=${esc(l)}" hreflang="${esc(tagOf(l))}" lang="${esc(tagOf(l))}">${esc(langName(l))}</a>`
  ).join("");

// The card every page of signing in is, the company account's too
// (company-sign-in-page.ts). `inner` and `foot` are HTML; the rest is text.
export function signInCard(o: {
  brand: PageBrand;
  foot?: string;
  inner: string;
  lang: Lang;
  tab: string;
  text: string;
  title: string;
}): string {
  const keyboard = o.brand.skin === "plik";
  return [
    `<!doctype html><html lang="${esc(tagOf(o.lang))}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light dark">`,
    `<title>${esc(o.tab)}</title><style>${STYLE}${keyboard ? KEY_STYLE : ""}</style>${pageHead(o.brand)}`,
    `<div class="wrap"><main>${pageMark(o.brand)}<h1>${esc(o.title)}</h1><p>${esc(o.text)}</p>${o.inner}</main>`,
    `${o.foot ?? ""}${keyboard ? KEYBOARD : ""}</div></html>`,
  ].join("");
}

// The caller renders it inside inLang(page.lang).
export function signInPage(page: SignInPage, step: SignInStep): string {
  const { inner, text, title } = said(page, step);
  const removed =
    page.removed === true
      ? `<p class="note" role="status">${esc(L("shared.signIn.removed"))}</p>`
      : "";
  const { brand, lang } = page;
  return signInCard({
    brand,
    foot: `<nav class="langs" aria-label="${esc(L("server.people.language"))}">${languages(page)}</nav>`,
    inner: removed + changedNote(step) + wrongNote(page) + inner,
    lang,
    tab:
      step.step === "email" || step.step === "no-email"
        ? title
        : `${title} · ${brand.name}`,
    text,
    title,
  });
}
