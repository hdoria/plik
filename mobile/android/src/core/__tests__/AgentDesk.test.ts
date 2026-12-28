import { beforeEach, expect, test } from 'vitest'
import { AgentDesk } from '../AgentDesk'
import { creation, newAgent } from '../AgentForm'
import { ReceiptServer } from './receipts'

const asked = creation({ ...newAgent, name: 'Ana', instructions: 'Escreva.' }, false)
let server: ReceiptServer
let desk: AgentDesk
beforeEach(() => {
  server = new ReceiptServer()
  desk = new AgentDesk(async (params) => ((await server.request('createAgent', params)) as { id: string }).id)
})
const loses = async () => {
  server.next = ['lost']
  await expect(desk.make(asked, false)).rejects.toThrow('no answer')
}

test('an agent goes as the form has it, with an id of its own', async () => {
  expect(await desk.make(asked, false)).toBe('item-1')
  expect(await desk.make(asked, false)).toBe('item-2')
  const id = expect.stringMatching(/^[\w-]{36}$/) as string
  expect(server.calls).toEqual([['createAgent', { ...asked, clientId: id }], ['createAgent', { ...asked, clientId: id }]])
  expect(new Set(server.ids).size).toBe(2)
})

test.each(['lost', 'failed'] as const)('it is one when it is asked for again after an answer that was %s, a refusal between them included', async (fate) => {
  server.next = [fate, 'refused', 'lost']
  for (let n = 0; n < 3; n++) await expect(desk.make(asked, false)).rejects.toThrow()
  expect(await desk.make(asked, false)).toBe('item-1')
  expect(new Set(server.ids).size).toBe(1)
})

test('it is another with other content, and the first again with the form put back', async () => {
  await loses()
  expect(await desk.make({ ...asked, role: 'Redatora' }, false)).toBe('item-2')
  expect(await desk.make(asked, false)).toBe('item-1')
})

test('it is another once the first was found, or deleted', async () => {
  await loses()
  desk.found(asked)
  await loses()
  expect(new Set(server.ids).size).toBe(2)
  server.made = []
  await expect(desk.make(asked, false)).rejects.toThrow('gone')
  expect(await desk.make(asked, false)).toBe('item-3')
})

test('the first of all goes without an id: the server makes it once by itself', async () => {
  await desk.make(asked, true)
  expect(server.calls).toEqual([['createAgent', { ...asked, first: true }]])
})

test('it leaves nothing with who signed out', async () => {
  await loses()
  desk.left()
  await desk.make(asked, false)
  expect(new Set(server.ids).size).toBe(2)
})

test('asked for twice at the same time, it is one request, and both hear its id', async () => {
  expect(await Promise.all([desk.make(asked, false), desk.make(asked, false)])).toEqual(['item-1', 'item-1'])
  expect(server.calls).toHaveLength(1)
})
