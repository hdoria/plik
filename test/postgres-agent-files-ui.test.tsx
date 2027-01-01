// The composer's choice to send a message's files to an agent on PostgreSQL (src/shared/agent-files.ts): offered only
// where the message calls an agent that answers, once a picture, a PDF or a document is attached; off until the person
// ticks it, for that message and those agents alone. The server decides what goes; this checks only what the page offers and sends.
import { parseHTML } from 'linkedom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Conversation, Person } from '../src/shared/types'
import type { sendMessage, State } from '../src/renderer/src/store'
import { setServed } from '../src/renderer/src/served'
import { setAgentAccess } from '../src/renderer/src/postgres-agents'
import { draftFor } from '../src/renderer/src/composer-drafts'
import { FILES_OTHER_AGENTS } from '../src/shared/agent-files'
import type { FilesOffer } from '../src/renderer/src/files-choice'
import { L } from '../src/shared/lang'

const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
Object.assign(globalThis, { window, document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true, matchMedia: () => ({ matches: false }) })
// What the server answers here: which agents have a computer, and what a test says of a message sent through it.
const server: { asked: (() => void)[]; says?: object } = { asked: [] }
const computers: { asked: number; fails?: boolean; held?: (() => void)[]; ids: string[] } = { asked: 0, ids: [''] }
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, method }: { id: number; method: string }): void => {
    if (method === 'sendMessage') {
      server.asked.push(() => {
        port.onmessage({ data: { id, ...server.says } })
      })
      return
    }
    const known = method === 'agentsWithComputer'
    computers.asked += known ? 1 : 0
    const data = known && computers.fails !== true ? { id, result: computers.ids } : { error: 'Not here', id }
    const answers = (): void => {
      port.onmessage({ data })
    }
    if (known && computers.held) {
      computers.held.push(answers)
      return
    }
    queueMicrotask(answers)
  }
}
const joins = (): void => {
  const event = new window.Event('message')
  Object.assign(event, { data: 'core:port', ports: [port], source: window })
  window.dispatchEvent(event)
}
Object.assign(window, { tucano: { connect: joins } })
Object.assign(globalThis, { ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} } })

let fake: State
const { sent } = vi.hoisted(() => ({ sent: [] as Parameters<typeof sendMessage>[] }))
vi.mock('../src/renderer/src/store', async (original) => {
  const real = await original<typeof import('../src/renderer/src/store')>()
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T => select(fake),
    getState: () => fake,
    voiceStatus: vi.fn(() => new Promise(() => {})),
    sendMessage: async (...args: Parameters<typeof real.sendMessage>): Promise<boolean> => (sent.push(args), server.says === undefined ? true : await real.sendMessage(...args))
  }
})
const { createRoot } = await import('react-dom/client')
const { connect } = await import('../src/renderer/src/rpc')
await connect(() => {})
const { Composer } = await import('../src/renderer/src/components/Conversation')
const { filesReach, stands } = await import('../src/renderer/src/files-choice')
const { getState: stateNow } = await vi.importActual<typeof import('../src/renderer/src/store')>('../src/renderer/src/store')
const base = (await vi.importActual<typeof import('../src/renderer/src/store')>('../src/renderer/src/store')).getState()

const lia = { id: 'a1', name: 'Lia', handle: 'lia', role: '', color: 'sky', instructions: '', modelId: '', effort: 'low', limit: 1, used: 0, grants: {}, memory: 'auto', computer: false, archived: false } as Agent
const rex = { ...lia, id: 'a2', name: 'Rex', handle: 'rex' }
const away: Agent = { ...rex, archived: true }
const dm = { id: 'dm1', kind: 'dm', name: 'a1', members: ['a1'] } as unknown as Conversation
const channel = { id: 'ch1', kind: 'channel', name: 'geral', members: [] } as unknown as Conversation
const pair: Conversation = { ...channel, id: 'par', name: '', pair: true, people: [{ id: 'ana', since: 0 }, { id: 'bia', since: 0 }] }
const ana: Person = { id: 'ana', name: 'Ana', role: 'member', about: '' }
const bia: Person = { id: 'bia', name: 'Bia', role: 'member', about: '' }
const picture = { name: 'foto.png', mime: 'image/png', data: 'iVBORw0KGgo=', url: 'blob:foto' }
// Only an agent with a computer opens it.
const bundle = { name: 'notas.bin', mime: '', data: 'eA==', url: '' }
const sheet = { name: 'vendas.xlsx', mime: '', data: 'eA==', url: '' }
const pdf = { name: 'nota.pdf', mime: '', data: 'JVBERi0=', url: '' }

