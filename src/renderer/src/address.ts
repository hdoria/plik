// The screen in the page's address, for Tucano in a browser: a phone that puts the tab
// away reloads it when it comes back, and the page opens where it was, not on the first
// channel. "#/c/<id>", "#/agent/<id>", "#/wiki/page/<title>", "#/settings"… The desktop app
// has no address bar and keeps its screen in memory, so it doesn't use this.
import type { Notice } from './reading-places'
import { isSearchAddress, searchFromHash, searchToHash } from './search-address'
import type { View } from './store'

type Simple = Extract<View['kind'], 'board' | 'approvals' | 'usage' | 'connectors' | 'memory' | 'routines' | 'skills' | 'report' | 'settings' | 'missions' | 'new-agent' | 'home' | 'pedidos' | 'feito' | 'arquivos' | 'conversas' | 'time' | 'pessoas' | 'apps' | 'people'>
const SIMPLE: readonly Simple[] = ['board', 'approvals', 'usage', 'connectors', 'memory', 'routines', 'skills', 'report', 'settings', 'missions', 'new-agent', 'home', 'pedidos', 'feito', 'arquivos', 'conversas', 'time', 'pessoas', 'apps', 'people']
const WIKI_TABS = ['pages', 'pending', 'sources', 'review'] as const

const part = (s: string): string => encodeURIComponent(s)

// The address of a screen, or undefined for one that can't come back from a reload (the
// builder with the Tuca: its conversation lives only in this page).
export function viewToHash(view: View): string | undefined {
  switch (view.kind) {
    case 'conversation':
      return `#/c/${part(view.id)}`
    case 'app':
      return `#/app/${part(view.id)}`
    case 'board': {
      return view.team === undefined ? '#/board' : `#/board/team/${part(view.team)}`
    }
    case 'agent':
      return `#/agent/${part(view.id)}${view.study ? '/study' : ''}`
    case 'wiki':
      if (view.source) return `#/wiki/source/${part(view.source)}`
      if (view.title) return `#/wiki/page/${part(view.title)}`
      if (view.change !== undefined) {
        return `#/wiki/change/${part(view.change)}`
      }
      if (view.tab) return `#/wiki/tab/${view.tab}`
      return '#/wiki'
    case 'documents':
      if (view.folder && view.doc) return `#/documents/${part(view.folder)}/${part(view.doc)}`
      return view.folder ? `#/documents/${part(view.folder)}` : '#/documents'
    case 'store':
      return view.item ? `#/store/item/${part(view.item)}` : view.tab === 'teams' ? '#/store/teams' : view.tab === 'mine' ? '#/store/mine' : '#/store'
    case 'search': {
      return searchToHash(view)
    }
    case 'tuca':
    case 'decide':
    case 'espera':
    case 'pergunta':
      return undefined
    default:
      return `#/${view.kind}`
  }
}

// The thread an address opens beside its conversation, "#/c/<id>/t/<thread>": a notice's (push-worker.ts). The page
// writes only the conversation back, so a reload doesn't open it again.
const THREAD = /^#\/c\/[^/]+\/t\/(?<thread>[^/]+)$/u
export function hashToThread(hash: string): string | undefined {
  try {
    const { thread } = THREAD.exec(hash)?.groups ?? {}
    return thread === undefined ? undefined : decodeURIComponent(thread)
  } catch {
    return undefined
  }
}

// The screen an address names, or undefined (nothing, or a hash that isn't one of these,
// like a #wiki/… link in a message).
export function hashToView(hash: string): View | undefined {
  if (!hash.startsWith('#/')) return undefined
  if (isSearchAddress(hash)) {
    return searchFromHash(hash)
  }
  let parts: string[]
  try {
    parts = hash.slice(2).split('/').map(decodeURIComponent)
  } catch {
    return undefined
  }
  const [kind, a, ...rest] = parts
  const tail = [a, ...rest].filter((p) => p !== undefined).join('/')
  if (kind === 'c' && a) return { kind: 'conversation', id: a }
  if (kind === 'app' && a) return { kind: 'app', id: a }
  // "#/board/team/<id>/card/<card>" opens the board on that card, as the apps ask. The page writes only the board back,
  // so a reload doesn't open again a card that was closed.
  const [team, at, card] = rest
  if (kind === 'board' && a === 'team' && team !== undefined && team !== '') {
    return { kind: 'board', team, ...(at === 'card' && card !== undefined && card !== '' ? { card } : {}) }
  }
  if (kind === 'agent' && a) return rest[0] === 'study' ? { kind: 'agent', id: a, study: true } : { kind: 'agent', id: a }
  if (kind === 'wiki') {
    if (!a) return { kind: 'wiki' }
    const value = rest.join('/')
    if (a === 'source' && value) return { kind: 'wiki', source: value }
    if (a === 'page' && value) return { kind: 'wiki', title: value }
    if (a === 'change' && value) {
      return { kind: 'wiki', tab: 'pending', change: value }
    }
    if (a === 'tab' && (WIKI_TABS as readonly string[]).includes(value)) return { kind: 'wiki', tab: value as (typeof WIKI_TABS)[number] }
    return { kind: 'wiki' }
  }
  if (kind === 'documents') {
    if (!a) return { kind: 'documents' }
    return rest[0] ? { kind: 'documents', folder: a, doc: rest[0] } : { kind: 'documents', folder: a }
  }
  if (kind === 'store') {
    if (a === 'item' && rest[0]) return { kind: 'store', item: rest[0] }
    return a === 'teams' ? { kind: 'store', tab: 'teams' } : a === 'mine' ? { kind: 'store', tab: 'mine' } : { kind: 'store' }
  }
  if ((SIMPLE as readonly string[]).includes(kind ?? '') && !tail) return { kind: kind as Simple }
  return undefined
}

// What a notice's address is about, "#/c/<id>/latest" or a thread's: it opens on what came there, and not where the
// person had stopped reading, as the address the page writes does (reading-places.ts).
const LATEST = /^#\/c\/[^/]+\/latest$/u
export function hashToNotice(hash: string): Notice | undefined {
  const threadId = hashToThread(hash)
  const view = threadId !== undefined || LATEST.test(hash) ? hashToView(hash) : undefined
  return view?.kind === 'conversation' ? { conversationId: view.id, threadId } : undefined
}
