// The screen while the app opens: the key at work (or the company's own icon), a bar going and what's happening, and
// after a while a word that it's slower than usual. One markup for both moments of the wait, so the one turns
// into the other with nothing seen to change: the server's page has it before the app's script has
// come down (src/server/index.ts index()), and the app shows it until the workspace arrives
// (App.tsx BootWait). Styles in styles.css (.boot-wait), which the page loads before its body.

// Past this, counted from the page's start, the screen says it's taking longer than usual.
export const BOOT_SLOW_MS = 8000

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Atalho's small working state. Inline so it also appears before the first assets arrive.
const KEY =
  '<svg class="boot-wait__key" width="64" height="64" viewBox="0 0 100 100" aria-hidden="true">' +
  '<rect width="100" height="100" rx="24" fill="#1D1E2C"/>' +
  '<path fill="#FFC928" d="M22 25Q24 15 34 15H66Q76 15 78 25L92 63Q95 73 86 73H14Q5 73 8 63Z"/>' +
  '<path stroke="#1D1E2C" stroke-width="5" stroke-linecap="round" d="M35 24H65"/>' +
  '<rect x="20" y="34" width="60" height="32" rx="12" fill="#171926"/>' +
  '<path d="M36 50h.1M50 50h.1M64 50h.1" stroke="#FFDA65" stroke-width="8" stroke-linecap="round"/>' +
  '<rect x="27" y="78" width="46" height="5" rx="2.5" fill="#7DEBC3"/></svg>'

// The address inside a string of CSS, where a quote, a backslash or a line's end would close it.
const inCss = (src: string): string => src.replaceAll(/["\\\n\r\f]/gu, (c) => `\\${(c.codePointAt(0) ?? 0).toString(16)} `)

// A company's own icon in the key's place and at its size. A background and not an <img>: its place is there before
// it comes, and one that never comes leaves the plate, where some browsers draw a broken picture.
const iconAt = (src: string): string =>
  `<span class="boot-wait__icon" style="${escape(`background-image:url("${inCss(src)}")`)}" aria-hidden="true"></span>`

// `icon`: where the server serves the company's own icon. Without one, the key.
// The word that it's slow is always in it, unseen until whoever shows it adds the class `is-slow`: drawn again
// with the class, everything on it would start over.
export function bootScreen(o: { title: string; slow: string; icon?: string | null; fade?: boolean }): string {
  const cls = `boot-wait${o.fade === false ? ' boot-wait--now' : ''}`
  return (
    `<div class="${cls}" role="status" aria-live="polite">` +
    (typeof o.icon === 'string' ? iconAt(o.icon) : KEY) +
    `<p class="boot-wait__title">${escape(o.title)}</p>` +
    '<div class="boot-wait__bar" aria-hidden="true"><i></i></div>' +
    `<p class="boot-wait__slow">${escape(o.slow)}</p>` +
    '</div>'
  )
}
