// What a file or a link says, as text the wiki's curator can read: PDF (unpdf, no worker),
// Word (mammoth), spreadsheets (exceljs, each sheet a table), CSV, plain text and Markdown;
// a web page through Readability, so only its main content comes along. All in the core,
// nothing leaves the computer except the fetch of the link itself.
import type { Cell, CellValue } from 'exceljs'
import { isUtf8 } from 'node:buffer'
import { extname } from 'node:path'
import { csvSeparator } from '../shared/csv'
import { L, locale } from '../shared/lang'
import { MAX_WIKI_FILE } from '../shared/rpc-shapes'
import { cut } from './clip'
import { safeFetch } from './safe-fetch'
import { isWindowsText, windowsText } from './windows-text'
import { zipFromBuffer } from './zip'

export const MAX_FILE = MAX_WIKI_FILE
export const MAX_TEXT = 400_000 // characters kept from one source
// A public page's HTML takes many times its size to read, and one with words to keep is far smaller.
export const MAX_PAGE = 5 * 1024 * 1024
const TEXT = new Set(['.txt', '.md', '.markdown', '.json', '.log', '.yml', '.yaml'])
export const ACCEPTS = ['.pdf', '.docx', '.xlsx', '.csv', ...TEXT]

const tidy = (s: string): string => s.replace(/\r\n/g, '\n').replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
// What says a text was cut counts too: whoever keeps a file's text takes no more than MAX_TEXT of it.
const clip = (s: string): string => {
  const text = tidy(s)
  const rest = `\n\n${L('core.wikiExtract.restOfTheTextWasCut')}`
  return text.length <= MAX_TEXT ? text : `${cut(text, MAX_TEXT - rest.length).text}${rest}`
}

// A text as it was written: UTF-8, or the letters of Windows, in which Excel saves a CSV.
const plainText = (data: Buffer): string => windowsText(data) ?? new TextDecoder().decode(data)

// A grid as a Markdown table; a long one keeps its first rows.
function table(rows: string[][], max = 400, omitted = 0): string {
  let width = 0
  for (const r of rows) {
    width = Math.max(width, r.length)
  }
  if (!width) return ''
  const cell = (v: string): string => v.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim()
  const pad = (r: string[]): string[] => Array.from({ length: width }, (_, k) => cell(r[k] ?? ''))
  const [head, ...body] = rows
  const lines = [`| ${pad(head!).join(' | ')} |`, `| ${Array(width).fill('---').join(' | ')} |`, ...body.slice(0, max).map((r) => `| ${pad(r).join(' | ')} |`)]
  if (body.length > max || omitted > 0) lines.push(L('core.wikiExtract.bodycountMoreRowsLeftOut', { bodyCount: Math.max(0, body.length - max) + omitted }))
  return lines.join('\n')
}

export function parseCsv(text: string, limit?: { rows: number; omitted: number }): string[][] {
  const rows: string[][] = []
  const sep = csvSeparator(text)
  // Keep counting nonempty rows for the note, without retaining a whole table of tiny cells.
  let keptChars = 0
  const keep = (cells: string[]): void => {
    if (!cells.some((cell) => cell.trim() !== '')) {
      return
    }
    if (limit !== undefined && (rows.length >= limit.rows || keptChars >= MAX_TEXT)) {
      limit.omitted += 1
    } else {
      rows.push(cells)
      if (limit !== undefined) {
        keptChars += cells.reduce((sum, cell) => sum + cell.length, 0)
      }
    }
  }
  let row: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cur += '"'), i++
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === sep) row.push(cur), (cur = '')
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cur)
      keep(row)
      row = []
      cur = ''
    } else cur += ch
    if (limit !== undefined && (cur.length > MAX_TEXT || row.length >= 4096)) {
      throw new Error(L('core.wikiExtract.zipSkipTotal'))
    }
  }
  if (cur !== '' || row.length > 0) {
    row.push(cur)
    keep(row)
  }
  return rows
}

