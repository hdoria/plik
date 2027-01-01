import { describe, expect, test } from 'vitest'
import { Block, Markdown } from '../Markdown'
import { Author, parseJSON, plain } from '../Models'
import { Incoming, Lines, SSEParser } from '../Wire'

/** The server's stream. */
describe('WireTests', () => {
  test('joins lines into events, as the server writes them', () => {
    const p = new SSEParser()
    expect(p.feed('event: hello')).toBeNull()
    expect(p.feed('data: 9f0c-client')).toBeNull()
    const hello = p.feed('')
    expect(hello?.event === 'hello' && hello.data === '9f0c-client').toBe(true)
    expect(p.feed(': a comment the server used to send')).toBeNull()
    expect(p.feed('')).toBeNull()
    p.feed('data: {"id":1}')
    expect(p.feed('')?.event).toBe('message')
  })

  /** What the lines are when the text comes in these pieces, and how much was left unfinished after each. */
  const linesOf = (pieces: string[]) => {
    const [lines, read, unfinished]: [Lines, string[], number[]] = [new Lines(), [], []]
    for (const piece of pieces) {
      lines.feed(piece, (raw) => read.push(raw))
      unfinished.push(lines.unfinished)
    }
    const last = lines.end()
    return { read: last === null ? read : [...read, last], unfinished }
  }

  test('a text cut anywhere gives the same lines, in order', () => {
    const text = '\ndata: Olá 🙂\r\n\r\n\ndata: a\rb\n\r\r\ndata: 🇧🇷 não\r'
    const whole = ['', 'data: Olá 🙂', '', '', 'data: a\rb', '\r', 'data: 🇧🇷 não']
    expect(linesOf([text]).read).toEqual(whole)
    expect(linesOf(text.split('')).read).toEqual(whole)
    for (let i = 0; i <= text.length; i++) {
      for (let j = i; j <= text.length; j++) expect(linesOf([text.slice(0, i), text.slice(i, j), text.slice(j)]).read).toEqual(whole)
    }
  })

  test('a line that has not ended says how much of it came', () => {
    expect(linesOf(['ab', '', 'cd', '\n', 'e\nfgh', '\r', '\n\n'])).toEqual({ read: ['abcd', 'e', 'fgh', ''], unfinished: [2, 2, 4, 0, 3, 4, 0] })
    expect(linesOf(['a\n'])).toEqual({ read: ['a'], unfinished: [0] }) // nothing came after its newline: no line there
    expect(linesOf(['\r'])).toEqual({ read: [''], unfinished: [1] })
  })

  test('reads a response, an error, an event and a notification', () => {
    const hello = Incoming.parse('hello', 'abc')
    if (hello?.kind !== 'hello') throw new Error('hello')
    expect(hello.client).toBe('abc')
    expect(Incoming.parse('ping', '')).toEqual(Incoming.Ping)
    const response = Incoming.parse('message', '{"id":7,"result":{"ok":true}}')
    if (response?.kind !== 'response') throw new Error('response')
    expect(response.id === 7 && response.error === null).toBe(true)
    expect(response.result).toEqual({ ok: true })
    const error = Incoming.parse('message', '{"id":8,"error":"Não pode"}')
    if (error?.kind !== 'response') throw new Error('error')
    expect(error.error).toBe('Não pode')
    const msg =
      '{"event":{"type":"message","message":{"id":"m1","conversationId":"c1","author":{"kind":"agent","id":"a1"},"text":"Oi","at":1700000000000,"newField":42}}}'
    const m = Incoming.parse('message', msg)
    if (m?.kind !== 'event' || m.event.kind !== 'message') throw new Error('message event')
    const message = m.event.message
    expect(message.author).toEqual(Author.Agent('a1'))
    expect(message.text).toBe('Oi')
    const notify = Incoming.parse('message', '{"notify":{"title":"Leo terminou","body":"ok","conversationId":"c1"}}')
    if (notify?.kind !== 'notify') throw new Error('notify')
    expect(notify.title === 'Leo terminou' && notify.body === 'ok' && notify.conversationId === 'c1').toBe(true)
    const other = Incoming.parse('message', '{"event":{"type":"something_new","x":1}}')
    if (other?.kind !== 'event' || other.event.kind !== 'other') throw new Error('other')
    expect(other.event.type).toBe('something_new')
    expect(Incoming.parse('message', 'not json')).toBeNull()
  })

  test('reads any value as words', () => {
    expect(['["x","y"]', '3', 'false'].map((json) => plain(parseJSON(json)))).toEqual(['x, y', '3', 'não'])
  })
})

/** Replies and pages, as blocks. */
describe('MarkdownTests', () => {
  test('headings, lists, quotes, code and tables', () => {
    const md = '# Título\n\nUm **parágrafo**\nem duas linhas.\n\n- um\n- dois\n1. primeiro\n> citação\n\n```swift\nlet x = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---'
    expect(Markdown.blocks(md)).toEqual([
      Block.Heading(1, 'Título'),
      Block.Paragraph('Um **parágrafo**\nem duas linhas.'),
      Block.Bullet('um', null),
      Block.Bullet('dois', null),
      Block.Bullet('primeiro', 1),
      Block.Quote('citação'),
      Block.Code('let x = 1', 'swift'),
      Block.Table([
        ['a', 'b'],
        ['1', '2'],
      ]),
      Block.Rule,
    ])
  })

  test('wiki links become links the app opens', () => {
    expect(Markdown.wikiLinks('Fale com [[Rogério]] da [[Construtora Alpha|Alpha]].')).toBe(
      'Fale com [Rogério](tucano-wiki:Rog%C3%A9rio) da [Alpha](tucano-wiki:Construtora%20Alpha).',
    )
  })
})
