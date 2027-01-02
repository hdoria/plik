// On the web, reconnecting reloads the page. Give the next copy of this tab
// one chance to pick up the open editor, without putting its text in the URL.
import { viewToHash } from './address'
import type { View, WikiPage } from './store'

type WikiView = Extract<View, { kind: 'wiki' }>
export interface WikiDraft {
  title?: string // absent for the schema, empty for a blank page
  name: string
  kind: string
  body: string
  hash?: string // the page the edit started on
  schema?: string // the schema has no version number
}

const key = 'tucano-wiki-reload'
const editors = new WeakMap<WikiView, WikiDraft>()

export function keepWikiEdit(you: string, draft: WikiDraft): void {
  try {
    sessionStorage.setItem(key, JSON.stringify({ you, path: location.pathname, draft }))
  } catch { /* A full or disabled store must not block reconnection. */ }
}

function valid(value: unknown): value is WikiDraft {
  if (!value || typeof value !== 'object') return false
  const d = value as Record<string, unknown>
  return typeof d.name === 'string' && typeof d.kind === 'string' && typeof d.body === 'string' &&
    (d.title === undefined ? typeof d.schema === 'string' && d.hash === undefined
      : typeof d.title === 'string' && d.schema === undefined && (d.hash === undefined || (typeof d.hash === 'string' && !!d.hash && !!d.title)))
}

export function resumeWiki(view: View | undefined, you: string | undefined, admin: boolean): View | undefined {
  try {
    const raw = sessionStorage.getItem(key)
    sessionStorage.removeItem(key)
    if (!raw || !you || view?.kind !== 'wiki') return view
    const [navigation] = performance.getEntriesByType('navigation')
    if (!navigation || !('type' in navigation) || navigation.type !== 'reload') return view
    const saved: unknown = JSON.parse(raw)
    if (!saved || typeof saved !== 'object' || !('you' in saved) || saved.you !== you ||
      !('path' in saved) || saved.path !== location.pathname || !('draft' in saved) || !valid(saved.draft)) return view
    const { title } = saved.draft
    const editor: WikiView = { kind: 'wiki', title, edit: true }
    if ((title === undefined && !admin) || viewToHash(view) !== viewToHash(editor)) return view
    editors.set(editor, saved.draft)
    return editor
  } catch {
    return view
  }
}

// The history may still hold the same view after the editor has closed.
export function wikiEdit(view: WikiView): WikiDraft | undefined {
  return editors.get(view)
}
export function forgetWikiEdit(view: WikiView): void {
  editors.delete(view)
}

// If Save reached the server just before the reload, start from the version
// it returned. A page which disappeared may now be private.
export function unsavedEdit(draft: WikiDraft | undefined, page: WikiPage | null | undefined, schema: string | undefined): WikiDraft | undefined {
  if (!draft || (draft.hash && !page)) return
  if (draft.title === undefined) return draft.body === schema ? undefined : draft
  // Wiki.save normalizes line endings and adds a final newline.
  if (page && draft.hash !== page.hash && draft.name === page.title && draft.kind === page.kind &&
      draft.body.replace(/\r\n/g, '\n').trimEnd() === page.body.replace(/^\s*\n/, '').trimEnd()) return
  return draft
}