// A .docx or .xlsx is a zip. Before handing one to a parser, its own table of contents says how big it
// gets once opened: a few kilobytes can unpack into gigabytes and take the whole app down with them.
export const MAX_UNZIPPED = 200 * 1024 * 1024
const MAX_ZIP_ENTRIES = 5000
export function checkZip(data: Buffer): void {
  const tooBig = (): Error => new Error(L('core.wikiExtract.thisFileIsTooBigInsideTo'))
  let end = -1
  for (let k = data.length - 22; k >= 0 && k >= data.length - 22 - 65535; k--) if (data.readUInt32LE(k) === 0x06054b50) { end = k; break }
  if (end < 0) return // not a zip we can read the contents of: the parser says what's wrong with it
  const entries = data.readUInt16LE(end + 10)
  let at = data.readUInt32LE(end + 16)
  if (entries === 0xffff || at === 0xffffffff || entries > MAX_ZIP_ENTRIES) throw tooBig()
  let total = 0
  for (let k = 0; k < entries; k++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) return
    const size = data.readUInt32LE(at + 24)
    if (size === 0xffffffff) throw tooBig()
    total += size
    if (total > MAX_UNZIPPED) throw tooBig()
    at += 46 + data.readUInt16LE(at + 28) + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)
  }
}

const DAY_MS = 86_400_000
const two = (n: number): string => String(n).padStart(2, '0')
// A cell's number format for what is above zero, and that without its quoted words and what goes in brackets.
const formatOf = (cell: Cell): string => (cell.numFmt ?? '').split(';')[0] ?? ''
const bare = (format: string): string => format.replaceAll(/"[^"]*"|\[[^\]]*\]|\\./gu, '')

// A sheet writes the same few ways in every cell, and what writes one takes memory V8 doesn't count: made again for each
// cell, those of a long sheet took gigabytes.
const days = new Map<string, Intl.DateTimeFormat>()
function dayText(at: Date): string {
  const place = locale()
  const writer = days.get(place) ?? new Intl.DateTimeFormat(place, { timeZone: 'UTC' })
  days.set(place, writer)
  return writer.format(at)
}
const amounts = new Map<string, Intl.NumberFormat>()
function amountText(n: number, options: Intl.NumberFormatOptions): string {
  const place = locale()
  const way = JSON.stringify([place, options])
  const writer = amounts.get(way) ?? new Intl.NumberFormat(place, options)
  amounts.set(way, writer)
  return writer.format(n)
}

// A day of the sheet has no time zone, and ExcelJS gives it at midnight UTC. A time alone comes as a part of the day
// the sheet counts from, and a sum of hours (a format in [h]) as a day after it.
function whenText(at: Date, format: string, from: number): string {
  if (Number.isNaN(at.getTime())) {
    return ''
  }
  const seconds = Math.round((at.getTime() - from) / 1000)
  const plain = bare(format)
  // One before that first day has no hour to give, and a format with a day or a year is of a date.
  const timeAlone = seconds >= 0 && !/[dy]/iu.test(plain)
  const clock = (hours: number): string => `${two(hours)}:${two(Math.floor(seconds / 60) % 60)}${seconds % 60 ? `:${two(seconds % 60)}` : ''}`
  if (timeAlone && /\[[hms]+\]/iu.test(format)) {
    return clock(Math.floor(seconds / 3600))
  }
  const time = seconds >= 0 && /[hs]/iu.test(plain) ? clock(Math.floor(seconds / 3600) % 24) : ''
  // A sum of hours takes some days at most; a day of today whose format shows only the hour keeps its day here.
  if (time && seconds < (timeAlone ? 366 : 1) * (DAY_MS / 1000)) {
    return time
  }
  const day = dayText(at)
  return time && seconds % (DAY_MS / 1000) ? `${day} ${time}` : day
}

// A number says it is a percentage or money only by its format. What the format would round off stays, up to cents.
function numberText(n: number, format: string): string {
  const plain = bare(format)
  const { after = '' } = /\.(?<after>[0#?]+)/u.exec(plain)?.groups ?? {}
  // A sheet shows 30 at most; what a number takes here is limited too.
  const minimumFractionDigits = Math.min(after.length, 20)
  const digits = { maximumFractionDigits: Math.max(minimumFractionDigits, 2), minimumFractionDigits }
  if (plain.includes('%')) {
    return amountText(n, { ...digits, style: 'percent' })
  }
  // [$R$-416], "R$", R$ or a bare sign; [$-416] is only a language.
  const money = /\[\$(?<tagged>[^\]-]+)[^\]]*\]|"(?<quoted>[^"]*\p{Sc}[^"]*)"|(?<alone>(?:"\p{L}+"|\p{L})*\p{Sc})(?![^[]*\])/u.exec(format)
  const { tagged, quoted, alone } = money?.groups ?? {}
  const sign = (tagged ?? quoted ?? alone?.replaceAll('"', '') ?? '').trim()
  if (!money || !sign) {
    return String(n)
  }
  const amount = amountText(n, digits)
  // Where the number goes, past what only looks like it in quotes or brackets.
  const at = format.replaceAll(/"[^"]*"|\[[^\]]*\]/gu, (words) => ' '.repeat(words.length)).search(/General|[0#?]/u)
  return money.index < at ? `${sign} ${amount}` : `${amount} ${sign}`
}

