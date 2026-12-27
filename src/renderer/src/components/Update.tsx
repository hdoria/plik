// A newer desktop app: a note at the foot of the sidebar once it's downloaded, the state in
// Settings, and what's new once it's running. The main process looks and downloads (src/main/updates.ts).
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import { L, lang, locale } from '../../../shared/lang'
import { PRODUCT } from '../../../shared/product'
import { calledBy, hasPage, newsPages, newsSince, shouldMarkSeen, type NewsPage } from '../../../shared/release-notes'
import type { UpdateState } from '../../../shared/types'
import { brand, productName } from '../brand'
import { readChangelog } from '../changelog'
import { onPostgres, serves } from '../served'
import { setMySeenVersion, updateSettings, useStore, workingAgents } from '../store'
import { useReadAgain } from '../use-read-again'
import { useTurn } from '../use-turn'
import { LoadFailed } from './agent-answer'
import { useLooksDue } from './Looks'
import { Modal } from './Modal'
import { ago, Icon } from './ui'

export const RELEASES = 'https://github.com/hdoria/popos/releases'

let current: UpdateState | null = null
const listeners = new Set<() => void>()
let watching = false

function watch(): void {
  if (watching || typeof window === 'undefined' || !window.tucano?.updateState) return
  watching = true
  const set = (s: UpdateState): void => {
    current = s
    listeners.forEach((l) => l())
  }
  void window.tucano.updateState().then(set)
  window.tucano.onUpdate(set)
}

export function useUpdate(): UpdateState | null {
  watch()
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current,
    () => current
  )
}

export const notes = (version?: string): string => (version ? `${RELEASES}/tag/v${version}` : RELEASES)

// How many agents are in the middle of a reply: restarting now would cut them off.
export const useWorking = (): number => useStore((s) => workingAgents(s).size)

export const workingNote = (n: number): string => (n === 1 ? L('ui.update.n1AgentWorkingRestartOnce') : L('ui.update.nAgentsWorkingRestartOnce', { n }))

export function UpdateNote(): ReactNode {
  const u = useUpdate()
  const working = useWorking()
  if (u?.status !== 'ready') return null
  return (
    <div className="update-note">
      <div className="update-note__text">
        <strong>{L('ui.update.tucanoNextIsReady', { app: PRODUCT.displayName, next: u.next })}</strong>
        {working > 0 ? (
          <span className="muted small">{workingNote(working)}</span>
        ) : (
          <a href={notes(u.next)} target="_blank" rel="noreferrer">
            {L('ui.update.changed')}
          </a>
        )}
      </div>
      <button className={`btn btn--sm ${working > 0 ? '' : 'btn--primary'}`} onClick={() => window.tucano.installUpdate()}>
        {working > 0 ? L('ui.update.restartAnyway') : L('ui.update.restart')}
      </button>
    </div>
  )
}

export function status(u: UpdateState): string {
  switch (u.status) {
    case 'off':
      return L('ui.update.updatesWorkInTheInstalled')
    case 'checking':
      return L('ui.update.checkingForUpdates')
    case 'downloading':
      return L('ui.update.downloadingTucanoNextPercent', { app: PRODUCT.displayName, next: u.next, percent: u.percent ?? 0 })
    case 'ready':
      return L('ui.update.tucanoNextIsReadyRestart', { app: PRODUCT.displayName, next: u.next })
    case 'error':
      return u.errorKind === 'other'
        ? L('ui.update.couldntUpdateOnItsOwnDownload')
        : u.errorKind === 'offline'
          ? L('ui.update.noInternetConnectionTucano', { app: PRODUCT.displayName })
          : L('ui.update.couldntCheckForUpdatesTry')
    default:
      return u.checkedAt
        ? L('ui.update.itsTheLatestVersionChecked', { ago: ago(u.checkedAt) })
        : L('ui.update.tucanoLooksForNewVersions', { app: PRODUCT.displayName })
  }
}

export function UpdateSettings(): ReactNode {
  const u = useUpdate()
  const working = useWorking()
  if (!u) return null
  const busy = u.status === 'checking' || u.status === 'downloading'
  return (
    <div className="field">
      <span className="hint">
        {L('ui.update.youreOnVersionVersion', { version: u.version })}
        {status(u)}
        {u.status === 'ready' && working > 0 && ` ${workingNote(working)}`}
      </span>
      <div className="row">
        {u.status === 'ready' ? (
          <button className={`btn btn--sm ${working > 0 ? '' : 'btn--primary'}`} onClick={() => window.tucano.installUpdate()}>
            {working > 0 ? L('ui.update.restartAnyway') : L('ui.update.restartAndUpdate')}
          </button>
        ) : (
          <button className="btn btn--sm" disabled={u.status === 'off' || busy} onClick={() => window.tucano.checkUpdates()}>
            {L('ui.update.checkForUpdates')}
          </button>
        )}
        {u.status === 'error' && u.errorKind === 'other' && (
          <a className="btn btn--sm btn--primary" href={`${RELEASES}/latest`} target="_blank" rel="noreferrer">
            {L('ui.update.downloadFromReleases')}
          </a>
        )}
        <a className="link" href={notes(u.status === 'ready' ? u.next : u.version)} target="_blank" rel="noreferrer">
          {L('ui.update.releaseNotes')}
        </a>
      </div>
    </div>
  )
}

const KINDS = (): Record<string, string> => ({ Added: L('ui.update.new'), Changed: L('ui.update.changed'), Fixed: L('ui.update.fixed'), Removed: L('ui.update.removed'), Security: L('ui.update.security') })

