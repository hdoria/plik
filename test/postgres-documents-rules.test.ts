// The rules of Documentos on PostgreSQL with no database (src/core/postgres/documents-rules.ts) and the /doc route that
// serves a person's files (src/server/postgres-documents.ts), against a store that is a fake: names that stay names,
// kinds that agree with the bytes, the text kept of a web page, searches taken literally, and a download only for the
// file's own name and version, never as a page. Every file and name is made up.
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { bodyOf, cleanFileName, cleanName, decodeUpload, DOC_LIMITS, fileKind, htmlText, searchWords, servedDoc, summaryOf, uniqueName } from '../src/core/postgres/documents-rules'
import type { DocFile } from '../src/core/postgres/documents'
import { Refusal } from '../src/core/postgres/refusal'
import { extractFile, MAX_TEXT } from '../src/core/wiki-extract'
import { DOCUMENT_METHODS, isDocumentPath, serveDocument, serveDocuments } from '../src/server/postgres-documents'
import type { PostgresMethod } from '../src/server/postgres-chat'
import type { DocKind } from '../src/shared/docs'
import { L, setLang } from '../src/shared/lang'
import type { Method } from '../src/shared/rpc'
import { windowsFile } from './helpers/windows-file'
import { wordFile } from './helpers/word-file'

setLang('en')
// What a cut text ends with.
const REST = `\n\n${L('core.wikiExtract.restOfTheTextWasCut')}`
const plain = async (kind: DocKind, name: string, text: string) => await bodyOf(kind, name, Buffer.from(text), async () => await Promise.resolve(''))
const word = async (text: string) => await bodyOf('docx', 'f.docx', await wordFile([text]), extractFile)
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const refusal = (f: () => unknown): string => {
  try {
    f()
  } catch (e) {
    return e instanceof Refusal ? e.message : `not a refusal: ${(e as Error).message}`
  }
  return 'ok'
}

describe('names', () => {
  it('keeps a name a name: no path, no control characters, no leading dot, at most 120 characters', () => {
    expect(cleanName('  ../Notas:2026\u0007\n ')).toBe('-Notas-2026-')
    expect(cleanName('...')).toBe('')
    expect(cleanFileName('../../etc/passwd')).toBe('-..-etc-passwd')
    expect(cleanFileName('.env')).toBe('env')
    expect(cleanFileName('Relatório "final" <v2>.PDF')).toBe('Relatório -final- -v2-.PDF')
    expect(cleanFileName('a\u2028b\tc.txt')).toBe('a b c.txt')
    const long = cleanFileName(`${'x'.repeat(300)}.markdown`)
    expect([...long].length).toBeLessThanOrEqual(DOC_LIMITS.name)
    expect(long.endsWith('.markdown')).toBe(true)
    expect(cleanFileName('Cafe\u0301.txt')).toBe('Café.txt')
  })

  it('finds the next free name, never longer than a name may be', async () => {
    const taken = new Set(['nota.txt', 'nota (2).txt'])
    expect(await uniqueName('nota.txt', async (n) => taken.has(n))).toBe('nota (3).txt')
    const long = `${'y'.repeat(116)}.txt`
    expect([...(await uniqueName(long, async (n) => n === long))].length).toBeLessThanOrEqual(DOC_LIMITS.name)
    await expect(uniqueName('x.txt', async () => true, 3)).rejects.toBeInstanceOf(Refusal)
  })
})

