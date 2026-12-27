import { beforeEach, describe, expect, test } from 'vitest'
import { History } from '../History'
import { Conversation, type JSON as Json, Message, Snapshot } from '../Models'

// The same cases as the iPhone's (HistoryTests.swift). The rest of them go through the whole Store (Leaving.test.ts).
const channel = (id: string): Json => ({ id, kind: 'channel', name: id })
const row = (id: string, at: number, more: Record<string, Json> = {}): Json => ({ id, conversationId: 'c', text: id, at, ...more })
const message = (id: string, at: number, more: Record<string, Json> = {}): Message => Message.decode(row(id, at, more))
const opening = (conversations: string[] = ['c', 'd'], more: Record<string, Json> = {}): Snapshot =>
  Snapshot.decode({
    conversations: conversations.map(channel),
    since: Object.fromEntries(conversations.map((id) => [id, 10])),
    messages: conversations.map((id) => ({ id: `${id}1`, conversationId: id, text: id, at: 11 })),
    ...more,
  })

let h: History
const ids = (): string[] => [...h.messages.keys()].sort()
beforeEach(() => {
  h = new History()
  h.open(opening(), h.asking(), false)
})

describe('a conversation that went', () => {
  test('stays out of a whole state that no longer has it, until news of it comes', () => {
    h.leave('c')
    h.open(opening(['d']), h.asking(), true)
    expect([h.gone('c'), h.gone('d')]).toEqual([true, false])
    h.told(Conversation.decode(channel('c')))
    expect(h.gone('c')).toBe(false)
    h.leave('c')
    h.clear()
    expect(h.gone('c')).toBe(false)
  })

  test('is back with a whole state asked for after it went, and not with one from before', () => {
    const early = h.asking()
    h.leave('c')
    h.open(opening(), early, true)
    expect([h.gone('c'), ids()]).toEqual([true, ['d1']])
    h.open(opening(), h.asking(), true)
    expect([h.gone('c'), ids()]).toEqual([false, ['c1', 'd1']])
  })
})
