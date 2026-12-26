// What's new in a version, read from CHANGELOG.md: the Portuguese summary at the top of its
// section and, in English, the first sentence of each of its items, without the links to PRs
// and the thanks (the full notes are a link away).
//
// The summary is a list, a topic per item, written as such:
//   > **Em português:**
//   > - **Threads.** Cada resposta…
//   >
//   > Obrigado à Rayanne!
// What isn't in the list is text before it (`intro`; an older summary is all intro) or after it (`outro`).
//
// An item that a server on PostgreSQL doesn't have, whole, ends with the mark below. GitHub's page doesn't show it, and
// that server leaves the item out.

export interface PtSummary {
  intro?: string
  points: string[]
  outro?: string
}

export interface ReleaseNotes {
  version: string
  date?: string
  pt?: PtSummary
  sections: { kind: string; items: string[] }[] // "Added", "Changed", "Fixed"…
}

const MAX_ITEM = 240

const SQLITE_ONLY = /\s*<!-- sqlite -->/u
const heldHere = (items: string[], postgres: boolean): string[] => (postgres ? items.filter((item) => !SQLITE_ONLY.test(item)) : items).map((item) => item.replace(SQLITE_ONLY, ''))

// The lines of the "> **Em português:**" quote, without the "> ".
export function parsePt(lines: string[], postgres = false): PtSummary | undefined {
  const points: string[] = []
  const before: string[] = []
  const after: string[] = []
  let inTopic = false // inside a topic: an indented line goes on with it, a blank line ends the list
  for (const raw of lines) {
    const line = raw.replace(/^\*\*Em português:\*\*\s*/, '').trim()
    if (/^[-*] /.test(line)) (points.push(line.slice(2).trim()), (inTopic = true))
    else if (!line) inTopic = false
    else if (inTopic && /^\s/.test(raw)) points[points.length - 1] += ` ${line}`
    else (points.length ? after : before).push(line)
  }
  const text = (ls: string[]): string | undefined => {
    const t = ls.join(' ').trim()
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : undefined
  }
  const [intro, outro] = [text(before), text(after)]
  if (!intro && !outro && points.length === 0) return undefined
  const here = heldHere(points, postgres)
  // Without any of its topics, what is said before and after them says nothing.
  if (points.length > 0 && here.length === 0) {
    return { points: [] }
  }
  return { ...(intro ? { intro } : {}), points: here, ...(outro ? { outro } : {}) }
}

// A version as the apps are numbered: x.y.z, with or without a pre-release suffix.
export const isVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= 50 && /^\d{1,5}(?:\.\d{1,5}){2}(?:-[\w.-]+)?$/u.test(v)

// 1 when a is newer than b, -1 when older, 0 the same. Plain x.y.z: a pre-release suffix is ignored.
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): number[] => v.replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1
  return 0
}

// Whether this app's version should be quietly recorded as seen: only when it is newer than the
// one on record. seenVersion is shared by every app of a workspace, so an older one (another
// computer not updated yet, a browser on an older server build) writing its own version back
// would make the newer one write its version again, and the two would trade it forever.
export function shouldMarkSeen(version: string | undefined, seen: string | undefined): boolean {
  if (!version) return false
  return !seen || compareVersions(version, seen) > 0
}