describe('what a file is', () => {
  it('takes the kind its name says only when its bytes agree', () => {
    expect(fileKind('foto.PNG', PNG)).toEqual({ kind: 'image', mime: 'image/png' })
    expect(fileKind('doc.pdf', Buffer.from('%PDF-1.7 ...'))).toEqual({ kind: 'pdf', mime: 'application/pdf' })
    expect(fileKind('planilha.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 1]))).toMatchObject({ kind: 'xlsx' })
    expect(fileKind('nota.md', Buffer.from('# Olá'))).toEqual({ kind: 'markdown', mime: 'text/plain; charset=utf-8' })
    const wrong = "That kind of file doesn't fit in Documents. Use a PDF, Word, spreadsheet, text, web page or picture."
    expect(refusal(() => fileKind('foto.png', Buffer.from('<svg onload=alert(1)>')))).toBe(wrong)
    expect(refusal(() => fileKind('doc.pdf', PNG))).toBe(wrong)
    for (const ext of ['xlsx', 'docx']) {
      for (const n of [1, 2, 3]) expect(refusal(() => fileKind(`short.${ext}`, Buffer.alloc(n)))).toBe(wrong)
    }
    expect(refusal(() => fileKind('a.docx', Buffer.from('not a zip')))).toBe(wrong)
    expect(refusal(() => fileKind('a.txt', Buffer.from([0x61, 0, 0x62])))).toBe(wrong)
    expect(refusal(() => fileKind('a.txt', Buffer.from([0xff, 0xfe])))).toBe(wrong)
    expect(refusal(() => fileKind('a.svg', Buffer.from('<svg/>')))).toBe(wrong)
    expect(refusal(() => fileKind('sem-extensao', Buffer.from('x')))).toBe(wrong)
  })

  // As Excel saves a CSV in Portuguese, with the marks that Windows keeps between 0x80 and 0x9F.
  const SHEET = 'Cliente;Preço;Observação\r\nSão João;R$ 1.234,56;à vista\r\n“AÇAÍ DO CAFÉ”;9 €;até março \u2014 ou depois…\r\n'

  it.each([
    ['csv', 'planilha.csv'],
    ['text', 'bloco de notas.txt'],
    ['markdown', 'nota.md']
  ] as const)('takes a text in the letters of Windows, and reads them right: %s', async (kind, name) => {
    const data = windowsFile(SHEET)
    expect(fileKind(name, data)).toStrictEqual({ kind, mime: 'text/plain; charset=utf-8' })
    await expect(bodyOf(kind, name, data, async () => await Promise.resolve(''))).resolves.toBe(SHEET)
  })

  it.each([
    ['only numbers and signs', '10,00 €;20,00 €\r\n1.234,56 €;9 €'],
    ['tabs and page breaks', 'Preço\tÀ vista\r\n\fSão João\t9 €'],
    ['measures', 'Nº;1\r\n10×20×30;Ø 10;ø 9\r\n40×50×60;Ø 12;ø 8'],
    ['capitals, ordinals and hard spaces', 'DESCRIÇÃO;Nº;SITUAÇÃO\r\nPÃO DE AÇÚCAR;1º;R$\u00A09\r\nMAÇÃ;2ª;À VISTA'],
    ['signs beside words', 'Início…fim;A£ 10;“João”;d’água;S/A€;fone‡;Æon']
  ])('takes a text in the letters of Windows with %s', async (_what, text) => {
    const data = windowsFile(text)
    expect(refusal(() => fileKind('a.csv', data))).toBe('ok')
    await expect(bodyOf('csv', 'a.csv', data, async () => await Promise.resolve(''))).resolves.toBe(text)
  })

  it('takes a text in the letters of Windows only when it is one', () => {
    const wrong = L('core.docsCore.thatKindOfFileDoesntFitIn')
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
    const program = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]), Buffer.from('This program cannot be run in DOS mode.')])
    const text = windowsFile('São João')
    expect(refusal(() => fileKind('certo.csv', text))).toBe('ok')
    for (const [what, data] of [
      ['a zero byte', Buffer.concat([text, Buffer.from([0])])],
      ['a picture', PNG],
      ['another picture', jpeg],
      ['a program', program],
      // Every other thing about these is right.
      ...[0x01, 0x1b, 0x7f].map((byte) => [`a control character: ${byte}`, Buffer.concat([text, Buffer.from([byte])])] as const),
      ...[0x81, 0x8d, 0x8e, 0x8f, 0x90, 0x9d, 0x9e].map((byte) => [`no letter of Windows: ${byte}`, Buffer.concat([text, Buffer.from([byte])])] as const),
      // Привет, мир
      ['the letters of another alphabet', Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x20, 0xec, 0xe8, 0xf0])],
      // São, preço, código, crédito, agência, câmbio, número, SERVIÇO and país, as Excel saves them in a CSV for MS-DOS.
      ...['S\u00C6o', 'pre\u0087o', 'c\u00A2digo', 'cr\u0082dito', 'ag\u0088ncia', 'c\u0083mbio', 'n\u00A3mero', 'SERVI\u0080O', 'pa\u00A1s']
        .map((read) => [`the letters of DOS: ${read}`, Buffer.from(`${read};1`, 'latin1')] as const),
      // São João in one for the Macintosh.
      ['the letters of the Macintosh', Buffer.from('S\u008Bo Jo\u008Bo;1', 'latin1')],
      ['UTF-8 with one broken letter', Buffer.concat([Buffer.from('São João'), Buffer.from([0xe3])])],
      ['UTF-8 by the mark at its start, with no whole letter', Buffer.concat([Buffer.from('\uFEFF'), windowsFile('São João;5')])],
      ['UTF-8 cut in the middle of one', Buffer.from('São João é').subarray(0, -1)]
    ] as const) {
      const said = ['a.csv', 'a.txt', 'a.md'].map((name) => refusal(() => fileKind(name, data)))
      expect([what, ...said]).toStrictEqual([what, wrong, wrong, wrong])
    }
    // A page says in itself what its letters are, and nothing here reads that.
    expect(refusal(() => fileKind('a.html', windowsFile('<p>São João</p>')))).toBe(wrong)
    expect(refusal(() => fileKind('a.html', Buffer.from('<p>São João</p>')))).toBe('ok')
  })

  it.each([
    ['as it is', 'São João; “AÇAÍ”'],
    ['with the mark at its start', '\uFEFFSão João; à vista'],
    ['with a sign that says a letter was lost', 'S\uFFFDo Jo\uFFFDo'],
    ['with a control character', 'S\u00E3o \u001B[1mJo\u00E3o\u0081'],
    ['in another alphabet', 'Привет, мир']
  ])('takes and reads UTF-8 as it came: %s', async (_what, text) => {
    const data = Buffer.from(text)
    expect(fileKind('a.csv', data)).toStrictEqual({ kind: 'csv', mime: 'text/plain; charset=utf-8' })
    await expect(plain('csv', 'a.csv', text)).resolves.toBe(text)
    expect(servedDoc({ kind: 'csv', mime: 'text/plain; charset=utf-8', data }, false)).toStrictEqual({ type: 'text/plain; charset=utf-8', inline: true })
  })

  it('decodes only base64 within the limit, counted before decoding', () => {
    expect(decodeUpload(Buffer.from('olá').toString('base64')).toString()).toBe('olá')
    expect(refusal(() => decodeUpload('not base64!'))).toMatch(/doesn't fit/)
    expect(refusal(() => decodeUpload(''))).toMatch(/doesn't fit/)
    expect(refusal(() => decodeUpload(5))).toBe("That request isn't valid.")
    expect(refusal(() => decodeUpload('A'.repeat(Math.ceil(DOC_LIMITS.bytes / 3) * 4 + 4)))).toBe('The file is over 10 MB.')
  })

  it('keeps the words of a web page, quickly whatever the page', async () => {
    expect(htmlText('<h1>Olá</h1><script>x()</script><p>mundo &amp; <b>todos</b></p><style>p{}</style>fim')).toBe('Olá mundo & todos fim')
    expect(htmlText('antes<script>nunca termina')).toBe('antes')
    const start = performance.now()
    htmlText('<script'.repeat(50_000) + '<'.repeat(200_000))
    expect(performance.now() - start).toBeLessThan(1_000)
    expect(await bodyOf('image', 'f.png', PNG, async () => 'never')).toBeNull()
    expect(await bodyOf('pdf', 'f.pdf', Buffer.from('%PDF-'), async () => 'Texto lido')).toBe('Texto lido')
    expect(await bodyOf('pdf', 'f.pdf', Buffer.from('%PDF-'), async () => Promise.reject(new Error('unreadable')))).toBeNull()
    expect((await bodyOf('text', 'f.txt', Buffer.from('z'.repeat(DOC_LIMITS.text + 10)), async () => ''))!.length).toBe(DOC_LIMITS.text)
    expect(summaryOf('# Título\n\n| a | b |\n**forte**')).toBe('Título a b forte')
  })

  it.each([
    ['plain letters', 0],
    ['emojis before the cut', 50]
  ])('says once, and whole, that the rest of a long file was cut: %s', async (_what, emojis) => {
    const words = (length: number, each = 1) => `${'😀'.repeat(emojis)}${'z'.repeat(length - emojis * each)}`
    const long = words(DOC_LIMITS.text + 1)
    const kept = `${words(DOC_LIMITS.text - REST.length)}${REST}`
    const whole = words(DOC_LIMITS.text)
    // Compared before they are shown: a difference this long takes long to print.
    expect([
      await plain('text', 'f.txt', long) === kept,
      await plain('markdown', 'f.md', long) === kept,
      await plain('csv', 'f.csv', long) === kept,
      await plain('html', 'f.html', `<p>${long}</p>`) === kept,
      // One more than fits, whoever read it.
      await bodyOf('pdf', 'f.pdf', Buffer.from('%PDF-'), async () => await Promise.resolve(long)) === kept
    ]).toStrictEqual([true, true, true, true, true])
    // At the limit, a file is kept as it came, and past it nothing is missed of what is only blank.
    expect([
      await plain('text', 'f.txt', whole) === whole,
      await plain('html', 'f.html', `<p>${whole}</p>`) === whole,
      await plain('text', 'f.txt', `${whole}${'\n'.repeat(DOC_LIMITS.text * 2)}`) === whole,
      await plain('text', 'f.txt', `${whole}${'\n'.repeat(DOC_LIMITS.text * 2)}z`) === kept
    ]).toStrictEqual([true, true, true, true])

    // What reads Word counts an emoji as two.
    expect([
      await word(words(MAX_TEXT + 1, 2)) === `${words(MAX_TEXT - REST.length, 2)}${REST}`,
      await word(words(MAX_TEXT, 2)) === words(MAX_TEXT, 2)
    ]).toStrictEqual([true, true])
  })

  it('keeps nothing of a file the server stopped before reading, and all of one it had read', async () => {
    const stop = new AbortController()
    const bytes = Buffer.from('%PDF-')
    const given: unknown[] = []
    const read = async () => await bodyOf('pdf', 'f.pdf', bytes, async (_name, _data, stopped) => {
      given.push(stopped)
      stop.abort()
      return await Promise.resolve('Texto lido')
    }, stop.signal)
    const cutShort = L('core.postgresDocuments.fileCutShort')
    await expect(read()).resolves.toBe('Texto lido')
    expect(given).toStrictEqual([stop.signal])
    // It had stopped by now: no reader is asked.
    await expect(read()).rejects.toThrow(cutShort)
    expect(given).toHaveLength(1)
    // Cut short, a reader has no words or fails.
    const cut = async (said: Promise<string>) => {
      const now = new AbortController()
      return await bodyOf('pdf', 'f.pdf', bytes, async () => {
        now.abort()
        return await said
      }, now.signal)
    }
    await expect(cut(Promise.resolve(''))).rejects.toThrow(cutShort)
    await expect(cut(Promise.reject(new Error('unreadable')))).rejects.toThrow(cutShort)
    // What needs no reader is there already.
    await expect(bodyOf('text', 'f.txt', Buffer.from('Oi'), async () => '', stop.signal)).resolves.toBe('Oi')
  })

  it('searches words literally', () => {
    expect(searchWords('  Contrato   MARÇO contrato ')).toEqual(['contrato', 'março'])
    expect(searchWords(5)).toEqual([])
  })

  it('serves nothing as a page: text and web pages as plain text, Word and Excel only saved', () => {
    const data = Buffer.from('<p>olá</p>')
    expect(servedDoc({ kind: 'html', mime: 'text/plain; charset=utf-8', data }, false)).toEqual({ type: 'text/plain; charset=utf-8', inline: true })
    expect(servedDoc({ kind: 'image', mime: 'image/png', data: PNG }, false)).toEqual({ type: 'image/png', inline: true })
    expect(servedDoc({ kind: 'docx', mime: 'application/octet-stream', data }, false)).toEqual({ type: 'application/octet-stream', inline: false })
    expect(servedDoc({ kind: 'pdf', mime: 'application/pdf', data }, true)).toEqual({ type: 'application/octet-stream', inline: false })
  })
})