// A spreadsheet's cell as it reads in the sheet. ExcelJS gives an object for formatted text, a link, an error and a
// formula, one inside the other at times. A formula with nothing kept reads as blank, and noResult counts it.
function cellText(v: CellValue, format: string, from: number): string {
  if (v === null || v === undefined) {
    return ''
  }
  if (v instanceof Date) {
    return whenText(v, format, from)
  }
  if (typeof v === 'number') {
    return numberText(v, format)
  }
  if (typeof v !== 'object') {
    return String(v)
  }
  if ('richText' in v) {
    return v.richText.map((r) => r.text).join('')
  }
  if ('error' in v) {
    return v.error
  }
  return cellText('text' in v ? v.text : v.result, format, from)
}

// A formula whose result isn't in the file: never calculated, or an empty text, which ExcelJS doesn't tell apart. In a
// cell formatted as a date, an error or a text comes as a date that isn't one.
const noResult = (v: CellValue): boolean => v === undefined || (v instanceof Date && Number.isNaN(v.getTime()))

// ExcelJS drops the backslash that makes a letter or a percent sign of a format plain text, and 0.0\% then reads as 0.0%,
// a hundred times more. In quotes it stays, so a book that has one is opened with them.
async function withWordsQuoted(data: Buffer): Promise<Buffer> {
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(data)
  const styles = (await zip.file('xl/styles.xml')?.async('string')) ?? ''
  const quoted = styles.replaceAll(/formatCode="[^"]*"/gu, (code) =>
    // What is in quotes already stays as it is.
    code.replaceAll(/&quot;.*?&quot;|\\(?:&quot;|.)/gu, (part) => (/^\\[%dhmsy]$/iu.test(part) ? `&quot;${part.slice(1)}&quot;` : part))
  )
  return quoted === styles ? data : await zip.file('xl/styles.xml', quoted).generateAsync({ compression: 'DEFLATE', type: 'nodebuffer' })
}

// One page after the other, and none past what is kept: all of them at once, a long PDF took several times the memory.
async function pdfPages(data: Buffer): Promise<string[]> {
  const { getDocumentProxy } = await import('unpdf')
  const pdf = await getDocumentProxy(new Uint8Array(data))
  const pages: string[] = []
  let kept = 0
  for (let n = 1; n <= pdf.numPages && kept <= MAX_TEXT; n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each one leaves the memory before the next
    const page = await pdf.getPage(n)
    // oxlint-disable-next-line no-await-in-loop -- the same
    const { items } = await page.getTextContent()
    const text = items.map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : '')).join('')
    page.cleanup()
    kept += tidy(text).length
    pages.push(`${L('core.wikiExtract.page')} ${n}\n\n${text}`)
  }
  return pages
}

