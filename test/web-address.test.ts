import { describe, expect, it } from 'vitest'
import { hashToNotice, hashToThread, hashToView, viewToHash } from '../src/renderer/src/address'
import type { View } from '../src/renderer/src/store'

describe('the screen in a browser page address', () => {
  const back: View[] = [
    { kind: 'conversation', id: 'c-1' },
    { kind: 'app', id: 'ap 1' },
    { kind: 'apps' },
    { kind: 'agent', id: 'ag 2/x' },
    { kind: 'new-agent' },
    { kind: 'settings' },
    { kind: 'approvals' },
    { kind: 'board' },
    { kind: 'missions' },
    { kind: 'wiki' },
    { kind: 'wiki', tab: 'sources' },
    { kind: 'wiki', tab: 'pending' },
    { kind: 'wiki', tab: 'pending', change: 'w 1/x' },
    { kind: 'wiki', title: 'Plano de ação/2026' },
    { kind: 'wiki', source: 'fontes/relatório.pdf' },
    { kind: 'search', q: '' },
    { kind: 'search', q: 'plano & ação/2026? 100%' },
    { kind: 'search', q: 'ata', in: 'documents', from: '2026-01-31', to: '2026-02-28' },
    { kind: 'search', q: 'ata', author: 'person:p 1/x', conversation: 'c 1/x' }
  ]
  it.each(back)('comes back from a reload: %o', (view) => {
    expect(hashToView(viewToHash(view)!)).toEqual(view)
  })

  it('keeps out what only this page holds', () => {
    expect(viewToHash({ kind: 'tuca' })).toBeUndefined()
    expect(viewToHash({ kind: 'conversation', id: 'c', message: 'm' })).toBe('#/c/c')
    expect(hashToView(viewToHash({ kind: 'new-agent', fromMessage: 'm' })!)).toEqual({ kind: 'new-agent' })
  })

  it('ignores hashes that are not a screen', () => {
    for (const h of ['', '#', '#wiki/Page', '#abrir/conectores', '#/nope', '#/c', '#/settings/x', '#/c/%E0%A4%A']) expect(hashToView(h)).toBeUndefined()
    expect(hashToView('#/wiki/tab/bogus')).toEqual({ kind: 'wiki' })
    expect(hashToView('#/wiki/change')).toStrictEqual({ kind: 'wiki' })
  })

  it('keeps of a search only what its page knows', () => {
    expect(hashToView('#/search?q=ata&in=people&from=2026-02-30&to=ontem&author=ana&page=2')).toStrictEqual({ kind: 'search', q: 'ata' })
    expect(hashToView(`#/search?q=${'a'.repeat(300)}`)).toStrictEqual({ kind: 'search', q: 'a'.repeat(200) })
    expect(hashToView('#/search?q=%E0%A4%A')).toMatchObject({ kind: 'search' })
    expect(hashToView('#/searching?q=ata')).toBeUndefined()
  })

  it('opens the thread a notice was about, beside its conversation', () => {
    expect(hashToView('#/c/c%201/t/m%2F1')).toStrictEqual({ kind: 'conversation', id: 'c 1' })
    expect(hashToThread('#/c/c%201/t/m%2F1')).toBe('m/1')
    for (const h of ['', '#/c/c-1', '#/c/c-1/t/', '#/c/c-1/x/m', '#/agent/a/t/m', '#/c/c-1/t/%E0%A4%A']) {
      expect(hashToThread(h)).toBeUndefined()
    }
  })

  it("opens a team's board on a card, and writes back only the board", () => {
    const view = hashToView('#/board/team/a%2Fb/card/c%201')
    expect(view).toStrictEqual({ kind: 'board', team: 'a/b', card: 'c 1' })
    expect(viewToHash(view!)).toBe('#/board/team/a%2Fb')
    for (const h of ['#/board/team/a%2Fb', '#/board/team/a%2Fb/card', '#/board/team/a%2Fb/card/', '#/board/team/a%2Fb/x/c']) {
      expect(hashToView(h)).toStrictEqual({ kind: 'board', team: 'a/b' })
    }
  })

  it('tells the address of a notice from the one the page writes', () => {
    expect(hashToNotice('#/c/c%201/latest')).toStrictEqual({ conversationId: 'c 1', threadId: undefined })
    expect(hashToView('#/c/c%201/latest')).toStrictEqual({ kind: 'conversation', id: 'c 1' })
    expect(hashToNotice('#/c/c%201/t/m%2F1')).toStrictEqual({ conversationId: 'c 1', threadId: 'm/1' })
    for (const h of ['', '#/c/c-1', '#/c/c-1/latest/x', '#/c/latest', '#/agent/a/latest', '#/c/%E0%A4%A/latest']) {
      expect(hashToNotice(h)).toBeUndefined()
    }
  })
})