// ---------- the route ----------

const ID = '0b5c3f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f'
const FILE: DocFile = { name: 'Relatório fictício.txt', kind: 'text', mime: 'text/plain; charset=utf-8', data: Buffer.from('olá') }

async function get(path: string, o: { method?: string; headers?: Record<string, string>; file?: DocFile | undefined; fails?: boolean } = {}) {
  const asked: { person: string; id: string; version: number | undefined }[] = []
  const store = {
    file: async (person: string, id: string, version?: number) => {
      asked.push({ person, id, version })
      if (o.fails) throw new Error('database down')
      // As the store answers: a file with one version, nothing for another.
      if (version !== undefined && version !== 1) return undefined
      return 'file' in o ? o.file : FILE
    }
  }
  const out = { status: 0, headers: {} as Record<string, string>, body: undefined as Buffer | undefined, failed: false }
  const done = new EventEmitter()
  const res = {
    headersSent: false,
    writeHead(status: number, headers: Record<string, string> = {}) {
      out.status = status
      out.headers = headers
      this.headersSent = true
      return this
    },
    end(body?: Buffer) {
      out.body = body
      done.emit('end')
    }
  }
  const req = { method: o.method ?? 'GET', headers: o.headers ?? {} }
  const ended = new Promise((r) => done.once('end', r))
  serveDocument(store, req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL(path, 'http://tucano.example'), { id: 'person-ana', name: 'Ana', role: 'member', about: '' }, () => true, () => (out.failed = true))
  await ended
  return { ...out, asked }
}

