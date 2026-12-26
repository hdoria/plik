import { expect, test } from 'vitest'
import { type Choice, changeAgents, isOn, noChoice, turn } from '../ChannelAgents'
import type { JSON } from '../Models'

// The same cases as in the iPhone's ChannelAgentsTests.swift.

/** What the Store throws: `offline` when no answer came. */
class No extends Error {
  constructor(why: string, readonly offline = false) { super(why) }
}

/** A server that says no to the first calls, one for each of these, and what it was asked. */
function server(...noes: Error[]) {
  const asked: JSON[] = []
  const request = async (method: string, params: Record<string, JSON>): Promise<null> => {
    asked.push({ [method]: params })
    const no = noes[asked.length - 1]
    if (no !== undefined) throw no
    return null
  }
  return { asked, request }
}
const choice: Choice = { add: ['new'], remove: ['old'] }
const only = { setChannelMembers: { id: 'c', add: ['new'], remove: ['old'] } }
/** Who is in the channel now: `later` came in after the screen opened. */
const there = () => ['old', 'stays', 'later']

test('what the person turned stays over what someone else changes, and that shows too', () => {
  const mine = turn(turn(noChoice, 'new', true, false), 'old', false, true)
  expect(mine).toEqual(choice)
  const on = (members: string[]): string[] => ['new', 'old', 'stays', 'later'].filter((id) => isOn(mine, id, members.includes(id)))
  expect(on(['old', 'stays'])).toEqual(['new', 'stays'])
  // Someone puts `later` in and takes `stays` out, then does what this person did too.
  expect(on(['old', 'later'])).toEqual(['new', 'later'])
  expect(on(['new', 'later'])).toEqual(['new', 'later'])
})

test('turned back to what it is now, there is nothing to save', () => {
  expect(turn(turn(noChoice, 'a', true, false), 'a', false, false)).toEqual(noChoice)
  expect(turn(turn(noChoice, 'a', false, true), 'a', true, true)).toEqual(noChoice)
  // Turned on here and then by someone else too: off is a change of its own.
  expect(turn(turn(noChoice, 'a', true, false), 'a', false, true)).toEqual({ add: [], remove: ['a'] })
})

test('only who comes in and who goes out is said, and nothing when nothing was turned', async () => {
  const s = server()
  await changeAgents(s, 'c', choice, there)
  await changeAgents(s, 'c', { add: ['new'], remove: [] }, there)
  await changeAgents(s, 'c', { add: [], remove: ['old'] }, there)
  await changeAgents(s, 'c', noChoice, there)
  expect(s.asked).toEqual([only, { setChannelMembers: { id: 'c', add: ['new'] } }, { setChannelMembers: { id: 'c', remove: ['old'] } }])
})

// In each language of the server.
test.each(['Pedido inválido (agentIds).', 'Invalid request (agentIds).', 'Geçersiz istek (agentIds).'])('a server from before it gets the whole list, over who is there now: %s', async (why) => {
  const s = server(new No(why))
  await changeAgents(s, 'c', choice, there)
  expect(s.asked).toEqual([only, { setChannelMembers: { id: 'c', agentIds: ['stays', 'later', 'new'] } }])
})

test('who is there is read after the no, and not before', async () => {
  let members = ['old', 'stays']
  const asked: JSON[] = []
  const request = async (_: string, params: Record<string, JSON>): Promise<null> => {
    asked.push(params)
    if (asked.length > 1) return null
    // Someone else puts `later` in while this one is on its way.
    members = ['old', 'stays', 'later']
    throw new No('Pedido inválido (agentIds).')
  }
  await changeAgents({ request }, 'c', choice, () => members)
  expect(asked[1]).toEqual({ id: 'c', agentIds: ['stays', 'later', 'new'] })
})

test.each([
  ['it may not be changed by this person', new No('Só quem criou o canal ou um administrador pode mudar isso.')],
  ['another field is wrong', new No('Pedido inválido (add).')],
  ['the network went, whatever it says', new No('Pedido inválido (agentIds).', true)],
  ['it is not known what went wrong', new Error('Pedido inválido (agentIds).')],
])('the whole list never goes when %s', async (_, no) => {
  const s = server(no)
  await expect(changeAgents(s, 'c', choice, there)).rejects.toBe(no)
  expect(s.asked).toEqual([only])
})

test('the whole list is not made up when the channel is no longer here, and its own refusal is told', async () => {
  const [old, no] = [new No('Pedido inválido (agentIds).'), new No('You may not do that.')]
  const gone = server(old)
  await expect(changeAgents(gone, 'c', choice, () => null)).rejects.toBe(old)
  expect(gone.asked).toEqual([only])
  const refuses = server(old, no)
  await expect(changeAgents(refuses, 'c', choice, there)).rejects.toBe(no)
  expect(refuses.asked).toHaveLength(2)
})