const day = (date?: string): string => (date ? new Date(`${date}T12:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) : '')

// The history was written as Tucano's: a server's people know the product by its name there.
const inline = (md: string): ReactNode => (
  <Markdown allowedElements={['strong', 'em', 'code', 'p']} unwrapDisallowed>
    {onPostgres() || brand().custom ? calledBy(productName(), md) : md}
  </Markdown>
)

// One page of the news: a few topics of one version (its summary in Portuguese, the first sentence
// of each item otherwise). The full notes are on GitHub, once the version has its page there.
function NewsPageView({ p, titled }: { p: NewsPage; titled: boolean }): ReactNode {
  return (
    <section className="whats-new__release">
      {titled && (
        <h3>
          {p.release.version} <span className="muted">· {day(p.release.date)}</span>
        </h3>
      )}
      {p.intro && <p>{inline(p.intro)}</p>}
      {p.groups.map((g, i) => (
        <div key={i}>
          {g.kind && <h4>{KINDS()[g.kind] ?? g.kind}</h4>}
          <ul>
            {g.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </ul>
        </div>
      ))}
      {p.outro && <p className="muted whats-new__thanks">{inline(p.outro)}</p>}
    </section>
  )
}

const markSeen = (version: string): void => {
  if (onPostgres()) {
    setMySeenVersion(version)
  } else {
    updateSettings({ seenVersion: version })
  }
}

// The history is asked for as this opens (changelog.ts). Closed before it comes, it's still news the next time.
// On PostgreSQL a version may have nothing that is there, so it only opens once the history says that it has, and
// waits for its turn again: something else may have begun meanwhile. Lost, it's news the next time too.
function News({ version, seen, onClose }: { version: string; seen: string | undefined; onClose: () => void }): ReactNode {
  const postgres = onPostgres()
  const pt = lang() === 'pt'
  const { found, retry, said, times } = useReadAgain(readChangelog, version)
  const news = useMemo(() => (found === undefined ? undefined : newsSince(found, version, seen, { postgres, pt })), [found, version, seen, postgres, pt])
  const pages = useMemo(() => newsPages(news ?? [], pt), [news, pt])
  const turn = useTurn(postgres && pages.length > 0, 0)
  const open = turn || !postgres
  const [page, setPage] = useState(0)
  // A newer version with nothing to show here: seen, quietly.
  const nothing = news?.length === 0
  useEffect(() => {
    if (nothing) {
      markSeen(version)
    }
  }, [nothing, version])
  // ← and → turn the pages (before the page's own keys: the routines' calendar turns weeks with them).
  useEffect(() => {
    if (!open || pages.length < 2) return
    const keys = (e: KeyboardEvent): void => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.stopImmediatePropagation()
      e.preventDefault()
      setPage((n) => Math.min(pages.length - 1, Math.max(0, n + (e.key === 'ArrowRight' ? 1 : -1))))
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [open, pages.length])
  if (nothing || !open) return null
  const close = (): void => {
    onClose()
    if (news) {
      markSeen(version)
    }
  }
  const at = Math.min(page, pages.length - 1)
  const shown = pages[at]
  const last = at === pages.length - 1
  const title = L('ui.update.whatsNewInTucanoVersion', { app: productName(), version })
  const waits = !shown && !said
  return (
    <Modal usage="news" title={title} onClose={close} className="whats-new">
      <div className={`whats-new__body ${waits || pages.length > 1 ? 'whats-new__body--paged' : ''}`}>
        <LoadFailed lost={said ? times : 0} name={title} retry={retry} />
        {waits && <p className="muted small" role="status">{L('ui.account.loading')}</p>}
        {shown && <NewsPageView p={shown} titled={(news?.length ?? 0) > 1} />}
      </div>
      <footer className="modal__foot">
        {found !== undefined && hasPage(found, version, notes(version)) && (
          <a className="link" href={notes(version)} target="_blank" rel="noreferrer">
            {L('ui.update.seeTheFullNotes')}
          </a>
        )}
        <span className="grow" />
        {pages.length > 1 && (
          <div className="whats-new__pager">
            <button className="icon-btn icon-btn--sm whats-new__back" disabled={at === 0} title={L('ui.update.previous')} aria-label={L('ui.update.previous')} onClick={() => setPage(at - 1)}>
              <Icon name="chevron" size={14} />
            </button>
            <span className="small muted" aria-live="polite">{L('ui.update.atOfPagescount', { at: at + 1, pagesCount: pages.length })}</span>
            <button className="icon-btn icon-btn--sm" disabled={last} title={L('ui.update.next')} aria-label={L('ui.update.next')} onClick={() => setPage(at + 1)}>
              <Icon name="chevron" size={14} />
            </button>
          </div>
        )}
        {shown && (
          <button className="btn btn--primary btn--sm" autoFocus onClick={last ? close : () => setPage(at + 1)}>
            {last ? L('ui.update.gotIt') : L('ui.update.next')}
          </button>
        )}
      </footer>
    </Modal>
  )
}

// After an update, once: what came in since the version I last saw (a new install saw its own).
// Never for an older one: another app of the workspace on a newer version would write its own back,
// and the two would trade it forever.
export function WhatsNew(): ReactNode {
  const looks = useLooksDue() && serves('updateSettings') // the looks are shown first, where there are any, and then what else came
  const app = useUpdate()?.version
  const version = window.tucano?.serverVersion ?? app
  const seen = useStore((s) => s.settings.seenVersion)
  const [closed, setClosed] = useState(false)
  const due = !!version && !closed && !looks && shouldMarkSeen(version, seen)
  return useTurn(due) && version !== undefined ? <News version={version} seen={seen} onClose={() => { setClosed(true) }} /> : null
}