describe('the /doc route', () => {
  const path = `/doc/${ID}/${encodeURIComponent(FILE.name)}`

  it('knows only its own addresses', () => {
    expect(isDocumentPath(path)).toBe(true)
    expect(isDocumentPath(`/doc/${ID}/a/b`)).toBe(false)
    expect(isDocumentPath('/doc/not-an-id/a.txt')).toBe(false)
    expect(isDocumentPath(`/artifact/${ID}/a.txt`)).toBe(false)
  })

  it('serves its person’s file under its own name, never cached, never as a page', async () => {
    const r = await get(path)
    expect(r.asked).toEqual([{ person: 'person-ana', id: ID, version: undefined }])
    expect(r.status).toBe(200)
    expect(r.body?.toString()).toBe('olá')
    expect(r.headers).toMatchObject({ 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store', 'cross-origin-resource-policy': 'same-origin' })
    expect(r.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/)
    expect(r.headers['content-disposition']).toMatch(/^inline; filename="Relat_rio fict_cio.txt"; filename\*=UTF-8''Relat%C3%B3rio%20fict%C3%ADcio.txt$/)
    const saved = await get(`${path}?download`)
    expect(saved.headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-security-policy': "sandbox; default-src 'none'" })
    expect(saved.headers['content-disposition']).toMatch(/^attachment;/)
    expect((await get(`${path}?v=1`)).asked[0]!.version).toBe(1)
    expect((await get(path, { method: 'HEAD' })).body).toBeUndefined()
  })

  it('serves a text in the letters of Windows byte for byte, as plain text, and says which letters they are', async () => {
    const text = '<script>alert(1)</script>;São João;“à vista”;9 €'
    const file: DocFile = { name: 'planilha.csv', kind: 'csv', mime: 'text/plain; charset=utf-8', data: windowsFile(text) }
    const shown = await get(`/doc/${ID}/planilha.csv`, { file })
    expect(shown.body).toStrictEqual(windowsFile(text))
    expect(shown.headers).toMatchObject({
      'content-type': 'text/plain; charset=windows-1254',
      'content-length': String(file.data.length),
      'x-content-type-options': 'nosniff'
    })
    expect(shown.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/u)
    // What a browser does with them.
    expect(new TextDecoder(shown.headers['content-type']!.split('charset=')[1]).decode(shown.body)).toBe(text)
    const saved = await get(`/doc/${ID}/planilha.csv?download`, { file })
    expect(saved.body).toStrictEqual(windowsFile(text))
    expect(saved.headers).toMatchObject({ 'content-type': 'application/octet-stream' })
  })

  it('answers 404 alike for another name, another version, another site and a file that isn’t theirs', async () => {
    for (const r of [await get(`/doc/${ID}/outro.txt`), await get(`${path}?v=2`), await get(`${path}?v=0`), await get(`${path}?v=1&v=1`), await get(path, { headers: { 'sec-fetch-site': 'cross-site' } }), await get(path, { file: undefined }), await get(`/doc/${ID}/%E0%A4%A`)]) {
      expect(r.status).toBe(404)
      expect(r.body).toBeUndefined()
    }
    expect((await get(path, { method: 'POST' })).status).toBe(405)
    const down = await get(path, { fails: true })
    expect([down.status, down.failed]).toEqual([503, true])
  })
})

describe('the methods on the pages', () => {
  it('registers what it answers, and refuses a wrong shape before reading anything', async () => {
    const methods = new Map<Method, PostgresMethod>()
    const told: unknown[] = []
    // A pool no call reaches: each answer here is decided at the door.
    const pool = { connect: () => Promise.reject(new Error('no database in this test')) }
    serveDocuments({ register: (m, a) => void methods.set(m, a), tell: (e, to) => void told.push([e, to]) }, pool as never)
    expect([...methods.keys()].sort()).toEqual([...DOCUMENT_METHODS].sort())
    const call = (method: Method, params: unknown) => methods.get(method)!({ person: { id: 'person-ana', name: 'Ana', role: 'member', about: '' }, params, now: 1 })
    for (const [method, params] of [
      ['docTrash', {}],
      ['docRename', { id: ID, name: 5 }],
      ['docAdd', { folderId: ID, name: 'a.txt' }],
      ['docFolderSave', { parentId: 3, name: 'x', rule: '' }],
      ['docSearch', { q: 'x'.repeat(1_001) }]
    ] as const)
      await expect(call(method, params), method).rejects.toBeInstanceOf(Refusal)
    expect(methods.has('docByArtifact')).toBe(true)
    expect(methods.has('docSaveArtifact')).toBe(true)
    expect(told).toEqual([])
  })
})
