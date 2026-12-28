import { beforeEach, expect, test } from 'vitest'
import { OwnMemoryDesk } from '../OwnMemoryDesk'
import { ReceiptServer } from './receipts'

let server: ReceiptServer
let desk: OwnMemoryDesk
beforeEach(() => {
  server = new ReceiptServer()
  desk = new OwnMemoryDesk(server)
})

test('a memory goes as it was written, for this person, with an id of its own', async () => {
  await desk.add(' Prefers short answers ')
  await desk.add('Works in the mornings')
  const id = expect.stringMatching(/^[\w-]{36}$/) as string
  expect(server.calls).toEqual([
    ['addMemory', { scope: 'me', text: ' Prefers short answers ', clientId: id }],
    ['addMemory', { scope: 'me', text: 'Works in the mornings', clientId: id }],
  ])
  expect(new Set(server.ids).size).toBe(2)
})

test.each(['lost', 'failed'] as const)('it is one when it is sent again after an answer that was %s, a refusal between them included', async (fate) => {
  server.next = [fate, 'refused', 'lost']
  for (let n = 0; n < 3; n++) await expect(desk.add('Short')).rejects.toThrow()
  await desk.add('Short')
  expect(new Set(server.ids).size).toBe(1)
  expect(server.made).toEqual(['item-1'])
})

test('it is the same with other spaces around it, and another with other words', async () => {
  server.next = ['lost', 'lost', 'lost']
  for (const text of ['Short', 'Short \n', 'Long']) await expect(desk.add(text)).rejects.toThrow()
  const [first, spaced, other] = server.ids
  expect([spaced === first, other === first]).toEqual([true, false])
})

test('it is another when it is written again on purpose', async () => {
  await desk.add('Short')
  await desk.add('Short')
  expect(server.made).toEqual(['item-1', 'item-2'])
})

test('it is not made again once it was deleted, until the person sends it once more', async () => {
  server.next = ['lost']
  await expect(desk.add('Short')).rejects.toThrow()
  server.made = []
  await expect(desk.add('Short')).rejects.toThrow('gone')
  expect(server.made).toEqual([])
  await desk.add('Short')
  expect(server.made).toEqual(['item-2'])
})

test('it is made by a server that does not know the id, which makes it again as before', async () => {
  server.knowsIds = false
  server.next = ['lost']
  await expect(desk.add('Short')).rejects.toThrow()
  await desk.add('Short')
  expect(server.made).toEqual(['item-1', 'item-2'])
})

test('it leaves nothing with who signed out, an answer still on its way included', async () => {
  server.next = ['lost', 'lost']
  await expect(desk.add('Short')).rejects.toThrow()
  desk.left()
  const late = desk.add('Short')
  desk.left()
  await expect(late).rejects.toThrow()
  await desk.add('Short')
  expect(new Set(server.ids).size).toBe(3)
})

test.each([null, 'lost'] as const)('it is one request when it is sent twice at the same time, and both hear the answer (%s)', async (fate) => {
  server.next = [fate]
  const [first, second] = await Promise.allSettled([desk.add('Short'), desk.add('Short')])
  expect([server.calls.length, second]).toEqual([1, first])
  await desk.add('Short')
  expect(server.made).toEqual(fate === 'lost' ? ['item-1'] : ['item-1', 'item-2'])
})
