import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import type * as unpdf from 'unpdf'
import { describe, expect, it, vi } from 'vitest'
import { L } from '../src/shared/lang'
import { extractAttachment, extractFile, extractLink, extractPublicPage, MAX_FILE, MAX_PAGE, MAX_TEXT, MAX_ZIP_READ, parseCsv } from '../src/core/wiki-extract'
import { windowsFile } from './helpers/windows-file'
import { wordFile } from './helpers/word-file'

// What a cut text ends with.
const REST = `\n\n${L('core.wikiExtract.restOfTheTextWasCut')}`

// The pages of a PDF that were opened, by number.
const opened = vi.hoisted((): number[] => [])
vi.mock(import('unpdf'), async (original) => {
  const real: typeof unpdf = await original()
  return {
    ...real,
    getDocumentProxy: async (...args) => {
      const pdf = await real.getDocumentProxy(...args)
      const open = pdf.getPage.bind(pdf)
      pdf.getPage = async (n) => {
        opened.push(n)
        return await open(n)
      }
      return pdf
    }
  }
})

// The smallest PDF with one line of text (pdf.js rebuilds the missing cross-reference table).
const pdf = (line: string): Buffer => {
  const stream = `BT /F1 18 Tf 20 100 Td (${line}) Tj ET`
  return Buffer.from(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`,
    'latin1'
  )
}

// One with a page for each of these, line by line. What falls outside the page isn't read, so they take turns at two places.
const pdfOf = (pages: string[][]): Buffer => {
  const kids = pages.map((_, i) => `${10 + 2 * i} 0 R`).join(' ')
  const objects = pages.map((lines, i) => {
    const said = lines.map((line, k) => `(${line}) Tj 0 ${k % 2 ? 20 : -20} Td`)
    const stream = `BT /F1 9 Tf 20 100 Td ${said.join(' ')} ET`
    return `${10 + 2 * i} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 144]/Contents ${11 + 2 * i} 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n${11 + 2 * i} 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\n`
  })
  return Buffer.from(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n${objects.join('')}trailer<</Root 1 0 R>>\n%%EOF\n`,
    'latin1'
  )
}

// A time of the day, or a sum of hours: ExcelJS counts both from the day before the first of the sheet.
const sheetTime = (hours: number, minutes: number, day = Date.UTC(1899, 11, 30)): Date => new Date(day + (hours * 60 + minutes) * 60_000)

