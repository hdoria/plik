import { createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { foundWithout } from '../../core/Access'
import { Artifact, type JSON as Json } from '../../core/Models'
import { FindResults } from '../Find'
import { clearScreen, onScreen } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', Text: 'Text', View: 'View' }))
vi.mock('../../app/Nav', () => ({ Route: {} }))
vi.mock('../../app/Store', () => ({ useStore: () => phone.store }))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../Artifacts', () => ({ absolute: () => '' }))

const lost = new Set<string>()
let answers: ((hits: Json) => void)[]
const hit = (id: string, conversationId: string): Json => ({ messageId: id, conversationId, where: conversationId, author: 'Ana', snippet: `words of ${id}` })
const shown = (): string[] => onScreen(h(FindResults, { query: 'words' })).filter((p) => p.type === 'Text').map((p) => String(p.props.children))
const answered = async (...hits: Json[]): Promise<void> => {
  answers.at(-1)!(hits)
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(async () => {
  vi.useFakeTimers()
  clearScreen()
  lost.clear()
  answers = []
  phone.store = {
    phase: 'live', team: [], routines: [], waitingDocuments: [], allFiles: [], has: () => false,
    found: (hits: { conversationId: string }[]) => foundWithout(hits, (id) => lost.has(id)),
    request: () => new Promise((done) => answers.push(done)),
    wikiSearch: async () => [],
  }
  shown()
  await vi.advanceTimersByTimeAsync(280)
})
afterEach(() => vi.useRealTimers())

test('finds the files of the conversations by name, and says where each is', () => {
  const file = (more: object): Artifact => new Artifact({ id: 'f', conversationId: 'd', name: 'words.png', ...more })
  phone.store.allFiles = [file({ title: 'words.png' }), file({ id: 'g', title: 'The words', name: 'plan.pdf' }), file({ id: 'h', conversationId: null }), file({ id: 'i', name: 'else.pdf' })]
  phone.store.conversation = (id: string) => ({ id })
  phone.store.title = ({ id }: { id: string }) => `in ${id}`
  expect(shown()).toEqual(['words.png', 'in d', 'The words', 'plan.pdf', 'words.png', 'words.png'])
})

describe('an open search, as a conversation goes', () => {
  test('shows its words no more, and those of the others stay', async () => {
    await answered(hit('c1', 'c'), hit('d1', 'd'))
    expect(shown()).toEqual(['c · Ana', 'words of c1', 'd · Ana', 'words of d1'])
    lost.add('c')
    expect(shown()).toEqual(['d · Ana', 'words of d1'])
    lost.add('d')
    expect(shown()).toEqual(['Nenhum outro resultado.'])
  })

  test('shows nothing of it that comes after it went either', async () => {
    lost.add('c')
    await answered(hit('c1', 'c'), hit('d1', 'd'))
    expect(shown()).toEqual(['d · Ana', 'words of d1'])
  })
})