let root: Root
beforeEach(() => {
  fake = { ...base, ready: true, people: [ana], you: 'ana', agents: [lia, rex], conversations: [dm, channel, pair], messages: {}, settings: {} } as unknown as State
  sent.length = 0
  Object.assign(server, { asked: [], says: undefined })
  Object.assign(computers, { asked: 0, fails: false, held: undefined, ids: [] })
  setServed({ postgres: { methods: ['snapshot', 'sendMessage'] } } as never)
  setAgentAccess({ service: 'available', manage: false })
  root = createRoot(document.getElementById('root')!)
})
afterEach(async () => {
  await act(async () => root.unmount())
  for (const id of ['dm1', 'ch1', 'par']) {
    draftFor(id).setItems([])
    draftFor(id).setText('')
  }
  setServed({})
  setAgentAccess(undefined)
})

const choice = (): { checked: boolean; dispatchEvent: (e: unknown) => boolean } | null => document.querySelector('.composer__bar input[type="checkbox"]') as never
const render = async (conversationId: string, members: Agent[]): Promise<void> => {
  await act(async () => root.render(<Composer conversationId={conversationId} members={members} placeholder="Mensagem" />))
}
const tick = async (): Promise<void> => {
  const box = choice()!
  await act(async () => {
    box.checked = true
    box.dispatchEvent(new window.Event('click', { bubbles: true }))
  })
}
const type = async (text: string): Promise<void> => {
  await act(async () => {
    draftFor('ch1').setText(text)
  })
}
// Focus on the field, as someone has when they press Enter.
const onField = async (): Promise<HTMLTextAreaElement> => {
  const field = document.querySelector('textarea')!
  const proto = window.HTMLTextAreaElement.prototype as unknown as { attachEvent?: () => void; detachEvent?: () => void }
  proto.attachEvent ??= () => {}
  proto.detachEvent ??= () => {}
  await act(async () => {
    field.dispatchEvent(new window.Event('focusin', { bubbles: true }))
  })
  return field
}
const enter = (field: HTMLTextAreaElement): void => {
  const e = new window.Event('keydown', { bubbles: true, cancelable: true })
  Object.assign(e, { key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, preventDefault: () => {} })
  field.dispatchEvent(e)
}
const submit = async (id = dm.id): Promise<void> => {
  const field = await onField()
  await act(async () => {
    enter(field)
    // Enter starts the send without awaiting the attachment digest or the acknowledgement.
    await expect.poll(() => draftFor(id).read().sending).toBe(false)
  })
}
// The same, through the page's own store to the server, which answers with `server.says`.
const submitAnswered = async (): Promise<void> => {
  const field = await onField()
  await act(async () => {
    enter(field)
    await expect.poll(() => server.asked.length).toBe(1)
    server.asked.shift()?.()
    await expect.poll(() => draftFor('ch1').read().sending).toBeFalsy()
  })
}
// Why the message was refused, in the field where the option is.
const refusedHere = (): string | undefined => document.querySelector('.composer__bar .composer__refusal')?.textContent ?? undefined
// What the page last said in passing.
const told = (): string => stateNow().toasts.map(({ text }) => text).join(' ')
const shareOf = (): Parameters<typeof sendMessage>[8] => sent[0]?.[8]
// What the option is called, and what it says of itself, as a screen reader hears them.
const named = (): string | undefined => document.querySelector('.composer__bar label')?.textContent ?? undefined
const described = (): HTMLElement | null => document.querySelector(`[id="${document.querySelector('.composer__bar input[type="checkbox"]')?.getAttribute('aria-describedby')}"]`)
const spoken = (): Element | null => document.querySelector('.composer__bar .sr-only[role="status"]')
const withComputers = (ids: string[]): void => {
  setServed({ postgres: { methods: ['snapshot', 'sendMessage', 'agentsWithComputer'] } })
  computers.ids = ids
}
const showDm = async (): Promise<void> => {
  await render('dm1', [lia])
}
// Someone else turned it on or off for an agent.
const nowOn = async (ids: string[], show: () => Promise<void>): Promise<void> => {
  computers.ids = ids
  fake = { ...fake, computersRev: (fake.computersRev ?? 0) + 1 }
  await show()
}
const attachTo = async (id: string, items: Parameters<ReturnType<typeof draftFor>['setItems']>[0]): Promise<void> => {
  await act(async () => {
    draftFor(id).setItems(items)
  })
}
// Someone else archived an agent, restored one or changed its @.
const agentsNow = async (agents: Agent[]): Promise<void> => {
  fake = { ...fake, agents }
  await render('ch1', [])
}

const attachedAs = (...names: string[]) => names.map((name) => ({ name, picture: name.endsWith('.png') }))