export async function extractFile(name: string, data: Buffer): Promise<string> {
  if (data.length > MAX_FILE) throw new Error(L('core.wikiExtract.fileIsOverMaxfileMb', { maxFile: MAX_FILE / 1024 / 1024 }))
  const ext = extname(name).toLowerCase()
  if (ext === '.pdf') {
    const pages = await pdfPages(data)
    const out = clip(pages.join('\n\n'))
    if (out.replace(/(Página|Page) \d+/g, '').trim().length < 20) throw new Error(L('core.wikiExtract.thisPdfHasNoTextItMustBe'))
    return out
  }
  if (ext === '.docx') {
    checkZip(data)
    const mammoth = await import('mammoth')
    const { value } = await mammoth.extractRawText({ buffer: data })
    return clip(value)
  }
  if (ext === '.xlsx') {
    checkZip(data)
    const { default: ExcelJS } = await import('exceljs')
    const book = new ExcelJS.Workbook()
    await book.xlsx.load((await withWordsQuoted(data)) as unknown as ArrayBuffer)
    const parts: string[] = []
    const from = book.properties.date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
    book.eachSheet((sheet) => {
      const rows: string[][] = []
      let blank = 0
      sheet.eachRow({ includeEmpty: false }, (row) => {
        const cells: string[] = []
        row.eachCell((cell, column) => {
          // What cells were merged into says it once, in the first of them.
          if (cell.isMerged && cell.master !== cell) {
            return
          }
          // A formula's value leaves out a result of 0 or false, and its cell keeps it.
          const isFormula = cell.type === ExcelJS.ValueType.Formula
          const value: CellValue = isFormula ? cell.result : cell.value
          cells[column - 1] = cellText(value, formatOf(cell), from)
          blank += isFormula && noResult(value) ? 1 : 0
        })
        if (cells.length) {
          rows.push(cells)
        }
      })
      // Over the table, so it stays when a long text is cut.
      const note = blank ? `${L('core.wikiExtract.formulasWithoutAResult', { n: blank })}\n\n` : ''
      if (rows.length) parts.push(`## ${sheet.name}\n\n${note}${table(rows)}`)
    })
    return clip(parts.join('\n\n'))
  }
  if (ext === '.csv') return clip(table(parseCsv(plainText(data))))
  if (TEXT.has(ext) || !ext) return clip(plainText(data))
  throw new Error(L('core.wikiExtract.iCantReadExtFilesYetPdfWord', { ext }))
}

// What has no known kind but reads as plain text (code, a config, a log): no NUL byte and valid UTF-8 at the start.
export const looksLikeText = (data: Buffer): boolean => {
  const head = data.subarray(0, 8192)
  return !head.includes(0) && !head.toString('utf8').includes('\uFFFD')
}

