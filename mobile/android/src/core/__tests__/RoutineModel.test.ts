import { describe, expect, test } from 'vitest'
import catalog from '../../generated/ai-catalog.json'
import { type AiChoice, AiOptions } from '../AiOptions'
import { type JSON as Json, Message, Routine } from '../Models'
import { type RoutineModels, decodeRunModels, routineModels } from '../RoutineModel'

const account = (more: Record<string, Json> = {}): Json => ({ id: 'plan', name: 'Team plan', provider: 'openai', answers: 'everyone', mine: false, state: 'ready', ...more })
const options = (more: Record<string, Json> = {}): AiOptions =>
  AiOptions.decode({ providers: ['anthropic'], accounts: [account(), account({ id: 'other', name: 'Other plan' })], default: { provider: 'anthropic', model: 'claude-sonnet-5-6' }, routines: true, ...more })
const PLAN: AiChoice = { provider: 'openai', model: 'gpt-6-luna', account: 'plan' }
const shown = (model: string | null, { ai = PLAN, manages = true, from = options() }: { ai?: AiChoice | null; manages?: boolean; from?: AiOptions | null } = {}): RoutineModels | null =>
  routineModels(catalog, from, { ai, model, manages })
const keys = (s: RoutineModels | null): string[] | undefined => s?.entries.map((e) => e.key)

describe('the model in the form of a routine', () => {
  test("starts as its agent's, by its name, and has only what its agent answers through", () => {
    expect(shown(null)).toEqual({
      entries: [
        { key: '', name: 'GPT-6 Luna', gone: false },
        ...[['gpt-6.2-sol', 'GPT-6.2 Sol'], ['gpt-6.1-terra', 'GPT-6.1 Terra'], ['gpt-6-luna', 'GPT-6 Luna'], ['gpt-6.3-astra', 'GPT-6.3 Astra']].map(([key, name]) => ({ key, name, gone: false })),
      ],
      note: null,
    })
    expect(shown('gpt-6.1-terra')?.note).toEqual({ kind: 'own', name: '' })
  })

  test("of an agent with no choice, what answers by default, with the provider's key", () => {
    const all = shown(null, { ai: null })
    expect(all?.entries[0]?.name).toBe('Claude Sonnet 5.6')
    expect(keys(all)).toEqual(['', ...catalog.anthropic.key.map((m) => m.id)])
  })

  test("one that the agent can't use stays in sight, and says so; one newer than this app isn't said to be gone", () => {
    const gone = shown('claude-opus-5-6')
    expect(gone?.entries[1]).toEqual({ key: 'claude-opus-5-6', name: 'Claude Opus 5.6', gone: true })
    expect(gone?.note).toEqual({ kind: 'gone', name: 'Claude Opus 5.6' })
    const newer = shown('gpt-of-tomorrow')
    expect(newer?.entries[1]).toEqual({ key: 'gpt-of-tomorrow', name: 'gpt-of-tomorrow', gone: false })
    expect(newer?.note).toEqual({ kind: 'unknown', name: 'gpt-of-tomorrow' })
  })

  test.each<[string, Json[], object]>([
    ['is signed out', [account({ state: 'signed-out' })], { kind: 'signedOut', name: 'Team plan' }],
    ["is somebody else's", [account({ answers: 'owner' })], { kind: 'private', name: 'Team plan' }],
    ['answers nobody', [account({ answers: 'nobody', mine: true })], { kind: 'private', name: 'Team plan' }],
    ['is gone', [], { kind: 'notConnected', name: '' }],
  ])('says, whatever the model, that the account %s', (_, accounts, note) => {
    for (const model of [null, 'gpt-6.1-terra', 'claude-opus-5-6']) expect(shown(model, { from: options({ accounts }) })?.note).toEqual(note)
  })

  test("says nothing of this person's own account, and says when the provider's key is gone", () => {
    expect(shown(null, { from: options({ accounts: [account({ answers: 'owner', mine: true })] }) })?.note).toBeNull()
    expect(shown(null, { ai: { provider: 'openai', model: 'gpt-6-luna' } })?.note).toEqual({ kind: 'notConnected', name: '' })
  })

  test('is not there on a server from before it, before it is read, or with nothing that answers', () => {
    expect(shown(null, { from: options({ routines: false }) })).toBeNull()
    expect(shown(null, { from: null })).toBeNull()
    expect(shown(null, { ai: null, from: options({ default: null }) })).toBeNull()
  })

  test("who doesn't manage agents may only go back to the agent's", () => {
    expect(shown(null, { manages: false })).toBeNull()
    expect(shown('gpt-6.1-terra', { manages: false, from: null })).toEqual({
      entries: [{ key: '', name: '', gone: false }, { key: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', gone: false }],
      note: { kind: 'notYours', name: '' },
    })
  })
})

test('what a run used comes with its request, and nothing does while it runs or from a server from before it', () => {
  const used = (ranWith?: Json) => Message.decode({ id: 'm', author: { kind: 'routine', id: 'daily' }, text: 'Any news?', ...(ranWith !== undefined && { ranWith }) }).ranWith
  expect(used({ models: ['b', 'a'] })).toEqual({ models: ['b', 'a'], unknown: false })
  expect(used({ models: [] })).toEqual({ models: [], unknown: false })
  expect(used({ models: [], unknown: true })).toEqual({ models: [], unknown: true })
  // Of one that says which, there is no doubt.
  expect(decodeRunModels({ models: ['a', 3], unknown: true })).toEqual({ models: ['a'], unknown: false })
  const nothings: (Json | undefined)[] = [undefined, null, 'a', {}, { models: 'a' }]
  for (const nothing of nothings) expect(used(nothing)).toBeNull()
})

test("a routine has the model the server tells, and its agent's when it tells none", () => {
  expect(Routine.decode({ id: 'r', model: 'a' }).model).toBe('a')
  expect(Routine.decode({ id: 'r' }).model).toBeNull()
})
