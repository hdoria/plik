// A newer desktop app: a note at the foot of the sidebar once it's downloaded or couldn't go in, the state in
// Settings, and what's new once it's running. The main process looks and downloads (src/main/updates.ts).
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import { L, lang, locale } from '../../../shared/lang'
import { displayNameProblem, PRODUCT } from '../../../shared/product'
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

const RELEASES = 'https://github.com/hdoria/popos/releases'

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

const notes = (version?: string): string => (version ? `${RELEASES}/tag/v${version}` : RELEASES)

// Whether PopOS's releases page is this app's: a version's page there, notes included, has PopOS to download. Only the app
// can say, since the names this page was built with are the server's. A browser says nothing, and neither does an app from
// before this: that one is PopOS, because a company's own app (docs/desktop-client.md) had not come out in any version yet.
const onReleases = (u: UpdateState | null): boolean => u?.onReleases !== false

// What to call the app: the name that it says it goes by, since PRODUCT here is the server's. It comes from outside this
// page, so it is checked like the other names people read. An app that doesn't say, or says what isn't a name, is called
// what it was before.
export const appName = (u: UpdateState): string =>
  u.appName !== undefined && displayNameProblem(u.appName, 'appName', 40) === undefined ? u.appName : PRODUCT.displayName

// A newer version that the app couldn't put in. Without one it only failed to look, and there is none to get.
const notPutIn = (u: UpdateState): boolean => u.status === 'error' && u.errorKind === 'other' && u.next !== undefined

// What to link to there: the version to get by hand, and the notes of the one that is ready or running.
export const links = (u: UpdateState): { download: string | undefined; notes: string | undefined } => ({
  download: onReleases(u) && notPutIn(u) ? `${RELEASES}/latest` : undefined,
  notes: onReleases(u) ? notes(u.status === 'ready' ? u.next : u.version) : undefined
})

// The page there with the full notes of a version, the server's, once the history has it.
const fullNotes = (u: UpdateState | null, history: string | undefined, version: string): string | undefined => {
  const page = notes(version)
  return onReleases(u) && history !== undefined && hasPage(history, version, page) ? page : undefined
}

// How many agents are in the middle of a reply: restarting now would cut them off.
export const useWorking = (): number => useStore((s) => workingAgents(s).size)

export const workingNote = (n: number): string => (n === 1 ? L('ui.update.n1AgentWorkingRestartOnce') : L('ui.update.nAgentsWorkingRestartOnce', { n }))

export function status(u: UpdateState): string {
  switch (u.status) {
    case 'off':
      return L('ui.update.updatesWorkInTheInstalled')
    case 'checking':
      return L('ui.update.checkingForUpdates')
    case 'downloading':
      return L('ui.update.downloadingTucanoNextPercent', { app: appName(u), next: u.next, percent: u.percent ?? 0 })
    case 'ready':
      return L('ui.update.tucanoNextIsReadyRestart', { app: appName(u), next: u.next })
    case 'error':
      if (notPutIn(u)) {
        return onReleases(u) ? L('ui.update.couldntUpdateOnItsOwnDownload') : L('ui.update.couldntUpdateOnItsOwnAsk')
      }
      return u.errorKind === 'offline' ? L('ui.update.noInternetConnectionTucano', { app: appName(u) }) : L('ui.update.couldntCheckForUpdatesTry')
    default:
      return u.checkedAt
        ? L('ui.update.itsTheLatestVersionChecked', { ago: ago(u.checkedAt) })
        : L('ui.update.tucanoLooksForNewVersions', { app: appName(u) })
  }
}

// Under the version that is ready: who a restart would cut off, or what it brings.
function ReadyMore({ u, working }: { u: UpdateState; working: number }): ReactNode {
  const { notes: changes } = links(u)
  if (working > 0) {
    return <span className="muted small">{workingNote(working)}</span>
  }
  return changes === undefined ? null : (
    <a href={changes} target="_blank" rel="noreferrer">
      {L('ui.update.changed')}
    </a>
  )
}

// What the page says by itself, on any screen: a version is ready, or is there and didn't go in. While the app looks,
// downloads or has nothing new, it says nothing. The app looks again every few hours, so there is nothing here to press for
// that, nor to close: the note goes when the state changes. Its words are read aloud as they come in, so their place is on
// the page from the start, empty, and what changes beside them stays out of it.
export function UpdateNote(): ReactNode {
  const u = useUpdate()
  const working = useWorking()
  const ready = u?.status === 'ready'
  const failed = u !== null && notPutIn(u)
  const download = u === null ? undefined : links(u).download
  return (
    <div className={ready || failed ? `update-note ${failed ? 'update-note--failed' : ''}` : 'sr-only'}>
      <div className="update-note__text">
        <span role="status">
          {ready && <strong>{L('ui.update.tucanoNextIsReady', { app: appName(u), next: u.next })}</strong>}
          {failed && (
            <>
              <strong>
                {appName(u)} {u.next}
              </strong>{' '}
              {status(u)}
            </>
          )}
        </span>
        {ready && <ReadyMore u={u} working={working} />}
      </div>
      {ready && (
        <button className={`btn btn--sm ${working > 0 ? '' : 'btn--primary'}`} onClick={() => window.tucano.installUpdate()}>
          {working > 0 ? L('ui.update.restartAnyway') : L('ui.update.restart')}
        </button>
      )}
      {download !== undefined && (
        <a className="btn btn--sm btn--primary" href={download} target="_blank" rel="noreferrer">
          {L('ui.update.downloadFromReleases')}
        </a>
      )}
    </div>
  )
}

export function UpdateSettings(): ReactNode {
  const u = useUpdate()
  const working = useWorking()
  if (!u) return null
  const busy = u.status === 'checking' || u.status === 'downloading'
  const { download, notes: changes } = links(u)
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
        {download !== undefined && (
          <a className="btn btn--sm btn--primary" href={download} target="_blank" rel="noreferrer">
            {L('ui.update.downloadFromReleases')}
          </a>
        )}
        {changes !== undefined && (
          <a className="link" href={changes} target="_blank" rel="noreferrer">
            {L('ui.update.releaseNotes')}
          </a>
        )}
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
// of each item otherwise). The full notes are on GitHub, once the version has its page there. A company's own
// app has no link to them.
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
  const full = fullNotes(useUpdate(), found, version)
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
        {full !== undefined && (
          <a className="link" href={full} target="_blank" rel="noreferrer">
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