// "**Threads.** Every answer … ([#101](…)). Thanks [@x](…)!" → "**Threads.** Every answer …"
export function shortItem(item: string): string {
  const clean = item
    .replace(/\s*\((\[#\d+\]\([^)]*\)(,\s*)?)+\)/g, '') // ([#101](…), [#99](…))
    .replace(/\s*Thanks? [^.!]*\[@[^\]]+\]\([^)]*\)[^.!]*[.!]/g, '') // Thanks [@rayanneblima](…)!
    .trim()
  const lead = /^\*\*[^*]+\*\*/.exec(clean)?.[0] ?? ''
  const rest = clean.slice(lead.length)
  const end = /[.!?](?=\s|$)/.exec(rest)
  let text = lead + (end ? rest.slice(0, end.index + 1) : rest)
  if (text.length > MAX_ITEM) text = `${text.slice(0, text.lastIndexOf(' ', MAX_ITEM))}…`
  return text.trim()
}

export function parseChangelog(changelog: string, postgres = false): ReleaseNotes[] {
  const out: ReleaseNotes[] = []
  for (const chunk of changelog.split(/^## \[/m).slice(1)) {
    const [head = '', ...lines] = chunk.split('\n')
    const m = /^(\d+\.\d+\.\d+[^\]]*)\](?:\s*-\s*(\S+))?/.exec(head)
    if (!m) continue // [Unreleased]
    const notes: ReleaseNotes = { version: m[1]!, ...(m[2] ? { date: m[2] } : {}), sections: [] }
    const quote: string[] = []
    for (const line of lines) {
      if (/^\[[^\]]+\]: /.test(line)) break // the links at the end of the file
      if (line.startsWith('>')) quote.push(line.replace(/^>\s?/, ''))
      else if (line.startsWith('### ')) notes.sections.push({ kind: line.slice(4).trim(), items: [] })
      else if (line.startsWith('- ') && notes.sections.length) notes.sections.at(-1)!.items.push(...heldHere([line.slice(2)], postgres).map(shortItem))
    }
    const pt = parsePt(quote, postgres)
    if (pt) notes.pt = pt
    out.push(notes)
  }
  return out
}

// The first version whose items say what a server on PostgreSQL doesn't have. The ones before it were never news there.
const FIRST_ON_POSTGRES = '0.9.0'

// Whether a version has something to read, in Portuguese or not.
const says = ({ pt: summary, sections }: ReleaseNotes, pt: boolean): boolean => (pt && summary ? summary.points.length > 0 || summary.intro !== undefined : sections.some((s) => s.items.length > 0))

// The versions after `seen` up to the one running (`current`), newest first: three at most.
// Without `seen`, only the one running. On PostgreSQL, only those with something that is there.
export function newsSince(changelog: string, current: string, seen?: string, { postgres = false, pt = false } = {}): ReleaseNotes[] {
  return parseChangelog(changelog, postgres)
    .filter((r) => compareVersions(r.version, current) <= 0 && (seen ? compareVersions(r.version, seen) > 0 : compareVersions(r.version, current) === 0))
    .filter((r) => !postgres || (compareVersions(r.version, FIRST_ON_POSTGRES) >= 0 && says(r, pt)))
    .slice(0, 3)
}

// Whether the page of a version is out. The file says it, with the link of that version's heading in a line of its own,
// at the end: `[0.9.0]: <page>`. GitHub isn't asked.
export const hasPage = (changelog: string, version: string, page: string): boolean => changelog.split(/\r?\n/u).includes(`[${version}]: ${page}`)

// The text with the name people here know the product by. What is written that way stays: code, addresses, files.
export const calledBy = (name: string, text: string): string => text.replaceAll(/`[^`]*`|(?<![\w./-])Tucano(?![\w-]|[./]\w)/gu, (found) => (found === 'Tucano' ? name : found))

// A page of the what's-new window: a few topics of one version, so a big release reads in steps
// instead of a wall to scroll. In Portuguese, the summary's topics (the text before them on the
// version's first page, after them on its last); otherwise each section's items, by section.
export interface NewsPage {
  release: ReleaseNotes
  intro?: string
  outro?: string
  groups: { kind?: string; items: string[] }[]
}

export const NEWS_PER_PAGE = 4

export function newsPages(news: ReleaseNotes[], pt: boolean, per = NEWS_PER_PAGE): NewsPage[] {
  const pages: NewsPage[] = []
  for (const r of news) {
    const summary = pt ? r.pt : undefined
    const items: { kind?: string; md: string }[] = summary ? summary.points.map((md) => ({ md })) : r.sections.flatMap((s) => s.items.map((md) => ({ kind: s.kind, md })))
    const count = Math.max(1, Math.ceil(items.length / per))
    for (let i = 0; i < count; i++) {
      const groups: NewsPage['groups'] = []
      for (const item of items.slice(i * per, (i + 1) * per)) {
        const last = groups.at(-1)
        if (last && last.kind === item.kind) last.items.push(item.md)
        else groups.push({ ...(item.kind ? { kind: item.kind } : {}), items: [item.md] })
      }
      pages.push({ release: r, groups, ...(summary?.intro && i === 0 ? { intro: summary.intro } : {}), ...(summary?.outro && i === count - 1 ? { outro: summary.outro } : {}) })
    }
  }
  return pages
}
