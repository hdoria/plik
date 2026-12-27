// The screen while a Tucano opens: the Tuca at work (or the company's own icon), a bar going and what's happening, and
// after a while a word that it's slower than usual. One markup for both moments of the wait, so the one turns
// into the other with nothing seen to change: the server's page has it before the app's script has
// come down (src/server/index.ts index()), and the app shows it until the workspace arrives
// (App.tsx BootWait). Styles in styles.css (.boot-wait), which the page loads before its body.

// Past this, counted from the page's start, the screen says it's taking longer than usual.
export const BOOT_SLOW_MS = 8000

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// The app's toucan (TucaMark in components/ui.tsx) as plain markup, its beak going as when he works.
const BIRD =
  '<svg class="boot-wait__bird avatar avatar--tuca is-busy" width="64" height="64" viewBox="0 0 100 100" aria-hidden="true">' +
  '<defs><clipPath id="boot-tuca-clip"><rect width="100" height="100" rx="28"/></clipPath></defs>' +
  '<g clip-path="url(#boot-tuca-clip)">' +
  '<rect width="100" height="100" fill="#F1ECE2"/>' +
  '<circle cx="27" cy="73" r="48" fill="#121212"/>' +
  '<g class="tuca__eye"><circle cx="38" cy="47" r="14" fill="#fff"/><circle cx="43" cy="47" r="5.5" fill="#121212"/></g>' +
  '<path class="tuca__jaw" d="M53 57 L95 57 Q86 70 53 71 Z" fill="#E5531F"/>' +
  '<path d="M53 24 Q84 25 93 44 L96 57 L53 57 Z" fill="#FF8C24"/>' +
  '<path d="M83 57 A9 12 0 0 1 97 47 L97 57 Z" fill="#121212"/>' +
  '</g></svg>'

// The address inside a string of CSS, where a quote, a backslash or a line's end would close it.
const inCss = (src: string): string => src.replaceAll(/["\\\n\r\f]/gu, (c) => `\\${(c.codePointAt(0) ?? 0).toString(16)} `)

// A company's own icon in the toucan's place and at its size. A background and not an <img>: its place is there before
// it comes, and one that never comes leaves the plate, where some browsers draw a broken picture.
const iconAt = (src: string): string =>
  `<span class="boot-wait__icon" style="${escape(`background-image:url("${inCss(src)}")`)}" aria-hidden="true"></span>`

// `icon`: where the server serves the company's own icon. Without one, the toucan.
// The word that it's slow is always in it, unseen until whoever shows it adds the class `is-slow`: drawn again
// with the class, everything on it would start over.
export function bootScreen(o: { title: string; slow: string; icon?: string | null; fade?: boolean }): string {
  const cls = `boot-wait${o.fade === false ? ' boot-wait--now' : ''}`
  return (
    `<div class="${cls}" role="status" aria-live="polite">` +
    (typeof o.icon === 'string' ? iconAt(o.icon) : BIRD) +
    `<p class="boot-wait__title">${escape(o.title)}</p>` +
    '<div class="boot-wait__bar" aria-hidden="true"><i></i></div>' +
    `<p class="boot-wait__slow">${escape(o.slow)}</p>` +
    '</div>'
  )
}
