// The app's own page (docs/desktop-client.md): where someone signs in to a
// server, and the servers this computer already has. A server's page
// (src/main/servers.ts) goes over it, under this page's bar.
//
// It reaches main only through src/preload/connect.ts, and only draws: where the
// person is in signing in comes from door.ts, words included, and a link they
// paste is asked about by main, with the server's address. What it says of a
// newer version of the app comes from update-note.ts the same way. It loads
// nothing, not even its own mark, which it paints dot by dot.
import { IDENTITY } from "../shared/identity";
import { L, tagOf } from "../shared/lang";
import type { Lang } from "../shared/lang";
import { PRODUCT } from "../shared/product";

export const CONNECT_URL = `${IDENTITY.scheme}://desktop/connect`;
export const CONNECT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// The product's icon as dots: red, green, blue and alpha, `side` by `side`.
export interface Mark {
  dots: string;
  side: number;
}
export interface ConnectPage {
  lang: Lang;
  // The computer has a database from before the app was only a client.
  localKept: boolean;
  mac: boolean;
  mark?: Mark | undefined;
}

const esc = (text: string): string =>
  text.replaceAll(/[&<>"']/gu, (c) => `&#${String(c.codePointAt(0))};`);
const inScript = (value: unknown): string =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

const style = (mac: boolean): string => `
:root{color-scheme:light dark;--bg:#f3f0ea;--card:#fffefb;--ink:#1d1a16;--ink2:#4a443c;--ink3:#6b655c;--line:#e8e3da;--field:#8f877a;--go:#c24a12;--go-ink:#a83c0c;--bad:#b3261e}
@media(prefers-color-scheme:dark){:root{--bg:#141312;--card:#22201e;--ink:#f3efe8;--ink2:#cfc8bd;--ink3:#a39b8f;--line:#34312d;--field:#7d766b;--go-ink:#f08a52;--bad:#ff8a80}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
#top{position:fixed;inset:0 0 auto 0;height:40px;-webkit-app-region:drag}
#bar{display:flex;position:fixed;z-index:1;inset:0 0 auto 0;height:40px;align-items:center;gap:10px;padding:0 12px 0 ${mac ? 84 : 12}px;border-bottom:1px solid transparent;-webkit-app-region:drag}
body:is(.on-server,.has-camera) #bar{background:var(--bg);border-color:var(--line)}
body:not(.on-server) :is(#back,#bar-name){display:none}body.on-server .wrap{visibility:hidden}
body.is-covered :is(#top,#bar){display:none}
#bar button{-webkit-app-region:no-drag;flex:none}#bar-name{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#cameras{display:flex;flex:0 2 auto;gap:8px;min-width:0;margin-left:auto}
#cameras .camera{display:flex;flex:0 1 auto;align-items:center;min-width:0;font-size:14px;white-space:pre}
.camera::before{content:'';flex:none;width:10px;height:10px;margin-right:8px;border-radius:50%;background:var(--bad)}
.camera b{direction:rtl;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.wrap{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:56px 24px 32px}
main,section{width:100%;max-width:420px;background:var(--card);border-radius:22px;box-shadow:0 0 0 1px var(--line)}
main{padding:32px}section{padding:20px 24px}
#mark{display:block;width:72px;height:72px;margin:0 0 16px -7px}
h1{margin:0;font-size:26px;line-height:1.2;font-weight:750;letter-spacing:-.015em;overflow-wrap:anywhere;text-wrap:balance}
h2{margin:0 0 4px;font-size:14px;font-weight:600}
p{margin:8px 0 0;color:var(--ink2);overflow-wrap:anywhere;text-wrap:pretty}
form{display:grid;gap:16px;margin:24px 0 0}
.field{display:grid;gap:6px}label{font-size:14px;font-weight:600}label span{font-weight:400;color:var(--ink3)}
input{width:100%;height:46px;border:1px solid var(--field);border-radius:12px;padding:0 14px;font:inherit;background:var(--card);color:var(--ink)}
input[aria-invalid]{border-color:var(--bad)}
input[name=code]{height:56px;font-size:26px;font-weight:600;letter-spacing:.28em;font-variant-numeric:tabular-nums;padding-left:20px}
button{font:inherit;cursor:pointer;color:inherit}button:disabled{cursor:default}
.go{height:46px;border:0;border-radius:12px;font-weight:650;width:100%;background:var(--go);color:#fff}.go:disabled{opacity:.6}
.plain{height:32px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.link{background:none;border:0;padding:0;min-height:36px;font-size:14px;color:var(--go-ink);text-decoration:underline;text-underline-offset:3px}
.link:disabled{color:var(--ink3);text-decoration:none}
.more{display:flex;flex-wrap:wrap;column-gap:20px;align-items:center;margin-top:12px;color:var(--ink3);font-size:14px}.more:empty{display:none}
#host{font-weight:600;color:var(--ink2);overflow-wrap:anywhere}#host:has(~ .link ~ .link){flex-basis:100%}
:is(a,input,button,summary):focus-visible{outline:2px solid var(--go-ink);outline-offset:2px}
.err,.note{margin:16px 0 0;padding:12px 14px;border-radius:12px;color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
.err{color:var(--bad);font-weight:550;box-shadow:inset 0 0 0 1px currentColor}
details{margin-top:12px;border-top:1px solid var(--line);padding-top:12px}summary{cursor:pointer;font-size:14px;min-height:28px;color:var(--ink2)}
#pair{grid-template-columns:1fr auto;gap:8px;margin-top:12px}#pair button{height:46px;border-radius:12px}
#status:empty{display:none}#status strong{display:block;color:var(--ink)}
ul{list-style:none;margin:0;padding:0}
li{display:flex;align-items:center;gap:8px;padding:8px 0}li+li{border-top:1px solid var(--line)}
li span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.space{min-width:0;flex:1;overflow-wrap:anywhere}
.space strong,.space span{display:block}
.space span{color:var(--ink3);font-size:13px;white-space:normal}
#spaces:not(:empty){margin-top:16px}
#spaces li{flex-wrap:wrap;padding:12px 0}
#spaces .space{flex-basis:144px}
#spaces .plain{height:auto;min-height:38px}
#spaces .open{font-weight:600;color:var(--go-ink)}
#update.is-empty{position:absolute;width:0;padding:0;box-shadow:none}
#update p{display:inline}#update-progress{font-variant-numeric:tabular-nums;color:var(--ink3)}
#update .plain{display:inline-flex;align-items:center;margin-top:12px;font-weight:600;color:inherit;text-decoration:none}
small{display:block;max-width:420px;font-size:13px;color:var(--ink3);text-align:center;text-wrap:pretty}
`;

// How each field is typed: the words come with the step (door.ts DoorField).
const FIELDS = {
  about: { maxLength: 200 },
  address: { autocapitalize: "none", inputMode: "url", maxLength: 300 },
  code: { autocomplete: "one-time-code", inputMode: "numeric", maxLength: 20 },
  email: {
    autocapitalize: "none",
    autocomplete: "email",
    inputMode: "email",
    maxLength: 254,
    type: "email",
  },
  person: { autocomplete: "name", maxLength: 60 },
};

const SCRIPT = `
const api = window.tucanoConnect
const $ = (id) => document.getElementById(id)
const make = (tag, props) => Object.assign(document.createElement(tag), props)
const button = (label, run, cls) => make('button', { type: 'button', textContent: label, className: cls, onclick: run })
let drawn = ''
let step = ''
let busy = false
let timer

function hold(on) {
  busy = on
  for (const b of document.querySelectorAll('main button')) b.disabled = on || b.dataset.wait === 'yes'
  $('door').setAttribute('aria-busy', String(on))
}
async function act(action) {
  if (busy) return
  hold(true)
  if ($('go')) $('go').textContent = t.wait
  try {
    draw(await api.door(action), true)
  } finally {
    hold(false)
  }
}
function field(f, view) {
  const box = make('div', { className: 'field' })
  const input = make('input', { id: f.name, name: f.name, type: 'text', required: f.name !== 'about', spellcheck: false, value: f.value || '' })
  for (const [name, value] of Object.entries(fields[f.name])) input[name] = value
  const label = make('label', { htmlFor: f.name, textContent: f.label })
  if (f.hint) label.append(' ', make('span', { textContent: f.hint }))
  if (view.error && f === view.fields[0]) {
    input.setAttribute('aria-invalid', 'true')
    input.setAttribute('aria-describedby', 'err')
  }
  box.append(label, input)
  return box
}
function link(l) {
  const b = button(l.label, () => act({ do: l.do }), 'link')
  if (l.after) {
    b.dataset.wait = 'yes'
    b.disabled = true
    b.textContent = l.after.text
    timer = setTimeout(() => {
      delete b.dataset.wait
      b.disabled = busy
      b.textContent = l.label
    }, l.after.seconds * 1000)
  }
  return b
}
function spaceName(name, host) {
  const box = make('div', { className: 'space' })
  box.append(make('strong', { textContent: name }), make('span', { textContent: host }))
  return box
}
function choice(s) {
  const li = document.createElement('li')
  li.append(spaceName(s.name, s.host))
  const open = s.saved ? () => api.open(s.saved) : () => act({ do: 'space', id: s.id })
  const label = s.saved ? t.openSaved : t.open
  const go = button(label, open, 'plain open')
  go.setAttribute('aria-label', label + ' · ' + s.name + ' · ' + s.host)
  li.append(go)
  if (!s.saved) {
    const add = button(t.add, () => act({ do: 'add', id: s.id }), 'plain')
    add.setAttribute('aria-label', t.add + ' · ' + s.name + ' · ' + s.host)
    li.append(add)
  }
  return li
}
function draw(view, asked) {
  if (!view) return
  const now = JSON.stringify({ ...view, links: view.links.map((l) => l.do) })
  if (!asked && now === drawn) return
  drawn = now
  clearTimeout(timer)
  const moved = step !== view.title + (view.go ? view.go.do : '')
  step = view.title + (view.go ? view.go.do : '')
  $('title').textContent = view.title
  $('text').textContent = view.text
  $('note').hidden = !view.note
  $('note').textContent = view.note || ''
  $('err').hidden = !view.error
  $('err').textContent = view.error || ''
  $('spaces').replaceChildren(...(view.spaces || []).map(choice))
  $('door').hidden = !view.go
  $('door').replaceChildren(...view.fields.map((f) => field(f, view)))
  if (view.go) $('door').append(make('button', { id: 'go', type: 'submit', className: 'go', textContent: view.go.label }))
  $('door').onsubmit = (e) => {
    e.preventDefault()
    const typed = {}
    for (const f of view.fields) typed[f.name] = $(f.name).value
    return act({ do: view.go.do, ...typed })
  }
  $('more').replaceChildren(...(view.host ? [make('span', { id: 'host', textContent: view.host })] : []), ...view.links.map(link))
  // With nothing to type, the button: it was drawn again, and the keyboard was on it.
  const first = view.fields[0] ? $(view.fields[0].name) : $('go') || $('spaces').querySelector('button')
  if (first && (moved || view.error || view.note || view.spaces) && !document.body.classList.contains('on-server')) first.focus()
}
// Whose camera is on, and the way there. Of a long address the end is what shows: whose it is comes last. What reads the
// page aloud says it as it comes, so what is there already stays as it is.
let filmed = '[]'
function cameras(list) {
  const on = list.filter((s) => s.camera).map((s) => ({ id: s.id, name: [s.spaceName, s.name].filter(Boolean).join(' · '), open: s.open }))
  document.body.classList.toggle('has-camera', on.length > 0)
  if (JSON.stringify(on) === filmed) return
  filmed = JSON.stringify(on)
  $('cameras').replaceChildren(...on.map((s) => {
    const mark = s.open ? make('span', { className: 'camera' }) : button('', () => api.open(s.id), 'plain camera')
    const name = make('bdi', { dir: 'ltr', textContent: s.name })
    const whose = document.createElement('b')
    whose.append(name)
    mark.append(t.camera[0], whose, t.camera[1])
    mark.title = t.camera.join(s.name)
    return mark
  }))
}
async function render() {
  const list = await api.list()
  cameras(list)
  const open = list.find((s) => s.open)
  if (open) {
    drawn = ''
    $('link').value = ''
    $('with-link').open = false
    say('', '')
  }
  document.body.classList.toggle('on-server', !!open)
  // The server's page fills the window: the strips that move it would take the clicks meant for that page.
  document.body.classList.toggle('is-covered', !!open && open.own)
  $('bar-name').textContent = open ? [open.spaceName, open.name].filter(Boolean).join(' · ') : ''
  $('servers').replaceChildren(...list.map((s) => {
    const li = document.createElement('li')
    const forget = button(t.forget, () => api.forget(s.id), 'plain')
    asLetGo(forget, forget)
    const name = s.spaceName ? spaceName(s.spaceName, s.name) : make('span', { textContent: s.name })
    li.append(name, button(t.open, () => api.open(s.id), 'plain'), forget)
    return li
  }))
  $('known').hidden = list.length === 0
  if (!busy) draw(await api.door({}))
}
function say(title, detail) {
  $('status').replaceChildren(...(title ? [make('strong', { textContent: title })] : []), detail || '')
}
$('pair').onsubmit = async (e) => {
  e.preventDefault()
  $('connect').disabled = true
  say('', t.connecting)
  try {
    const r = await api.pair($('link').value)
    if (r.result === 'paired' || r.result === 'invite') {
      $('link').value = ''
      $('with-link').open = false
    }
    say(r.title, r.detail)
  } finally {
    $('connect').disabled = false
  }
}
// Text already there stays as it is: what reads the page aloud says it again each time it is written.
async function renderUpdate() {
  const note = await api.update()
  const { download, progress, restart, text } = note || { text: '' }
  $('update').classList.toggle('is-empty', !note)
  if ($('update-text').textContent !== text) $('update-text').textContent = text
  $('update-progress').textContent = progress || ''
  $('restart').hidden = !restart
  $('restart').textContent = restart || ''
  $('download').hidden = !download
  if (download) Object.assign($('download'), { href: download.url, textContent: download.label })
}
$('restart').onclick = () => api.installUpdate()
// Enter presses the button as it is let go, like Space: held down, it would go on to answer the question the app opens.
function asLetGo(place, button) {
  let pressed = false
  place.onkeydown = (e) => {
    // The Enter that ends a character being composed is not for the button. And a Mac never says that a key was let go
    // with Cmd down, as it may be just after pasting: that one acts as it goes down, once.
    if (e.key !== 'Enter' || e.isComposing || (e.metaKey && !e.repeat)) return
    e.preventDefault()
    if (!e.repeat) pressed = true
  }
  // Only its own: whoever types fast may let Tab go with Enter already down.
  place.onkeyup = (e) => {
    if (e.key !== 'Enter' || !pressed) return
    pressed = false
    button.click()
  }
  place.onblur = () => {
    pressed = false
  }
}
asLetGo($('restart'), $('restart'))
asLetGo($('link'), $('connect'))
asLetGo($('connect'), $('connect'))
$('back').onclick = () => api.back()
api.onChanged(render)
api.onUpdate(renderUpdate)
if (mark) {
  const dots = Uint8ClampedArray.from(atob(mark.dots), (c) => c.charCodeAt(0))
  $('mark').getContext('2d').putImageData(new ImageData(dots, mark.side, mark.side), 0, 0)
}
void render()
void renderUpdate()
`;

function markup(page: ConnectPage): string {
  const side = page.mark?.side ?? 0;
  const mark = page.mark
    ? `<canvas id="mark" width="${side}" height="${side}" aria-hidden="true"></canvas>`
    : "";
  const link = esc(L("main.connect.link"));
  return [
    `<div id="top"></div><div id="bar"><button id="back" type="button" class="plain">${esc(L("main.connect.back"))}</button><span id="bar-name"></span><div id="cameras" role="status"></div></div>`,
    `<div class="wrap"><section id="update" class="is-empty"><p id="update-text" role="status"></p> <span id="update-progress"></span>`,
    `<div><button id="restart" type="button" class="plain" hidden></button><a id="download" class="plain" target="_blank" rel="noreferrer" hidden></a></div></section>`,
    `<main>${mark}<h1 id="title"></h1><p id="text"></p><p class="note" id="note" role="alert" hidden></p><p class="err" id="err" role="alert" hidden></p>`,
    `<form id="door"></form><ul id="spaces" aria-labelledby="title"></ul><div class="more" id="more"></div>`,
    `<details id="with-link"><summary>${esc(L("main.connect.haveLink"))}</summary><p>${esc(L("main.connect.lead"))}</p>`,
    `<form id="pair"><input id="link" type="password" aria-label="${link}" placeholder="${link}" autocomplete="off" spellcheck="false" required><button id="connect" type="submit" class="plain">${esc(L("main.servers.connect"))}</button></form>`,
    `<p id="status" role="status" aria-live="polite"></p></details></main>`,
    `<section id="known" hidden><h2>${esc(L("main.connect.servers"))}</h2><ul id="servers"></ul></section>`,
    page.localKept ? `<small>${esc(L("main.connect.localKept"))}</small>` : "",
    "</div>",
  ].join("\n");
}

export function connectPage(page: ConnectPage): string {
  const words = {
    add: L("main.connect.add"),
    // Before the server and after it.
    camera: L("main.servers.cameraIsOnAt", { server: "\n" }).split("\n"),
    connecting: L("main.connect.connecting"),
    forget: L("main.servers.forget"),
    open: L("main.connect.open"),
    openSaved: L("main.connect.openSaved"),
    wait: L("main.connect.wait"),
  };
  return [
    `<!doctype html><html lang="${esc(tagOf(page.lang))}"><head><meta charset="utf-8"><title>${esc(PRODUCT.displayName)}</title><style>${style(page.mac)}</style></head>`,
    `<body>${markup(page)}`,
    `<script>const t = ${inScript(words)}\nconst fields = ${inScript(FIELDS)}\nconst mark = ${inScript(page.mark ?? null)}\n${SCRIPT}</script></body></html>`,
  ].join("\n");
}