describe('sending pictures and PDFs to an agent', () => {
  it('names the recipient and ZIP contents before a one-message choice', async () => {
    await render('dm1', [lia])
    const archive = { ...bundle, name: 'notas.ZIP' }
    await act(async () => {
      draftFor('dm1').setText('leia')
      draftFor('dm1').setItems([archive])
    })
    expect(choice()).toMatchObject({ checked: false })
    expect(named()).toContain('Lia')
    expect(described()?.hidden).toBeFalsy()
    expect(described()?.textContent).toContain(L('ui.postgresAgents.shareZipHint'))
    await tick()
    await attachTo('dm1', [archive, sheet])
    expect(choice()).toMatchObject({ checked: false })
    await tick()
    await submit()
    expect(sent[0]?.[8]).toMatchObject({ zip: true, to: ['a1'] })
    await attachTo('dm1', [archive])
    expect(choice()).toMatchObject({ checked: false })
  })

  it('is offered in an agent DM once a picture or PDF is attached, and starts off', async () => {
    await render('dm1', [lia])
    expect(choice()).toBeNull()
    await act(async () => draftFor('dm1').setItems([bundle]))
    expect(choice()).toBeNull()
    await act(async () => draftFor('dm1').setItems([bundle, pdf]))
    expect(choice()?.checked).toBe(false)
    expect(document.querySelector('.composer__bar')?.textContent).toContain('Lia')
  })

  it('asks again when an attachment changes while the option stays available', async () => {
    await render('dm1', [lia])
    await act(async () => draftFor('dm1').setItems([picture]))
    await tick()
    expect(choice()?.checked).toBe(true)
    await act(async () => draftFor('dm1').setItems([picture, pdf]))
    expect(choice()?.checked).toBe(false)
  })

  it('sends without the choice unless it was ticked, and only for that message', async () => {
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setText('o que diz?')
      draftFor('dm1').setItems([picture])
    })
    await submit()
    expect(sent).toHaveLength(1)
    expect(shareOf()).toBeUndefined()

    sent.length = 0
    await act(async () => {
      draftFor('dm1').setText('e esta?')
      draftFor('dm1').setItems([picture])
    })
    await tick()
    expect(choice()?.checked).toBe(true)
    await submit()
    expect(shareOf()).toMatchObject({ to: ['a1'] })
    expect(shareOf()?.any).toBe(false)
    // Sent: the attachments left the field, and the choice with them.
    expect(choice()).toBeNull()
    await act(async () => draftFor('dm1').setItems([picture]))
    expect(choice()?.checked).toBe(false)
  })

  it('is offered in a channel only while the message calls an agent, for the ones it calls', async () => {
    fake = { ...fake, people: [ana, bia] }
    await act(async () => {
      draftFor('ch1').setItems([picture])
    })
    await render('ch1', [lia])
    expect(choice()).toBeNull()
    await type('look, everyone')
    expect(choice()).toBeNull()
    await type('@nobody look')
    expect(choice()).toBeNull()
    await type('@lia look')
    expect(choice()?.checked).toBeFalsy()
    expect(document.querySelector('.composer__bar')?.textContent).toContain('Lia')
    await tick()
    // More words for the same agent keep it; another agent, or none, needs a new click.
    await type('@lia look at this')
    expect(choice()?.checked).toBeTruthy()
    await type('@lia @rex look at this')
    expect(choice()?.checked).toBeFalsy()
    expect(document.querySelector('.composer__bar')?.textContent).toMatch(/Lia.+Rex/u)
    await type('@lia look at this')
    expect(choice()?.checked).toBeFalsy()
    await tick()
    await type('look at this')
    expect(choice()).toBeNull()
    await type('@lia look at this')
    expect(choice()?.checked).toBeFalsy()
    await tick()
    await submit('ch1')
    expect(shareOf()).toMatchObject({ to: ['a1'] })
  })

  it('names every agent the option showed when it was ticked', async () => {
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('@lia @rex look')
    await tick()
    await submit('ch1')
    expect(shareOf()).toMatchObject({ any: false, to: ['a1', 'a2'] })
  })

  it('unticks the option when the server says the message calls another agent, and keeps the text and the files', async () => {
    server.says = { code: FILES_OTHER_AGENTS, error: 'It calls others. Choose again.' }
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('@lia look')
    await tick()
    await submitAnswered()
    expect(choice()?.checked).toBeFalsy()
    expect(draftFor('ch1').read()).toMatchObject({ items: [picture], text: '@lia look' })
    // The server's words, which invite to choose again, are by the option they are about, and nothing covers it.
    expect(refusedHere()).toBe('It calls others. Choose again.')
    expect(spoken()?.textContent).toBe('It calls others. Choose again.')
    expect(told()).not.toContain('It calls others. Choose again.')
    // Sent again as it is, the files go to nobody.
    server.says = { result: null }
    await submitAnswered()
    expect(sent).toHaveLength(2)
    expect(sent[1]?.[8]).toBeUndefined()
    expect(sent[1]?.[7]).not.toBe(sent[0]?.[7])
    expect(refusedHere()).toBeUndefined()
  })

  it.each([
    ['the option is ticked again', tick],
    ['the files change', async (): Promise<void> => {
      await attachTo('ch1', [picture, pdf])
    }]
  ])('says why it was refused until %s, also once who it calls was read again', async (_how, done) => {
    server.says = { code: FILES_OTHER_AGENTS, error: 'It calls others.' }
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('@lia look')
    await tick()
    await submitAnswered()
    await agentsNow([{ ...lia, handle: 'old' }, { ...rex, handle: 'lia' }])
    await type('@lia look here')
    expect(named()).toBe(L('ui.postgresAgents.shareFiles', { name: 'Rex' }))
    expect(choice()?.checked).toBeFalsy()
    expect(refusedHere()).toBe('It calls others.')
    await done()
    expect(refusedHere()).toBeUndefined()
    expect(spoken()?.textContent).toBe('')
  })

  it('says it in passing when the person already left that conversation, and by the option when they are back', async () => {
    server.says = { code: FILES_OTHER_AGENTS, error: 'Refused while away.' }
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('@lia look')
    await tick()
    const field = await onField()
    await act(async () => {
      enter(field)
      await expect.poll(() => server.asked.length).toBe(1)
    })
    await showDm()
    await act(async () => {
      server.asked.shift()?.()
      await expect.poll(() => draftFor('ch1').read().sending).toBeFalsy()
    })
    expect(refusedHere()).toBeUndefined()
    // Once: the server's words already say that it wasn't sent.
    expect(stateNow().toasts.at(-1)?.text).toBe('Refused while away.')
    await render('ch1', [lia])
    expect(refusedHere()).toBe('Refused while away.')
    expect(choice()?.checked).toBeFalsy()
  })

  it.each([
    ['was refused for something else', { code: 'conflict', error: 'Not now.' }],
    ['failed with no code', { error: 'Not now.' }],
    ['got no answer', { error: 'Nobody there.', transport: 504 }]
  ])('keeps the choice when the message %s', async (_how, says) => {
    server.says = says
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('@lia look')
    await tick()
    await submitAnswered()
    expect(choice()?.checked).toBeTruthy()
    expect(draftFor('ch1').read()).toMatchObject({ items: [picture], text: '@lia look' })
    // The same send, with the same choice and the same id.
    await submitAnswered()
    expect(sent[1]?.[7]).toBe(sent[0]?.[7])
  })

  it('leaves alone a choice made for something else while the message was on its way', async () => {
    server.says = { code: FILES_OTHER_AGENTS, error: 'It calls others.' }
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('@lia look')
    await tick()
    const field = await onField()
    await act(async () => {
      enter(field)
      await expect.poll(() => server.asked.length).toBe(1)
    })
    await type('@rex look')
    await tick()
    await act(async () => {
      server.asked.shift()?.()
      await expect.poll(() => draftFor('ch1').read().sending).toBeFalsy()
    })
    expect(named()).toBe(L('ui.postgresAgents.shareFiles', { name: 'Rex' }))
    expect(choice()?.checked).toBeTruthy()
  })

  it('is offered for any file when the agent has a computer to open it on, and sends it', async () => {
    setServed({ postgres: { methods: ['snapshot', 'sendMessage', 'agentsWithComputer'] } })
    computers.ids = ['a1']
    await render('dm1', [lia])
    // Nothing attached: nobody asks.
    expect(computers.asked).toBe(0)
    await act(async () => {
      draftFor('dm1').setText('soma a coluna')
      draftFor('dm1').setItems([bundle])
    })
    expect(computers.asked).toBe(1)
    expect(choice()?.checked).toBeFalsy()
    expect(document.querySelector('.composer__bar')?.textContent).toContain(L('ui.postgresAgents.shareAllFiles', { name: 'Lia' }))
    expect(described()?.hasAttribute('hidden')).toBeTruthy()
    await tick()
    // Said in full, where no pointer shows a title.
    expect(described()?.hasAttribute('hidden')).toBeFalsy()
    await submit()
    expect(shareOf()).toMatchObject({ there: ['a1'], to: ['a1'] })
    expect(shareOf()?.any).toBe(true)
  })

  it('asks again when the agent gets a computer after the choice, which said pictures and PDFs only', async () => {
    setServed({ postgres: { methods: ['snapshot', 'sendMessage', 'agentsWithComputer'] } })
    computers.ids = []
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setItems([bundle, pdf])
      draftFor('dm1').setText('look')
    })
    await tick()
    expect(document.querySelector('.composer__bar')?.textContent).toContain(L('ui.postgresAgents.shareFilesHint'))
    computers.ids = ['a1']
    fake = { ...fake, computersRev: 1 }
    await render('dm1', [lia])
    expect(choice()?.checked).toBeFalsy()
    await submit()
    expect(shareOf()).toBeFalsy()
  })

  it('takes the choice back when the agent no longer has the computer', async () => {
    setServed({ postgres: { methods: ['snapshot', 'sendMessage', 'agentsWithComputer'] } })
    computers.ids = ['a1']
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setItems([bundle, pdf])
    })
    await tick()
    expect(choice()?.checked).toBeTruthy()
    computers.ids = []
    fake = { ...fake, computersRev: 1 }
    await render('dm1', [lia])
    // The PDF alone may still go, which is another choice.
    expect(choice()?.checked).toBeFalsy()
    expect(document.querySelector('.composer__bar')?.textContent).toContain(L('ui.postgresAgents.shareFiles', { name: 'Lia' }))
  })

  it('is called by its own words, and says apart what it lets go, before it is ticked too', async () => {
    withComputers(['a1'])
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setItems([bundle])
    })
    const words = [L('ui.postgresAgents.shareAllFiles', { name: 'Lia' }), L('ui.postgresAgents.shareAllFilesHint')]
    expect([named(), described()?.textContent]).toStrictEqual(words)
    expect(described()?.closest('label')).toBeNull()
    await tick()
    expect(choice()?.checked).toBeTruthy()
    expect([named(), described()?.textContent]).toStrictEqual(words)
  })

  it('says that one agent at a time runs code only when it calls more than one with a computer', async () => {
    withComputers(['a1', 'a2'])
    await act(async () => {
      draftFor('ch1').setItems([bundle, pdf])
    })
    await render('ch1', [lia])
    await type('@lia look')
    expect(named()).toBe(L('ui.postgresAgents.shareAllFiles', { name: 'Lia' }))
    await type('@lia @rex look')
    const names = new Intl.ListFormat('pt-BR', { type: 'conjunction' }).format(['Lia', 'Rex'])
    expect(named()).toBe(L('ui.postgresAgents.shareAllFilesOneRuns', { name: names }))
    expect(described()?.textContent).toBe(L('ui.postgresAgents.shareAllFilesOneRunsHint'))
    // Pictures and PDFs go to no computer.
    await nowOn(['a1'], async () => {
      await render('ch1', [lia])
    })
    expect(named()).toBe(L('ui.postgresAgents.shareFiles', { name: names }))
  })

  it('tells a screen reader why the choice went when what the agent can open changed, and only then', async () => {
    withComputers(['a1'])
    await showDm()
    await act(async () => {
      draftFor('dm1').setItems([bundle, pdf])
    })
    // There from before it speaks, or it would say nothing.
    const region = spoken()
    expect(region?.textContent).toBe('')
    // Nothing was chosen: nothing went.
    await nowOn([], showDm)
    expect(region?.textContent).toBe('')
    await tick()
    await nowOn(['a1'], showDm)
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()).toBe(region)
    expect(region?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    // The same again: the choice doesn't come back by itself, nor does what was said go.
    await nowOn([], showDm)
    expect(choice()?.checked).toBeFalsy()
    expect(region?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    await tick()
    expect(region?.textContent).toBe('')
    // Their own change says nothing.
    await act(async () => {
      draftFor('dm1').setItems([pdf])
    })
    expect(choice()?.checked).toBeFalsy()
    expect(region?.textContent).toBe('')
  })

  it('says it also when the option goes with the choice, and stops once the files change', async () => {
    withComputers(['a1'])
    await showDm()
    await act(async () => {
      draftFor('dm1').setItems([bundle])
    })
    await tick()
    await nowOn([], showDm)
    expect(choice()).toBeNull()
    expect(spoken()?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    await act(async () => {
      draftFor('dm1').setItems([pdf])
    })
    expect(spoken()?.textContent).toBe('')
  })

  it('takes the choice back, and says so, when the list can no longer be read', async () => {
    withComputers(['a1'])
    await showDm()
    await act(async () => {
      draftFor('dm1').setItems([bundle, pdf])
    })
    await tick()
    computers.fails = true
    await nowOn(['a1'], showDm)
    expect(choice()?.checked).toBeFalsy()
    expect(named()).toBe(L('ui.postgresAgents.shareFiles', { name: 'Lia' }))
    expect(spoken()?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
  })

  it('does not come back ticked once the agents answer again', async () => {
    await showDm()
    await act(async () => {
      draftFor('dm1').setItems([picture])
    })
    await tick()
    await act(async () => {
      setAgentAccess({ service: 'unavailable', manage: false })
    })
    expect(choice()).toBeNull()
    expect(spoken()?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    await act(async () => {
      setAgentAccess({ service: 'available', manage: false })
    })
    expect(choice()?.checked).toBeFalsy()
    await submit()
    expect(shareOf()).toBeFalsy()
  })

  it('says nothing when the choice goes because the message calls someone else', async () => {
    await act(async () => {
      draftFor('ch1').setItems([picture])
    })
    await render('ch1', [lia])
    await type('@lia look')
    await tick()
    await type('@lia @rex look')
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()?.textContent).toBe('')
    await type('@lia look')
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()?.textContent).toBe('')
  })

  it.each([
    ['is archived', [lia, away]],
    ['gets another @', [lia, { ...rex, handle: 'max' }]]
  ])('says why the choice goes when an agent it calls %s and the words are the same', async (_how, agents) => {
    await attachTo('ch1', [picture])
    await render('ch1', [])
    await type('@lia @rex look')
    await tick()
    // Written after the choice, which it leaves as it was.
    await type('@lia @rex look at this')
    expect(choice()?.checked).toBeTruthy()
    expect(spoken()?.textContent).toBe('')
    await agentsNow(agents)
    expect(choice()?.checked).toBeFalsy()
    expect(named()).toBe(L('ui.postgresAgents.shareFiles', { name: 'Lia' }))
    expect(spoken()?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    await submit('ch1')
    expect(sent).toHaveLength(1)
    expect(shareOf()).toBeFalsy()
  })

  it('says it once, however much is written after', async () => {
    await attachTo('ch1', [picture])
    await render('ch1', [])
    await type('@lia @rex look')
    await tick()
    await agentsNow([lia, away])
    const said = spoken()?.firstChild
    expect(said?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    await type('@lia @rex look at')
    await type('@lia @rex look at this')
    // The other one leaves too, with nothing ticked any more.
    await agentsNow([{ ...lia, archived: true }, away])
    // The same words, never written again: a screen reader has nothing new to say.
    expect(spoken()?.firstChild).toBe(said)
    // A mention of their own ends it.
    await agentsNow([lia, away])
    expect(spoken()?.firstChild).toBe(said)
    await type('look at this')
    expect(spoken()?.textContent).toBe('')
  })

  it('says why the choice goes when an agent the message names is restored', async () => {
    fake = { ...fake, agents: [lia, away] }
    await attachTo('ch1', [picture])
    await render('ch1', [])
    await type('@lia @rex')
    await type('@lia @rex look')
    await tick()
    await agentsNow([lia, rex])
    // It was for Lia alone.
    expect(choice()?.checked).toBeFalsy()
    expect(named()).toContain('Rex')
    expect(spoken()?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
  })

  it('says it when the last agent goes and takes the option along, and not in the next conversation', async () => {
    await attachTo('dm1', [picture])
    await attachTo('ch1', [picture])
    await render('ch1', [])
    await type('@rex look')
    await tick()
    const region = spoken()
    await agentsNow([lia, away])
    expect(choice()).toBeNull()
    expect(spoken()).toBe(region)
    expect(region?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
    await showDm()
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()?.textContent).toBe('')
    await render('ch1', [])
    expect(spoken()?.textContent).toBe('')
  })

  it('says it when a channel’s one agent, called without an @, is taken out of it', async () => {
    await attachTo('ch1', [picture])
    await render('ch1', [lia])
    await type('what does it say?')
    await tick()
    await render('ch1', [])
    expect(choice()).toBeNull()
    expect(spoken()?.textContent).toBe(L('ui.postgresAgents.shareFilesCleared'))
  })

  it.each([
    ['the mention goes', '@lia look'],
    ['other words come', '@lia @rex look at this']
  ])('says nothing when %s and the agent leaves before either is drawn', async (_how, words) => {
    await attachTo('ch1', [picture])
    await render('ch1', [])
    await type('@lia @rex look')
    await tick()
    await act(async () => {
      draftFor('ch1').setText(words)
      fake = { ...fake, agents: [lia, away] }
      root.render(<Composer conversationId="ch1" members={[]} placeholder="Mensagem" />)
    })
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()?.textContent).toBe('')
  })

  it('says nothing when they open another conversation, and does not keep the choice', async () => {
    // The same files for the same agent: only the conversation is another.
    const items = [picture]
    await attachTo('dm1', items)
    await attachTo('ch1', items)
    await render('ch1', [])
    await type('@lia look')
    await tick()
    await showDm()
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()?.textContent).toBe('')
    await render('ch1', [])
    expect(choice()?.checked).toBeFalsy()
    expect(spoken()?.textContent).toBe('')
  })

  it.each([
    ['gets a computer', [], ['a1']],
    ['loses the computer', ['a1'], []]
  ])('sends without the choice when the agent %s and the screen has yet to say so', async (_how, before, after) => {
    withComputers(before)
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setText('look')
      draftFor('dm1').setItems([bundle, pdf])
    })
    await tick()
    const field = await onField()
    computers.held = []
    await nowOn(after, showDm)
    expect(computers.held).toHaveLength(1)
    // Still being asked: what the screen says holds.
    expect(choice()?.checked).toBeTruthy()
    await act(async () => {
      for (const answers of computers.held ?? []) {
        answers()
      }
      // Heard, and not drawn yet.
      await new Promise((resolve) => {
        setTimeout(resolve, 0)
      })
      expect(choice()?.checked).toBeTruthy()
      enter(field)
      await expect.poll(() => draftFor('dm1').read().sending).toBeFalsy()
    })
    expect(sent).toHaveLength(1)
    expect(shareOf()).toBeFalsy()
  })

  it('holds for those files, those agents and what the option said, and for nothing else', () => {
    const items = [pdf]
    const chosen: FilesOffer = { items, reach: 'computers', there: 'a1 a2', to: 'a1 a2' }
    expect(stands(chosen, { items, reach: 'computers', there: 'a1 a2', to: 'a1 a2' })).toBeTruthy()
    expect(stands(chosen, { ...chosen, reach: 'seen' })).toBeFalsy()
    expect(stands({ ...chosen, reach: 'seen' }, chosen)).toBeFalsy()
    expect(stands(chosen, { ...chosen, reach: 'read' })).toBeFalsy()
    expect(stands(chosen, { ...chosen, items: [pdf] })).toBeFalsy()
    expect(stands(chosen, { ...chosen, to: 'a1' })).toBeFalsy()
    // Who has a computer matters only where the others get less.
    const mixed: FilesOffer = { items, reach: 'mixed', there: 'a1', to: 'a1 a2 a3' }
    expect(stands(mixed, { ...mixed })).toBeTruthy()
    expect(stands(mixed, { ...mixed, there: 'a1 a2' })).toBeFalsy()
    expect(stands({ ...mixed, reach: 'seen' }, { ...mixed, reach: 'seen', there: 'a1 a2' })).toBeTruthy()
  })

  it('is offered for a document the server reads, says what goes, and sends it as any file', async () => {
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setText('soma a coluna')
      draftFor('dm1').setItems([sheet, bundle])
    })
    expect(choice()?.checked).toBeFalsy()
    const words = [L('ui.postgresAgents.shareAllFiles', { name: 'Lia' }), L('ui.postgresAgents.shareReadFilesHint')]
    expect([named(), described()?.textContent]).toStrictEqual(words)
    await tick()
    await submit()
    expect(shareOf()).toMatchObject({ any: true, there: [], to: ['a1'] })
  })

  it('asks again when a document joins pictures and PDFs, or the agent gets a computer', async () => {
    withComputers([])
    await render('dm1', [lia])
    await act(async () => {
      draftFor('dm1').setItems([pdf])
    })
    expect(named()).toBe(L('ui.postgresAgents.shareFiles', { name: 'Lia' }))
    await tick()
    await act(async () => {
      draftFor('dm1').setItems([pdf, sheet])
    })
    expect(choice()?.checked).toBeFalsy()
    await tick()
    expect(choice()?.checked).toBeTruthy()
    await nowOn(['a1'], async () => {
      await render('dm1', [lia])
    })
    expect(choice()?.checked).toBeFalsy()
    expect(described()?.textContent).toBe(L('ui.postgresAgents.shareAllFilesHint'))
  })

  it('says that only some of those it calls get every file on a computer', async () => {
    withComputers(['a1'])
    await act(async () => {
      draftFor('ch1').setItems([sheet, bundle])
    })
    await render('ch1', [lia])
    await type('@rex look')
    const hints = ['shareReadFilesHint', 'shareMixedFilesHint', 'shareAllFilesHint'].map((key) => L(`ui.postgresAgents.${key}`))
    expect(described()?.textContent).toBe(hints[0])
    await tick()
    await type('@lia @rex look')
    expect([choice()?.checked, described()?.textContent]).toStrictEqual([false, hints[1]])
    await tick()
    await nowOn(['a1', 'a2'], async () => {
      await render('ch1', [lia])
    })
    expect(choice()?.checked).toBeFalsy()
    await type('@lia look')
    expect(described()?.textContent).toBe(hints[2])
    await nowOn(['a2'], async () => {
      await render('ch1', [lia])
    })
    await type('@lia @rex look')
    await tick()
    await submit('ch1')
    expect(shareOf()).toMatchObject({ any: true, there: ['a2'], to: ['a1', 'a2'] })
  })

  it('knows how far what is attached would go', () => {
    expect(filesReach(attachedAs('a.bin'), 0, 1)).toBeUndefined()
    expect(filesReach(attachedAs('a.bin'), 1, 2)).toBeUndefined()
    expect(filesReach([], 1, 1)).toBeUndefined()
    expect(filesReach(attachedAs('a.bin', 'b.PDF'), 0, 1)).toBe('seen')
    expect(filesReach(attachedAs('a.bin', 'b.PDF'), 1, 2)).toBe('seen')
    expect(filesReach(attachedAs('a.png'), 0, 1)).toBe('seen')
    // A picture stays one, whatever it is called.
    expect(filesReach([{ name: 'a.txt', picture: true }], 0, 1)).toBe('seen')
    for (const name of ['a.docx', 'a.XLSX', 'a.csv', 'a.txt', 'a.md', 'a.tsv']) {
      expect(filesReach(attachedAs('b.pdf', name), 0, 1)).toBe('read')
      expect(filesReach(attachedAs('b.pdf', name), 1, 2)).toBe('mixed')
    }
    expect(filesReach(attachedAs('a.docx'), 2, 2)).toBe('computers')
  })

  it('is offered for any file in a channel only when all of those it calls have one', async () => {
    setServed({ postgres: { methods: ['snapshot', 'sendMessage', 'agentsWithComputer'] } })
    computers.ids = ['a1']
    await act(async () => {
      draftFor('ch1').setItems([bundle])
    })
    await render('ch1', [lia])
    await type('@lia look')
    expect(choice()?.checked).toBeFalsy()
    await type('@lia @rex look')
    expect(choice()).toBeNull()
  })

  // It answers only in a DM until it is released, so a channel never sends it anything.
  it('is not offered in a channel for an agent still in test', async () => {
    fake = { ...fake, agents: [lia, { ...rex, testing: true }] }
    await act(async () => {
      draftFor('ch1').setItems([picture])
    })
    await render('ch1', [lia])
    await type('@rex look')
    expect(choice()).toBeNull()
    await type('@lia @rex look')
    expect(choice()?.checked).toBeFalsy()
    expect(document.querySelector('.composer__bar')?.textContent).toContain('Lia')
    expect(document.querySelector('.composer__bar')?.textContent).not.toContain('Rex')
  })

  it('is offered without an @ where a channel’s one agent answers someone alone', async () => {
    await act(async () => {
      draftFor('ch1').setItems([picture])
      draftFor('ch1').setText('what does it say?')
    })
    await render('ch1', [lia, rex])
    expect(choice()).toBeNull()
    await render('ch1', [lia])
    expect(choice()?.checked).toBeFalsy()
    expect(document.querySelector('.composer__bar')?.textContent).toContain('Lia')
    // No words, nobody called.
    await type('')
    expect(choice()).toBeNull()
  })

  // The server calls no one with the files there, and would refuse the message (channel-routing.ts).
  it('is offered only with an @ where someone chose who answers', async () => {
    setServed({ postgres: { methods: ['snapshot', 'sendMessage', 'setChannelAnswers'] } })
    fake = { ...fake, conversations: [dm, { ...channel, members: ['a1'], answers: 'lead', lead: 'a1' }, pair] }
    await act(async () => {
      draftFor('ch1').setItems([picture])
      draftFor('ch1').setText('what does it say?')
    })
    await render('ch1', [lia])
    expect(choice()).toBeNull()
    await type('@lia what does it say?')
    expect(choice()?.checked).toBeFalsy()
    fake = { ...fake, conversations: [dm, { ...channel, members: ['a1'], answers: 'mention' }, pair] }
    await type('what does it say?')
    expect(choice()).toBeNull()
  })

  it('is not offered between two people, on SQLite, or when agents don’t answer here', async () => {
    await act(async () => {
      draftFor('par').setItems([picture])
      draftFor('par').setText('@lia look')
    })
    await render('par', [])
    expect(choice()).toBeNull()
    await act(async () => root.unmount())

    await act(async () => draftFor('dm1').setItems([picture]))
    setAgentAccess({ service: 'unavailable', manage: false })
    root = createRoot(document.getElementById('root')!)
    await render('dm1', [lia])
    expect(choice()).toBeNull()
    await act(async () => root.unmount())

    setServed({})
    setAgentAccess(undefined)
    root = createRoot(document.getElementById('root')!)
    await render('dm1', [lia])
    expect(choice()).toBeNull()
  })
})