describe('reading files and links', () => {
  it('reads a CSV and a text saved in the letters of Windows, and leaves UTF-8 as it is', async () => {
    const csv = 'Região;Situação\nSão Paulo;não'
    const table = '| Região | Situação |\n| --- | --- |\n| São Paulo | não |'
    await expect(extractFile('a.csv', Buffer.from(csv, 'latin1'))).resolves.toBe(table)
    await expect(extractFile('a.csv', Buffer.from(csv))).resolves.toBe(table)
    await expect(extractFile('a.txt', Buffer.from([0x93, 0xe0, 0x94, 0x80]))).resolves.toBe('“à”€')
    await expect(extractFile('a.txt', Buffer.from([0x49, 0xfe, 0xfd, 0x6b, 0x20, 0xdd, 0xe7]))).resolves.toBe('Işık İç')
    // One broken character doesn't make the others into something else.
    await expect(extractFile('a.txt', Buffer.concat([Buffer.from('São '), Buffer.from([0xff])]))).resolves.toBe('São \uFFFD')
    // Nor does one that was lost before the file was saved.
    await expect(extractFile('a.txt', Buffer.from('S\uFFFDo Paulo'))).resolves.toBe('S\uFFFDo Paulo')
    // An É and the quote after it are also a letter of UTF-8: the other letters say which it is.
    await expect(extractFile('a.txt', windowsFile('“AÇAÍ DO CAFÉ”'))).resolves.toBe('“AÇAÍ DO CAFÉ”')
  })

  it('keeps readable public pages and refuses binary and unlabelled downloads', async () => {
    const page = (type: string) => extractPublicPage('https://example.com/notes', async () =>
      new Response('A plain text source', { headers: { 'content-type': type } }))
    expect((await page('text/plain; charset=utf-8')).text).toBe('A plain text source')
    for (const type of ['image/png', 'application/octet-stream', '']) await expect(page(type)).rejects.toThrow()
  })

  it('waits for its turn with the page downloaded, and only when there is one to open', async () => {
    const steps: string[] = []
    const page = async (type: string, status = 200) => await extractPublicPage('https://example.com/notes', async () => {
      steps.push('downloaded')
      return await Promise.resolve(new Response('A plain text source', { headers: { 'content-type': type }, status }))
    }, async () => {
      steps.push('turn')
      await Promise.resolve()
    })
    await expect(page('text/plain')).resolves.toMatchObject({ text: 'A plain text source' })
    await expect(page('text/plain', 404)).rejects.toThrow('404')
    await expect(page('image/png')).rejects.toThrow(/página/iu)
    expect(steps).toStrictEqual(['downloaded', 'turn', 'downloaded', 'downloaded'])
    // One whose turn never comes isn't opened.
    const refused = extractPublicPage('https://example.com/notes', async () => await Promise.resolve(new Response('A plain text source', { headers: { 'content-type': 'text/plain' } })),
      async () => { await Promise.reject(new Error('no turn')) })
    await expect(refused).rejects.toThrow('no turn')
  })

  it('reads a public page up to a size, and a text of any the reader takes', async () => {
    const words = 'word '.repeat(20).trim()
    const page = async (type: string, length: number) => await extractPublicPage('https://example.com/notes', async () =>
      await Promise.resolve(new Response(`<html><body><p>${words}</p></body></html>`.padEnd(length, '\n'), { headers: { 'content-type': type } })))
    await expect(page('text/html', MAX_PAGE)).resolves.toMatchObject({ text: words })
    await expect(page('text/html', MAX_PAGE + 1)).rejects.toThrow(/página/iu)
    await expect(page('text/plain', MAX_PAGE + 1)).resolves.toHaveProperty('text')
  })

  it('reads a PDF, a Word file, a spreadsheet, a CSV and text', async () => {
    expect(await extractFile('contrato.pdf', pdf('Contrato Silva e Souza'))).toContain('Contrato Silva e Souza')
    expect(await extractFile('contrato.docx', await wordFile(['Cliente: Silva & Souza', 'Valor: R$ 4.800']))).toBe('Cliente: Silva & Souza\n\nValor: R$ 4.800')
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Gastos')
    sheet.addRow(['Mês', 'Mercado'])
    sheet.addRow(['Outubro', 1390])
    expect(await extractFile('gastos.xlsx', Buffer.from(await book.xlsx.writeBuffer()))).toBe('## Gastos\n\n| Mês | Mercado |\n| --- | --- |\n| Outubro | 1390 |')
    expect(await extractFile('g.csv', Buffer.from('nome;valor\n"Silva; Souza";4800\n'))).toContain('| Silva; Souza | 4800 |')
    expect(await extractFile('n.md', Buffer.from('# Nota\n\nTexto.'))).toBe('# Nota\n\nTexto.')
    await expect(extractFile('foto.heic', Buffer.from('x'))).rejects.toThrow('.heic')
  })

  it('reads the pages of a PDF in order, and none past what it keeps', async () => {
    opened.length = 0
    const three = await extractFile('notas.pdf', pdfOf([['first page of notes'], ['second page of notes'], ['third']]))
    const page = L('core.wikiExtract.page')
    expect(three).toBe(`${page} 1\n\nfirst page of notes\n\n${page} 2\n\nsecond page of notes\n\n${page} 3\n\nthird`)
    expect(opened.splice(0)).toStrictEqual([1, 2, 3])
    const half = Array.from({ length: MAX_TEXT / 100 }, () => 'word '.repeat(10))
    const long = await extractFile('longo.pdf', pdfOf(Array.from({ length: 9 }, () => half)))
    expect(long).toContain(`${page} 2`)
    expect(long).toHaveLength(MAX_TEXT)
    expect(long.slice(-REST.length)).toBe(REST)
    expect(opened.splice(0)).toStrictEqual([1, 2, 3])
  })

  it.each([
    ['ends where the text is cut', 2, true],
    ['would be cut in two', 1, false],
    ['begins where the text is cut', 0, false]
  ])('cuts a long file and a long link with no half of an emoji that %s', async (_where, room, stays) => {
    const before = 'a'.repeat(MAX_TEXT - REST.length - room)
    const long = `${before}😀${'b'.repeat(50)}`
    const kept = `${before}${stays ? '😀' : ''}${REST}`
    const link = await extractLink('https://example.com/notes', async () =>
      await Promise.resolve(new Response(long, { headers: { 'content-type': 'text/plain' } })))
    // Compared before they are shown: a difference this long takes long to print.
    expect([await extractFile('notas.docx', await wordFile([long])) === kept, link.text === kept]).toStrictEqual([true, true])
  })

  it('reads formatted text, links, errors, formulas and dates as the sheet shows them', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Plano')
    const site = { richText: [{ text: 'Nosso ' }, { font: { bold: true }, text: 'site' }] }
    const day = new Date(Date.UTC(2026, 0, 5))
    sheet.addRow([site, { error: '#REF!' }, { formula: 'NA()', result: { error: '#N/A' } }, { formula: '1+1', result: 2 }, { formula: 'A9' }, { text: 'loja', hyperlink: 'https://exemplo.com' }, day])
    // @ts-expect-error ExcelJS types a link's text as plain, and reads it formatted all the same.
    sheet.getCell('A2').value = { text: site, hyperlink: 'https://exemplo.com' }
    sheet.getCell('G2').value = { formula: 'G1', result: day }
    sheet.getCell('G2').numFmt = 'dd/mm/yyyy'
    const text = await extractFile('plano.xlsx', Buffer.from(await book.xlsx.writeBuffer()))
    expect(text.split('\n').filter((l) => l.startsWith('| ') && !l.includes('---'))).toStrictEqual([
      '| Nosso site | #REF! | #N/A | 2 |  | loja | 05/01/2026 |',
      '| Nosso site |  |  |  |  |  | 05/01/2026 |'
    ])
    expect(text).toContain('(1 fórmula desta planilha está sem resultado salvo')
  })

  it('says how many formulas have no result to read, a date that is not one included', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Gastos')
    sheet.addRows([['a', 10], ['b', { formula: 'B1*3' }], ['Total', { formula: 'SUM(B1:B2)' }], ['Quando', { formula: 'NA()', result: { error: '#N/A' } }]])
    sheet.getCell('B4').numFmt = 'dd/mm/yyyy'
    book.addWorksheet('Certa').addRow([{ formula: '1+1', result: 2 }])
    const text = await extractFile('gastos.xlsx', Buffer.from(await book.xlsx.writeBuffer()))
    const [first, second] = text.split('## Certa')
    expect(first).toBe('## Gastos\n\n(3 fórmulas desta planilha estão sem resultado salvo, ou com resultado vazio: a célula aparece em branco aqui, e pode faltar um total)\n\n| a | 10 |\n| --- | --- |\n| b |  |\n| Total |  |\n| Quando |  |\n\n')
    expect(second).toBe('\n\n| 2 |\n| --- |')
  })

  it('reads percentages, money and times by the format of their cells, and other numbers as they are', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Vendas')
    const cells: [ExcelJS.CellValue, string, string][] = [
      [0.125, '0%', '12,5%'],
      [{ formula: 'A1*2', result: 0.25 }, '0.00%', '25,00%'],
      [1390.5, '[$R$-416] #,##0.00', 'R$ 1.390,50'],
      [-20, '_-"R$"\\ * #,##0.00_-;\\-"R$"\\ * #,##0.00_-', 'R$ -20,00'],
      [99.9, '$#,##0', '$ 99,9'],
      [7, '#,##0.00 [$€-407]', '7,00 €'],
      [1390.5, '[$-416]#,##0.00', '1390.5'],
      [1390.5, 'R$ #,##0.00', 'R$ 1.390,50'],
      [1390.5, 'US$ #,##0.00', 'US$ 1.390,50'],
      [1390.5, '"US"\\$ #,##0.00', 'US$ 1.390,50'],
      [1390.5, '#,##0.00 R\\$', '1.390,50 R$'],
      [99.9, '_($* #,##0.00_);_($* (#,##0.00)', '$ 99,90'],
      [1390, '"R$ mil" #,##0', 'R$ mil 1.390'],
      [5, '"R$" General', 'R$ 5'],
      [1390.5, '"General" R$ #,##0.00', 'R$ 1.390,50'],
      [1390.5, '#,##0.00 "General" R$', '1.390,50 R$'],
      [1390.5, '[>=1000]R$ #,##0.00;0', 'R$ 1.390,50'],
      [0.0525, '"a\\d" 0.0%', '5,25%'],
      [5.25, '"a\\%" 0.0\\%', '5.25'],
      [5.25, '0.0\\%', '5.25'],
      [0.0525, '0.0%', '5,25%'],
      [5.25, '[>=1]0.0\\%;0', '5.25'],
      [1390.5, '[$CHF-807] #,##0.00', 'CHF 1.390,50'],
      [1390, '"Em 2025: R$" #,##0.00', 'Em 2025: R$ 1.390,00'],
      [1390, '#,##0.00 "R$/100 kg"', '1.390,00 R$/100 kg'],
      [2, '0 "un"', '2'],
      [0.5, `0.${'0'.repeat(120)}%`, `50,${'0'.repeat(20)}%`],
      [sheetTime(8, 30), 'h:mm', '08:30'],
      [sheetTime(37, 15), '[h]:mm', '37:15'],
      [sheetTime(37, 15), '[mm]:ss', '37:15'],
      [sheetTime(37, 15), 'hh:mm', '13:15'],
      [sheetTime(-1, 0), 'hh:mm', '29/12/1899'],
      [sheetTime(8, 30), 'dd/mm/yyyy hh:mm', '08:30'],
      [sheetTime(8, 5, Date.UTC(2026, 0, 5)), 'hh:mm', '05/01/2026 08:05'],
      [sheetTime(37, 15), '[h] \\d\\e mm', '37:15'],
      [sheetTime(8, 5, Date.UTC(2026, 0, 5)), 'dd/mm/yyyy [hh]:mm', '05/01/2026'],
      [sheetTime(8, 5, Date.UTC(2026, 0, 5)), 'dd/mm/yyyy hh:mm', '05/01/2026 08:05'],
      [sheetTime(8, 5, Date.UTC(2026, 0, 5)), 'dd/mm/yyyy', '05/01/2026']
    ]
    for (const [k, [value, format]] of cells.entries()) {
      const cell = sheet.getCell(k + 1, 1)
      cell.value = value
      cell.numFmt = format
    }
    const text = await extractFile('vendas.xlsx', Buffer.from(await book.xlsx.writeBuffer()))
    expect(text.split('\n').filter((l) => l.startsWith('| ') && !l.includes('---'))).toStrictEqual(cells.map((c) => `| ${c[2]} |`))
  })

  it('keeps a formula that comes to zero or to false, by the format of its cell', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Saldo')
    sheet.addRow([1, 2, 3, 4].map((n) => ({ formula: `${n}-${n}`, result: n })))
    sheet.getCell('B1').numFmt = '"R$" #,##0.00'
    sheet.getCell('C1').numFmt = '0%'
    // ExcelJS writes neither result, so both go in as a sheet program writes them.
    const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer())
    const path = 'xl/worksheets/sheet1.xml'
    const xml = (await zip.file(path)?.async('string')) ?? ''
    zip.file(path, xml.replaceAll(/<v>\d<\/v>/gu, '<v>0</v>').replace('<c r="D1"', '<c r="D1" t="b"'))
    await expect(extractFile('saldo.xlsx', await zip.generateAsync({ type: 'nodebuffer' }))).resolves.toBe('## Saldo\n\n| 0 | R$ 0,00 | 0% | false |\n| --- | --- | --- | --- |')
  })

  it('says once what merged cells hold, and leaves out a row that is only the rest of one', async () => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Metas')
    sheet.addRows([['Trimestre', null, 'Meta'], ['Sul', 'Ana', 10], [null, 'Bia', 20], ['Total'], [], ['Fim']])
    sheet.mergeCells('A1:B1')
    sheet.mergeCells('A2:A3')
    sheet.mergeCells('A4:C5')
    const text = await extractFile('metas.xlsx', Buffer.from(await book.xlsx.writeBuffer()))
    expect(text).toBe('## Metas\n\n| Trimestre |  | Meta |\n| --- | --- | --- |\n| Sul | Ana | 10 |\n|  | Bia | 20 |\n| Total |  |  |\n| Fim |  |  |')
  })

  it('reads a table of 150,000 rows', async () => {
    await expect(extractFile('longa.csv', Buffer.from('n\n'.repeat(150_000)))).resolves.toContain('149599')
  })

  it('splits CSV with quotes, commas and line breaks inside', () => {
    expect(parseCsv('a,b\n"x, y","linha\nquebrada"\n')).toEqual([['a', 'b'], ['x, y', 'linha\nquebrada']])
  })

  it("takes a page's main content, not its menu", async () => {
    const html = '<html><head><title>Guia</title></head><body><nav>Menu Início Contato</nav><article><h1>Piso vinílico</h1><p>É mais barato e rápido de instalar que o porcelanato, e aguenta bem a umidade da cozinha.</p><ul><li>Prazo médio: 45 dias</li></ul></article><footer>Rodapé</footer></body></html>'
    const page = await extractLink('https://exemplo.com/guia', (async () => new Response(html, { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch)
    expect(page.title).toBe('Guia')
    expect(page.text).toContain('aguenta bem a umidade')
    expect(page.text).toContain('- Prazo médio: 45 dias')
    expect(page.text).not.toContain('Rodapé')
    await expect(extractLink('ftp://x')).rejects.toThrow('http')
  })
})

// A .zip built in the test; `claim` rewrites what its table of contents says an entry unpacks to.
const zipOf = async (files: Record<string, string | Buffer>): Promise<Buffer> => {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(files)) zip.file(name, data)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
const claim = (zip: Buffer, sizes: Record<string, number>): Buffer => {
  const out = Buffer.from(zip)
  for (let at = 0; at + 46 <= out.length; at++) {
    if (out.readUInt32LE(at) !== 0x02014b50) continue
    const name = out.subarray(at + 46, at + 46 + out.readUInt16LE(at + 28)).toString('utf8')
    if (name in sizes) out.writeUInt32LE(sizes[name]!, at + 24)
  }
  return out
}

describe('a .zip attached to a message', () => {
  it('lists what is in it and reads the files it can, in memory', async () => {
    const zip = await zipOf({
      'relatorio/notas.txt': 'Reunião às 15h com a Ana',
      'relatorio/gastos.csv': 'mês;valor\noutubro;1390\n',
      'relatorio/app.py': 'def soma(a, b):\n    return a - b',
      'relatorio/foto.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]),
      'relatorio/dados.bin': Buffer.from([0, 1, 2, 3, 0, 255]),
      'relatorio/velho.zip': await zipOf({ 'dentro.txt': 'não abre' }),
      '__MACOSX/relatorio/._notas.txt': Buffer.from([0, 5, 22, 7]),
      'relatorio/.DS_Store': Buffer.from([0, 0, 0, 1])
    })
    const text = await extractAttachment('relatorio.zip', zip)
    expect(text).toContain(L('core.wikiExtract.zipFiles', { n: 6 }))
    expect(text).toContain('## relatorio/notas.txt\n\nReunião às 15h com a Ana')
    expect(text).toContain('| outubro | 1390 |')
    expect(text).toContain('return a - b') // code reads as plain text, as an attached file does
    expect(text).toContain(`- relatorio/foto.png (7 B) — ${L('core.wikiExtract.zipSkipImage')}`)
    expect(text).toContain(`- relatorio/dados.bin (6 B) — ${L('core.wikiExtract.zipSkipBinary')}`)
    expect(text).toContain(`relatorio/velho.zip (`)
    expect(text).toContain(L('core.wikiExtract.zipSkipZip'))
    expect(text).not.toContain('não abre') // a zip inside the zip is never opened
    expect(text).not.toMatch(/__MACOSX|DS_Store/)
  })

  it('refuses an entry over the cap from its table of contents, without inflating it', async () => {
    const big = claim(await zipOf({ 'grande.txt': 'pequeno de verdade', 'ok.txt': 'lido' }), { 'grande.txt': MAX_FILE + 1 })
    const text = await extractAttachment('a.zip', big)
    expect(text).toContain(`grande.txt (20.0 MB) — ${L('core.wikiExtract.fileIsOverMaxfileMb', { maxFile: MAX_FILE / 1024 / 1024 })}`)
    expect(text).not.toContain('pequeno de verdade')
    expect(text).toContain('## ok.txt\n\nlido')
  })

  it('stops reading past the total unpacked and past the number of files, and still lists them', async () => {
    const files: Record<string, string> = {}
    for (let k = 0; k < 11; k++) files[`parte${k}.txt`] = `parte ${k}`
    const sizes = Object.fromEntries(Object.keys(files).map((n) => [n, 19 * 1024 * 1024]))
    const total = await extractAttachment('a.zip', claim(await zipOf(files), sizes))
    expect(total).toContain(`parte10.txt (19.0 MB) — ${L('core.wikiExtract.zipSkipTotal')}`)

    const many: Record<string, string> = {}
    for (let k = 0; k <= MAX_ZIP_READ; k++) many[`f${String(k).padStart(3, '0')}.txt`] = `arquivo ${k}`
    const count = await extractAttachment('a.zip', await zipOf(many))
    expect(count).toContain(`arquivo ${MAX_ZIP_READ - 1}`)
    expect(count).toContain(`f${MAX_ZIP_READ}.txt (`)
    expect(count).toContain(L('core.wikiExtract.zipSkipCount', { max: MAX_ZIP_READ }))
    expect(count).not.toContain(`arquivo ${MAX_ZIP_READ}\n`)
  })

  it('says why a file is left out after a long one, also when that one was cut before an emoji', async () => {
    const long = `${'a'.repeat(MAX_TEXT - REST.length - 1)}😀${'b'.repeat(50)}`
    const text = await extractAttachment('a.zip', await zipOf({ 'dois.txt': 'depois', 'um.txt': long }))
    expect(text).not.toContain(L('core.wikiExtract.zipSkipTotal'))
    const after = await extractAttachment('a.zip', await zipOf({ 'a.txt': long, 'b.txt': 'depois' }))
    expect(after.split('\n').find((line) => line.startsWith('- b.txt'))).toContain(L('core.wikiExtract.zipSkipTotal'))
    expect(after.split(REST)).toHaveLength(2)
  })

  it('says a broken zip is broken, and an empty one is empty', async () => {
    await expect(extractAttachment('a.zip', Buffer.from('isto não é um zip'))).rejects.toThrow(L('core.zip.thatZipFileIsCorruptedOr'))
    const zip = await zipOf({ 'a.txt': 'texto' })
    const cut = Buffer.from(zip)
    cut.fill(0, 0, 40) // the entry's own bytes, not the table of contents
    expect(await extractAttachment('a.zip', cut)).toContain(`a.txt (5 B) — ${L('core.zip.thatZipFileIsCorruptedOr')}`)
    expect(await extractAttachment('a.zip', await zipOf({}))).toBe(L('core.wikiExtract.zipIsEmpty'))
  })

  it('lists a password-protected file as not read, and still reads the rest', async () => {
    const zip = Buffer.from(await zipOf({ 'segredo.txt': 'não sai', 'aberto.txt': 'sai' }))
    for (let at = 0; at + 46 <= zip.length; at++) {
      if (zip.readUInt32LE(at) !== 0x02014b50) continue
      if (zip.subarray(at + 46, at + 46 + zip.readUInt16LE(at + 28)).toString('utf8') === 'segredo.txt') zip.writeUInt16LE(zip.readUInt16LE(at + 8) | 1, at + 8)
    }
    const text = await extractAttachment('a.zip', zip)
    expect(text).toContain(`- segredo.txt (8 B) — ${L('core.wikiExtract.zipSkipLocked')}`)
    expect(text).not.toContain('não sai')
    expect(text).toContain('## aberto.txt\n\nsai')
  })

  it('leaves every other file to extractFile, and the wiki still refuses a .zip', async () => {
    expect(await extractAttachment('n.md', Buffer.from('# Nota'))).toBe('# Nota')
    await expect(extractFile('a.zip', await zipOf({ 'a.txt': 'x' }))).rejects.toThrow('.zip')
  })
})