// A file attached to a message, as text for the agent. A .zip is opened in memory: first the list of what's in
// it, then the text of each file extractFile reads (or that is plain text). Every cap is checked against the
// zip's own table of contents before an entry is inflated, and a zip inside the zip is only listed, never opened.
// The wiki and Documents don't take a .zip: they call extractFile.
export const MAX_ZIP_READ = 200 // entries read from one .zip
const IMAGES = new Set(['.svg', '.avif', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tif', '.tiff', '.ico'])
const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

const unsafePath = (path: string): boolean =>
  /\p{Cc}/u.test(path) || path.split('/').some((part) => part === '' || part === '..' || /^[A-Za-z]:/u.test(part))

// A name as the agent reads it: one line, in the order it is written, so that it can't pass for a heading or a file
// of the list. The archive is still read by the name it has.
const shownPath = (path: string): string => path.replaceAll(/[\p{Cc}\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/gu, '\uFFFD')

// A CSV or Office XML part can take many times its size in the reader's 192 MiB heap.
// Leave room for the parser and for the rest of the archive if one is too big.
const MAX_STRUCTURED = 12 * 1024 * 1024

// Office parsers inflate ZIPs themselves, without a hard output limit. Give them only a new package
// of checked XML parts. Count those against the same budget before reading even one of them.
async function officeParts(bytes: Buffer, ext: string, budget: { used: number }): Promise<Buffer> {
  const zip = zipFromBuffer(bytes, MAX_ZIP_ENTRIES)
  // Word can name its main document through the package relationships.
  const main = ext === '.docx' ? zip.entries.has('word/document.xml') || zip.entries.has('_rels/.rels') : zip.entries.has('xl/workbook.xml')
  if (!zip.entries.has('[Content_Types].xml') || !main || zip.locked.length > 0) {
    throw new Error(L('core.zip.thatZipFileIsCorruptedOr'))
  }
  const parts = [...zip.entries.values()].filter((part) => /\.(?:xml|rels|vml)$/iu.test(part.name))
  const total = parts.reduce((sum, part) => sum + part.size, 0)
  if (parts.some((part) => part.special === true || part.size > MAX_STRUCTURED || unsafePath(part.name.replaceAll('\\', '/'))) || budget.used + total > MAX_UNZIPPED) {
    throw new Error(L('core.wikiExtract.zipSkipTotal'))
  }
  const { default: JSZip } = await import('jszip')
  budget.used += total
  const checked = new JSZip()
  for (const part of parts) {
    const data = zip.read(part.name, MAX_FILE)
    if (!data) {
      throw new Error(L('core.zip.thatZipFileIsCorruptedOr'))
    }
    checked.file(part.name, data, { createFolders: false })
  }
  return await checked.generateAsync({ compression: 'DEFLATE', type: 'nodebuffer' })
}

async function entryText(path: string, ext: string, bytes: Buffer, budget: { used: number }): Promise<string> {
  if (ext === '.docx' || ext === '.xlsx') {
    return await extractFile(path, await officeParts(bytes, ext, budget))
  }
  if (ext === '.pdf') {
    // Some writers leave whitespace or a preamble before the PDF header. The reader
    // finds the header in the first KiB. Never hand a nested ZIP to a second decoder.
    if (!bytes.subarray(0, 1024).includes('%PDF-') || bytes.subarray(0, 2).toString('latin1') === 'PK') {
      throw new Error(L('core.wikiExtract.zipSkipDocument'))
    }
  } else if (bytes.includes(0) || !(isUtf8(bytes) || ((ACCEPTS.includes(ext) || ext === '.tsv') && isWindowsText(bytes)))) {
    throw new Error(L('core.wikiExtract.zipSkipBinary'))
  }
  if (ext === '.csv') {
    const limit = { rows: 401, omitted: 0 }
    const rows = parseCsv(plainText(bytes), limit)
    return clip(table(rows, limit.rows - 1, limit.omitted))
  }
  return ACCEPTS.includes(ext) ? await extractFile(path, bytes) : plainText(bytes)
}

// The isolated reader gives its parent the directory before starting any parser. If one file
// takes the whole process down the agent can still identify all entries, without guessing.
export async function extractZipAttachment(data: Buffer, listed?: (listing: string) => Promise<void>): Promise<string> {
  if (data.length > MAX_FILE) throw new Error(L('core.wikiExtract.fileIsOverMaxfileMb', { maxFile: MAX_FILE / 1024 / 1024 }))
  const zip = zipFromBuffer(data, MAX_ZIP_ENTRIES)
  const locked = new Set(zip.locked)
  const list: string[] = []
  const parts: string[] = []
  let read = 0
  const budget = { used: 0 }
  let chars = 0
  const entries = [...zip.entries.values(), ...zip.locked].map((e) => ({ e, path: e.name.replaceAll('\\', '/') }))
    .filter(({ path }) => !path.startsWith('__MACOSX/') && !/(?:^|\/)\.DS_Store$/u.test(path))
  if (listed !== undefined && entries.length > 0) {
    const names = entries.map(({ e, path }) => `- ${shownPath(path)} (${size(e.size)})${locked.has(e) ? ` — ${L('core.wikiExtract.zipSkipLocked')}` : ''}`)
    await listed(clip([L('core.wikiExtract.zipListingOnly'), ...names].join('\n')))
  }
  for (const { e, path } of entries) {
    const ext = extname(path).toLowerCase()
    // Why this one isn't read, decided from the table of contents alone; undefined: read it.
    const skip = (): string | undefined => {
      if (unsafePath(path)) return L('core.wikiExtract.zipSkipPath')
      if (e.special === true) {
        return L('core.wikiExtract.zipSkipLink')
      }
      if (locked.has(e)) return L('core.wikiExtract.zipSkipLocked')
      if (/\.zip$/iu.test(path)) return L('core.wikiExtract.zipSkipZip')
      if (/\.(?:exe|com|dll|msi|bin|app|dmg|apk|class|jar|so|bat|cmd)$/iu.test(path)) {
        return L('core.wikiExtract.zipSkipBinary')
      }
      if (IMAGES.has(ext)) return L('core.wikiExtract.zipSkipImage')
      if (e.method !== 0 && e.method !== 8) {
        return L('core.zip.nameUsesACompressionTucano', { name: shownPath(path) })
      }
      if (e.size > MAX_FILE) return L('core.wikiExtract.fileIsOverMaxfileMb', { maxFile: MAX_FILE / 1024 / 1024 })
      if (ext === '.csv' && e.size > MAX_STRUCTURED) {
        return L('core.wikiExtract.zipSkipTotal')
      }
      if (read >= MAX_ZIP_READ) return L('core.wikiExtract.zipSkipCount', { max: MAX_ZIP_READ })
      // One that was cut may have a character less than fits, so as not to end in half of one.
      if (budget.used + e.size > MAX_UNZIPPED || chars >= MAX_TEXT - 1) return L('core.wikiExtract.zipSkipTotal')
      return undefined
    }
    let why = skip()
    if (!why) {
      read++
      budget.used += e.size
      try {
        const bytes = zip.read(e.name, MAX_FILE)!
        const text = await entryText(path, ext, bytes, budget)
        if (text.trim()) {
          parts.push(`## ${shownPath(path)}\n\n${text.trim()}`)
          chars += text.length
        } else why = L('core.wikiExtract.zipSkipEmpty')
      } catch (err) {
        // Parser errors may quote private bytes or library internals. Only name known failures.
        const known = [L('core.wikiExtract.zipSkipBinary'), L('core.wikiExtract.zipSkipTotal'), L('core.wikiExtract.thisPdfHasNoTextItMustBe')]
        const damaged = ['.pdf', '.docx', '.xlsx'].includes(ext) ? L('core.wikiExtract.zipSkipDocument') : L('core.zip.thatZipFileIsCorruptedOr')
        why = err instanceof Error && known.includes(err.message) ? err.message : damaged
      }
    }
    list.push(`- ${shownPath(path)} (${size(e.size)})${why ? ` — ${why}` : ''}`)
  }
  if (!list.length) return L('core.wikiExtract.zipIsEmpty')
  return clip([L('core.wikiExtract.zipFiles', { n: list.length }), list.join('\n'), ...parts].join('\n\n'))
}

export async function extractAttachment(name: string, data: Buffer): Promise<string> {
  if (extname(name).toLowerCase() !== '.zip') return extractFile(name, data)
  return await extractZipAttachment(data)
}

export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>

// Server wiki imports accept public web pages and PDFs. Other downloads can be
// binary even if their URL looks like a page. `turn`: waited for with the page
// downloaded, before it is opened. An answer without one waits for nothing.
export function extractPublicPage(url: string, fetcher: Fetcher = safeFetch({ standardPortsOnly: true }), turn?: () => Promise<void>) {
  return extractLink(url, async (address, init) => {
    const response = await fetcher(address, init)
    const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (type?.startsWith('text/') || type === 'application/xhtml+xml' || type === 'application/pdf') {
      if (response.ok) {
        await turn?.()
      }
      return response
    }
    throw new Error(L('core.postgresWiki.pageUnreadable'))
  }, MAX_PAGE)
}

// A web page's main content, and its title. Fetched through the guard against the inside (see
// safe-fetch) unless the caller passes the plain fetch: the desktop's own person, on their computer.
export async function extractLink(url: string, fetcher: Fetcher = safeFetch(), maxPage = MAX_FILE): Promise<{ title: string; text: string }> {
  if (!/^https?:\/\//i.test(url)) throw new Error(L('core.wikiExtract.linkMustStartWithHttpOrHttps'))
  const res = await fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0 (Tucano wiki)', accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8' }, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(L('core.wikiExtract.pageAnsweredStatus', { status: res.status }))
  const type = res.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_FILE) throw new Error(L('core.wikiExtract.pageIsOver20Mb'))
  const last = new URL(res.url || url).pathname.split('/').pop() || 'arquivo'
  if (type.includes('pdf')) return { title: decodeURIComponent(last), text: await extractFile(`${last}.pdf`, buf) }
  if (!type.includes('html')) return { title: decodeURIComponent(last), text: clip(buf.toString('utf8')) }
  if (buf.length > maxPage) {
    throw new Error(L('core.postgresWiki.pageUnreadable'))
  }
  const { parseHTML } = await import('linkedom')
  const { Readability } = await import('@mozilla/readability')
  const { document } = parseHTML(buf.toString('utf8'))
  const article = new Readability(document as unknown as Document).parse()
  const title = (article?.title || document.querySelector('title')?.textContent || new URL(url).hostname).trim()
  // Paragraph by paragraph, so the curator sees the shape of the text.
  const html = article?.content ?? document.body?.innerHTML ?? ''
  const { document: doc } = parseHTML(`<!doctype html><html><body>${html}</body></html>`)
  const blocks = [...doc.querySelectorAll('h1,h2,h3,h4,p,li,pre,blockquote,td')].map((e) => {
    const t = (e.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (!t) return ''
    if (/^H\d$/.test(e.tagName)) return `${'#'.repeat(Math.min(4, Number(e.tagName[1]) + 1))} ${t}`
    if (e.tagName === 'LI') return `- ${t}`
    return t
  })
  const text = clip(blocks.filter(Boolean).join('\n\n') || (article?.textContent ?? ''))
  if (text.length < 40) throw new Error(L('core.wikiExtract.iFoundNoTextOnThatPageIt'))
  return { title, text }
}
