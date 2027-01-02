// The board's to-dos on PostgreSQL (components/Board.tsx): the page offers only what the server answers. Writing,
// editing and removing a to-do work with or without agents; Start shows only while the server takes startTask, there
// is an agent and agents answer there; a to-do goes to its agent's DM or to a channel the agent is in, never one set
// aside or between two people, and a destination the person lost shows as unavailable, never as the DM; one start per to-do
// at a time, its error said once and never sent again; a start opens the DM only if the person is still on the board;
// and an edited to-do whose words couldn't be saved stays open with them, also when a to-do is started from its card.
// Made-up agents and to-dos.
import { parseHTML } from 'linkedom'
import { act, useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Method } from '../src/shared/rpc'
import type { Agent, Task } from '../src/shared/types'
import type { State, View } from '../src/renderer/src/store'
import { keyboardOf } from './helpers/keyboard'

const h = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const box = { state: undefined as unknown, version: 0 }
  return {
    box,
    listeners,
    change: (f: (s: never) => unknown): void => {
      box.state = f(box.state as never)
      box.version++
      listeners.forEach((l) => l())
    }
  }
})
const state = (): State => h.box.state as State
const setState = (f: (s: State) => State): void => h.change(f as never)

// The server, as the page sees it: the person's to-dos, and what each method answers.
const calls: { method: string; params: unknown }[] = []
const toasts: string[] = []
let list: Task[] = []
let refuseSave: string | undefined
// A server from before a change could leave the title of a to-do out.
let isOlder = false
let onSave: (() => Promise<void>) | undefined
let onStart: (() => Promise<{ conversationId: string }>) | undefined
const told = (): void => setState((s) => ({ ...s, tasks: [...list] }))
const rpc = async (method: string, params: unknown): Promise<unknown> => {
  calls.push({ method, params })
  if (method === 'tasks') return [...list]
  if (method === 'saveTask') {
    await onSave?.()
    if (refuseSave) throw new Error(refuseSave)
    const input = (params as { task: Partial<Task> }).task
    const was = input.id ? list.find((t) => t.id === input.id) : undefined
    if (input.title === undefined && (isOlder || input.id === undefined)) {
      throw new Error("That request isn't valid.")
    }
    const saved: Task = { title: '', ...(was ?? { owner: 'ana', createdAt: 1, position: -list.length }), ...input, id: was?.id ?? `t${list.length + 1}` }
    list = was ? list.map((t) => (t.id === saved.id ? saved : t)) : [saved, ...list]
    queueMicrotask(told)
    return saved
  }
  if (method === 'removeTask') {
    list = list.filter((t) => t.id !== (params as { id: string }).id)
    queueMicrotask(told)
    return undefined
  }
  if (method === 'startTask') return onStart ? onStart() : { conversationId: 'dm-desk' }
  return undefined
}
vi.mock('../src/renderer/src/rpc', async (original) => ({ ...(await original<typeof import('../src/renderer/src/rpc')>()), call: (m: string, p: unknown) => rpc(m, p) }))
vi.mock('../src/renderer/src/store', async (original) => {
  const real = await original<typeof import('../src/renderer/src/store')>()
  const subscribe = (l: () => void): (() => void) => {
    h.listeners.add(l)
    return () => void h.listeners.delete(l)
  }
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T => {
      useSyncExternalStore(subscribe, () => h.box.version)
      return select(h.box.state as State)
    },
    getState: () => h.box.state as State,
    navigate: (view: View) => h.change((s: State) => ({ ...s, view }) as never),
    toast: (t: string) => void toasts.push(t),
    loadTasks: async () => {
      const tasks = (await rpc('tasks', undefined)) as Task[]
      h.change((s: State) => ({ ...s, tasks }) as never)
    },
    useWholeSteps: () => ({ failed: false, retry: () => undefined })
  }
})
// The shared pieces the board draws with: not what this file checks.
vi.mock('../src/renderer/src/components/Conversation', () => ({ ApprovalCard: () => null, QuestionCard: () => null, ReplyText: () => null, StepsLoading: () => null }))
vi.mock('../src/renderer/src/components/Panel', () => ({ ArtifactCard: () => null }))
vi.mock('../src/renderer/src/components/DelegationActions', () => ({ DelegationActions: () => null }))
vi.mock('../src/renderer/src/components/docs/DocBoardLine', () => ({ DocBoardLine: () => null }))
vi.mock('../src/renderer/src/components/ui', () => ({ ago: () => 'agora', tokens: (n: number) => String(n), AgentAvatar: ({ agent }: { agent: { name: string } }): ReactNode => <i data-face={agent.name} /> }))

const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
const rect = () => ({ top: 100, bottom: 136, left: 100, right: 300, width: 200, height: 36, x: 100, y: 100, toJSON: () => ({}) })
Object.assign(window.HTMLElement.prototype, { getBoundingClientRect: rect, animate: () => ({ onfinish: null, cancel: () => undefined }), scrollIntoView: () => undefined })
Object.assign(globalThis, {
  window,
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: () => ({ transform: 'none' }),
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener: window.addEventListener.bind(window),
  removeEventListener: window.removeEventListener.bind(window)
})
for (const proto of [window.HTMLInputElement.prototype, window.HTMLTextAreaElement.prototype] as unknown as { attachEvent?: () => void; detachEvent?: () => void }[]) {
  proto.attachEvent ??= () => {}
  proto.detachEvent ??= () => {}
}
const { active, focus, press } = keyboardOf({ document, window })
// linkedom leaves the focus where it is, and knows of nothing selected in a field.
Object.assign(window.HTMLElement.prototype, { blur: () => { document.body.focus() }, setSelectionRange: vi.fn<() => void>() })
Object.assign(window, { getSelection: () => ({ rangeCount: 0 }) })
const real = await vi.importActual<typeof import('../src/renderer/src/store')>('../src/renderer/src/store')
const { createRoot } = await import('react-dom/client')
const { setServed } = await import('../src/renderer/src/served')
const { setAgentAccess, agentNews } = await import('../src/renderer/src/postgres-agents')
const { BoardPage } = await import('../src/renderer/src/components/Board')
const { L } = await import('../src/shared/lang')

const desk = { id: 'a1', name: 'Desk', handle: 'desk', role: 'Suporte', color: 'sky', instructions: '', modelId: '', effort: 'low', limit: 0, used: 0, grants: {}, memory: 'read', computer: false, archived: false } as Agent
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, owner: 'ana', title: `Tarefa ${id}`, createdAt: 1, position: 0, ...extra }) as Task
const BOARD: Method[] = ['snapshot', 'sendMessage', 'tasks', 'saveTask', 'removeTask']

const flush = (): Promise<void> => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const click = (b: Element): Promise<void> => act(async () => void b.dispatchEvent(new window.Event('click', { bubbles: true })))
const buttons = (text: string): HTMLButtonElement[] => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement[]
const startButtons = (): HTMLButtonElement[] => buttons(L('ui.board.start'))
// Who does each request of what waits on the person.
const agentOf = (id: string): string => (id === 'lamp' ? 'a2' : 'a1')
const waitingCards = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-col=you] [data-card]')]
const card = (id: string): HTMLElement => document.querySelector(`[data-card="t:${id}"]`) as HTMLElement
const panel = (): HTMLElement | null => document.querySelector('aside.bd-side')
const type = async (field: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> => {
  // React reads a field without a type as no text field (linkedom has no default type): a text one, as a browser has.
  if (field.tagName === 'INPUT' && !field.getAttribute('type')) field.setAttribute('type', 'text')
  // The field's own setter (under React's tracker), wherever on its prototypes it is.
  let setter: ((v: string) => void) | undefined
  for (let p = Object.getPrototypeOf(field) as object | null; p && !setter; p = Object.getPrototypeOf(p) as object | null) setter = Object.getOwnPropertyDescriptor(p, 'value')?.set
  await act(async () => void field.dispatchEvent(new window.Event('focusin', { bubbles: true })))
  await act(async () => {
    if (setter) setter.call(field, text)
    else field.value = text
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  // Without linkedom's input event, React's own fallback notices the new value on the next key: a key let go.
  await act(async () => void field.dispatchEvent(Object.assign(new window.Event('keyup', { bubbles: true }), { key: 'o' })))
}
const enter = (field: HTMLElement): Promise<void> =>
  act(async () => {
    const e = new window.Event('keydown', { bubbles: true, cancelable: true })
    Object.assign(e, { key: 'Enter', isComposing: false })
    field.dispatchEvent(e)
    await new Promise((r) => setTimeout(r, 0))
  })
const pause = async (paused: boolean): Promise<void> => {
  await act(async () => {
    setState((s) => ({ ...s, settings: { ...s.settings, paused } }))
    await Promise.resolve()
  })
}
const of = (method: string): unknown[] => calls.filter((c) => c.method === method).map((c) => c.params)

const startOpen = async (): Promise<void> => {
  await click(card('t1').querySelector('.bd-go')!)
}
// The answers to the saves on their way, once the test lets them come.
const heldSave = (): (() => Promise<void>) => {
  let waiting: (() => void)[] = []
  onSave = async () => {
    await new Promise<void>((resolve) => {
      waiting.push(resolve)
    })
  }
  return async () => {
    const come = waiting
    waiting = []
    await act(async () => {
      for (const go of come) {
        go()
      }
    })
    await flush()
  }
}

// The fields of the open to-do, and what they say.
const titleField = (): HTMLInputElement => panel()!.querySelector<HTMLInputElement>('input.title-in')!
const notesField = (): HTMLTextAreaElement => panel()!.querySelector('textarea')!
const shows = (): string[] => [titleField().value, notesField().value]
// The to-dos change on another device, and the list that says so didn't come here yet.
const unheard = (words: Partial<Task>): void => {
  list = list.map((t) => ({ ...t, ...words }))
}
// They change there, and it came.
const elsewhere = async (words: Partial<Task>): Promise<void> => {
  await act(async () => {
    unheard(words)
    told()
  })
}
const leaveField = async (field: HTMLElement): Promise<void> => {
  await act(async () => {
    field.dispatchEvent(new window.Event('focusout', { bubbles: true }))
  })
  await flush()
}
// The fields of the board itself.
const newTask = (): HTMLInputElement => document.querySelector<HTMLInputElement>('.bd-add input')!
const searchField = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input[type=search]')!
// Who the list of @ offers, and who is marked in it.
const offered = (): (string | undefined)[] => [...document.querySelectorAll<HTMLElement>('.bd-mention [data-face]')].map((face) => face.dataset.face)
const markedOne = (): string | undefined => document.querySelector<HTMLElement>('.bd-mention [aria-selected=true] [data-face]')?.dataset.face
const writeIn = async (field: HTMLInputElement | HTMLTextAreaElement, words: string): Promise<void> => {
  await focus(field)
  await type(field, words)
}
// What asks who does a to-do.
const question = (): Element | null => document.querySelector('.bd-pop')
const close = async (): Promise<void> => {
  await press('Escape')
  await flush()
}

describe('the board on PostgreSQL', () => {
  let root: ReturnType<typeof createRoot>
  const open = async (opts: { methods?: Method[]; agents?: Agent[]; service?: 'available' | 'unavailable'; tasks?: Task[]; view?: View; conversations?: unknown[] } = {}): Promise<void> => {
    setServed({ postgres: { methods: opts.methods ?? [...BOARD, 'startTask'], ...(isOlder ? {} : { keepsTaskTitle: true }) } })
    setAgentAccess({ service: opts.service ?? 'available', manage: false })
    list = opts.tasks ?? []
    const base = real.getState()
    h.box.state = {
      ...base,
      you: 'ana',
      agents: opts.agents ?? [desk],
      conversations: opts.conversations ?? [{ id: 'dm-desk', kind: 'dm', name: 'Desk', members: ['ana', 'a1'] }, { id: 'c-geral', kind: 'channel', name: 'geral', members: ['ana', 'a1'] }],
      messages: {},
      delegations: [],
      routines: [],
      tasks: undefined,
      view: opts.view ?? { kind: 'board' }
    } as unknown as State
    await act(async () => root.render(<BoardPage />))
    await flush()
  }
  beforeEach(() => {
    calls.length = 0
    toasts.length = 0
    refuseSave = undefined
    isOlder = false
    onSave = undefined
    onStart = undefined
    root = createRoot(document.getElementById('root')!)
  })
  afterEach(() => {
    act(() => root.unmount())
    setServed({})
    setAgentAccess(undefined)
  })

  it('writes, edits and removes a to-do with no agents, and offers no start', async () => {
    await open({ agents: [], service: 'unavailable' })
    const add = document.querySelector('.bd-add input') as HTMLInputElement
    expect(add).not.toBeNull()
    await type(add, 'revisar o contrato')
    await enter(add)
    await flush()
    expect(of('saveTask')).toEqual([{ clientId: expect.any(String) as unknown, task: { title: 'Revisar o contrato' } }])
    expect(card('t1')?.textContent).toContain('Revisar o contrato')
    expect(startButtons()).toHaveLength(0)
    await focus(card('t1'))
    await press('s')
    await click(card('t1'))
    expect(panel()).not.toBeNull()
    // No agent yet: its DM, or any channel.
    expect([...panel()!.querySelectorAll('select option')].map((o) => o.getAttribute('value'))).toEqual(['', 'c-geral'])
    expect(panel()!.textContent).toContain(L('ui.postgresAgents.serviceOffMention'))
    expect(startButtons()).toHaveLength(0)
    await click(buttons(L('ui.board.delete'))[0]!)
    await flush()
    expect(of('removeTask')).toEqual([{ id: 't1' }])
    expect(card('t1')).toBeNull()
    expect(of('startTask')).toEqual([])
  })

  it('offers no start where the server lacks startTask, or while agents do not answer', async () => {
    await open({ methods: BOARD, tasks: [task('t1', { agentId: 'a1' })] })
    expect(card('t1')).not.toBeNull()
    expect(startButtons()).toHaveLength(0)
    act(() => root.unmount())
    root = createRoot(document.getElementById('root')!)
    await open({ service: 'unavailable', tasks: [task('t1', { agentId: 'a1' })] })
    expect(startButtons()).toHaveLength(0)
    await click(card('t1'))
    await press('Escape')
    await press('s')
    expect(of('startTask')).toEqual([])
  })

  it('offers no start while agents are paused, and again once they work', async () => {
    await open({ tasks: [task('t1', { agentId: 'a1' })] })
    await pause(true)
    expect(startButtons()).toHaveLength(0)
    await click(card('t1'))
    expect(panel()!.textContent).toContain(L('ui.postgresAgents.paused'))
    await pause(false)
    expect(startButtons()).not.toHaveLength(0)
    expect(panel()!.textContent).not.toContain(L('ui.postgresAgents.paused'))
  })

  it('counts a private reply as work before there is an answer and releases the agent on cancellation', async () => {
    await open({})
    const now = Date.now()
    const reply = { id: 'r', requestId: 'ask', agentId: 'a1', conversationId: 'dm-desk', createdAt: now }
    await act(async () => {
      setState((s) => ({ ...s, messages: { 'dm-desk': [{ id: 'ask', conversationId: 'dm-desk', text: 'Review this', author: { kind: 'person', id: 'ana' }, at: now }] } }))
      agentNews({ type: 'agent_replies', conversationId: 'dm-desk', replies: [{ ...reply, status: 'running' }] })
    })
    expect(document.querySelector('[data-col=doing] .bd-card')?.textContent).toContain('Review this')
    expect(document.querySelector('.bd-now b')?.textContent).toBe('1')
    await act(async () => {
      agentNews({ type: 'agent_replies', conversationId: 'dm-desk', replies: [{ ...reply, status: 'cancelled' }] })
    })
    expect(document.querySelector('.bd-now b')?.textContent).toBe('0')
  })

  it('takes a pending tool decision to the DM where it can be reviewed', async () => {
    await open({ methods: [...BOARD, 'decideApproval'] })
    const now = Date.now()
    await act(async () => {
      setState((s) => ({ ...s, messages: { 'dm-desk': [{ id: 'ask', conversationId: 'dm-desk', text: 'Review this', author: { kind: 'person', id: 'ana' }, at: now }] } }))
      agentNews({ type: 'agent_replies', conversationId: 'dm-desk', replies: [{
        id: 'r', requestId: 'ask', agentId: 'a1', conversationId: 'dm-desk', createdAt: now, status: 'done',
        proposal: { id: 'p', tool: 'create_channel', channelName: 'notes', status: 'pending', state: 'pending', createdAt: now, expiresAt: now + 60000 }
      }] })
    })
    expect(document.querySelector('[data-col=you] .bd-card')?.textContent).toContain(L('ui.board.wantsApproval'))
    await click(buttons(L('ui.board.openInTheConversation'))[0]!)
    expect(state().view).toEqual({ kind: 'conversation', id: 'dm-desk' })
    expect(of('decideApproval')).toEqual([])
  })

  it('starts a to-do once, and opens its DM when the answer comes if the person is still on the board', async () => {
    let answer!: (v: { conversationId: string }) => void
    onStart = () => new Promise((r) => (answer = r))
    await open({ tasks: [task('t1', { agentId: 'a1' })] })
    // The key on the focused card, twice, then the button: one start on its way.
    await press('ArrowDown')
    await press('s')
    await press('s')
    await click(startButtons()[0]!)
    expect(of('startTask')).toEqual([{ id: 't1' }])
    expect(startButtons()[0]!.getAttribute('aria-disabled')).toBe('true')
    // Nor does a click on its letter open the card.
    await click(startButtons()[0]!.querySelector('kbd')!)
    expect(panel()).toBeNull()
    await act(async () => answer({ conversationId: 'dm-desk' }))
    await flush()
    expect(state().view).toEqual({ kind: 'conversation', id: 'dm-desk' })
    expect(toasts).toEqual([L('ui.board.agentStarted', { name: 'Desk', hasName: true })])
  })

  it('does not take the person away when they left the board before the answer', async () => {
    let answer!: (v: { conversationId: string }) => void
    onStart = () => new Promise((r) => (answer = r))
    await open({ tasks: [task('t1', { agentId: 'a1' })] })
    await click(startButtons()[0]!)
    setState((s) => ({ ...s, view: { kind: 'conversation', id: 'c-geral' } }))
    await act(async () => answer({ conversationId: 'dm-desk' }))
    await flush()
    expect(state().view).toEqual({ kind: 'conversation', id: 'c-geral' })
  })

  it('asks who does a to-do without an agent, gives it to them and starts it', async () => {
    await open({ tasks: [task('t1')] })
    await click(startButtons()[0]!)
    const pick = [...document.querySelectorAll('.bd-pop button')].find((b) => b.textContent?.includes('Desk'))
    expect(pick).toBeDefined()
    expect(panel()).toBeNull()
    await click(pick!)
    await flush()
    expect(of('saveTask')).toEqual([{ task: { id: 't1', agentId: 'a1' } }])
    expect(of('startTask')).toEqual([{ id: 't1' }])
  })

  it('says why a start failed, once, and never tries again by itself', async () => {
    onStart = async () => {
      throw new Error('Os agentes não respondem neste servidor agora.')
    }
    await open({ tasks: [task('t1', { agentId: 'a1' })] })
    await click(startButtons()[0]!)
    await flush()
    await flush()
    expect(of('startTask')).toHaveLength(1)
    expect(toasts).toEqual(['Os agentes não respondem neste servidor agora.'])
    expect(state().view).toEqual({ kind: 'board' })
    expect(card('t1')).not.toBeNull()
    expect(panel()).toBeNull()
    expect(startButtons()[0]!.getAttribute('aria-disabled')).toBeNull()
  })

  it('keeps an edited to-do open with its words when they could not be saved', async () => {
    await open({ tasks: [task('t1', { agentId: 'a1' })] })
    await click(card('t1'))
    const title = panel()!.querySelector('input.title-in') as HTMLInputElement
    await type(title, 'Título novo')
    refuseSave = 'Não consegui salvar a tarefa.'
    await click(panel()!.querySelector(`button[aria-label="${L('ui.board.close')}"]`)!)
    await flush()
    expect(panel()).not.toBeNull()
    expect((panel()!.querySelector('input.title-in') as HTMLInputElement).value).toBe('Título novo')
    await press('Escape')
    await flush()
    expect(panel()).not.toBeNull()
    // Start doesn't go without the words either.
    await click(panel()!.querySelector('.bd-side-foot .bd-btn.ink')!)
    await flush()
    expect(of('startTask')).toEqual([])
    refuseSave = undefined
    calls.length = 0
    await press('Escape')
    await flush()
    expect(panel()).toBeNull()
    expect(of('saveTask')).toEqual([{ task: { id: 't1', title: 'Título novo' } }])
    expect(card('t1')?.textContent).toContain('Título novo')
  })

  const write = async (words: string): Promise<void> => {
    await open({ tasks: [task('t1', { agentId: 'a1' })] })
    await click(card('t1'))
    await type(panel()!.querySelector<HTMLInputElement>('input.title-in')!, words)
  }

  describe('a start from its card, of the to-do that is open', () => {
    it('waits for the words to be saved, and is one however often it is asked for meanwhile', async () => {
      const saved = heldSave()
      await write('Título novo')
      await startOpen()
      await startOpen()
      await click(panel()!.querySelector('.bd-side-foot .bd-btn.ink')!)
      await flush()
      expect(of('startTask')).toStrictEqual([])
      expect(card('t1').querySelector('.bd-go')!.getAttribute('aria-disabled')).toBe('true')
      await saved()
      expect(calls.filter((c) => c.method !== 'tasks')).toStrictEqual([
        { method: 'saveTask', params: { task: { id: 't1', title: 'Título novo' } } },
        { method: 'startTask', params: { id: 't1' } }
      ])
      expect(state().view).toStrictEqual({ kind: 'conversation', id: 'dm-desk' })
    })

    it('goes on, without calling them back, when the person left the board meanwhile', async () => {
      const saved = heldSave()
      await write('Título novo')
      await startOpen()
      setState((s) => ({ ...s, view: { kind: 'conversation', id: 'c-geral' } }))
      await saved()
      expect(of('startTask')).toStrictEqual([{ id: 't1' }])
      expect(state().view).toStrictEqual({ kind: 'conversation', id: 'c-geral' })
    })

    it('is none when someone deleted the to-do meanwhile', async () => {
      const saved = heldSave()
      await write('Título novo')
      await startOpen()
      list = []
      refuseSave = 'That to-do is gone.'
      await act(async () => {
        told()
      })
      await saved()
      expect(of('startTask')).toStrictEqual([])
      expect(toasts).toStrictEqual(['That to-do is gone.'])
      expect(panel()).toBeNull()
      expect(state().view).toStrictEqual({ kind: 'board' })
    })

    it('saves the details alone when the new title is empty', async () => {
      await write(' ')
      await type(panel()!.querySelector('textarea')!, 'Só o térreo.')
      await startOpen()
      await flush()
      expect(calls.filter((c) => c.method !== 'tasks')).toStrictEqual([
        { method: 'saveTask', params: { task: { id: 't1', notes: 'Só o térreo.' } } },
        { method: 'startTask', params: { id: 't1' } }
      ])
    })

    it('takes the words that went back to what they were while others were being saved', async () => {
      const saved = heldSave()
      await write('Título novo')
      const title = panel()!.querySelector<HTMLInputElement>('input.title-in')!
      await act(async () => {
        title.dispatchEvent(new window.Event('focusout', { bubbles: true }))
      })
      await type(title, 'Tarefa t1')
      await startOpen()
      expect(of('startTask')).toStrictEqual([])
      // One goes at a time: the second once the first is answered.
      expect(of('saveTask')).toHaveLength(1)
      await saved()
      expect(of('startTask')).toStrictEqual([])
      await saved()
      expect(of('saveTask')).toStrictEqual(['Título novo', 'Tarefa t1'].map((words) => ({ task: { id: 't1', title: words } })))
      expect(of('startTask')).toStrictEqual([{ id: 't1' }])
      expect(list[0]?.title).toBe('Tarefa t1')
    })

    it('keeps the title that is being saved when it is emptied meanwhile', async () => {
      const saved = heldSave()
      await write('Título novo')
      const title = panel()!.querySelector<HTMLInputElement>('input.title-in')!
      await act(async () => {
        title.dispatchEvent(new window.Event('focusout', { bubbles: true }))
      })
      await type(title, ' ')
      await startOpen()
      await saved()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', title: 'Título novo' } }])
      expect(of('startTask')).toStrictEqual([{ id: 't1' }])
    })

    it('keeps the title it got on another device when who does it is picked', async () => {
      await open({ tasks: [task('t1')] })
      await click(card('t1'))
      await act(async () => {
        list = [task('t1', { title: 'De outro aparelho' })]
        told()
      })
      await startOpen()
      await click(document.querySelector('.bd-pop button')!)
      await flush()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', agentId: 'a1' } }])
      expect(list[0]?.title).toBe('De outro aparelho')
      expect(of('startTask')).toStrictEqual([{ id: 't1' }])
    })

    it.each([['nothing new in it', 'Tarefa t1'], ['no title in it, which keeps the saved one', ' ']])('saves nothing with %s', async (_, words) => {
      await write(words)
      await startOpen()
      expect(of('saveTask')).toStrictEqual([])
      expect(of('startTask')).toStrictEqual([{ id: 't1' }])
    })
  })

  // An accent, or a letter in Japanese, Chinese or Korean: until it is done, the keys are the keyboard's. What the browser
  // itself does with them, and with the rest of an Esc held down: test/held-esc-browser.test.ts.
  describe('a key pressed while a character is being composed', () => {
    const DORA: Agent = { ...desk, id: 'a2', name: 'Dora', handle: 'dora' }
    const DINO: Agent = { ...desk, id: 'a3', name: 'Dino', handle: 'dino' }
    beforeEach(() => {
      vi.stubGlobal('requestAnimationFrame', (then: () => void) => setTimeout(then, 0))
    })
    afterEach(async () => {
      // What the list still waits for comes before the page goes.
      await flush()
      vi.unstubAllGlobals()
    })

    it.each([
      { key: 'Enter', after: { mark: undefined, words: 'regar @Desk ' } },
      { key: 'Tab', after: { mark: undefined, words: 'regar @Desk ' } },
      { key: 'ArrowDown', after: { mark: 'Dino', words: 'regar @d' } },
      { key: 'ArrowUp', after: { mark: 'Dora', words: 'regar @d' } },
      { key: 'Escape', after: { mark: undefined, words: 'regar @d' } }
    ])('leaves the list of who does it alone, and a new one does not: $key', async ({ key, after }) => {
      await open({ agents: [desk, DORA, DINO] })
      await writeIn(newTask(), 'regar @d')
      expect(offered()).toStrictEqual(['Desk', 'Dino', 'Dora'])
      await expect(press(key, { isComposing: true })).resolves.toBeFalsy()
      expect(offered()).toStrictEqual(['Desk', 'Dino', 'Dora'])
      expect([markedOne(), newTask().value, active()]).toStrictEqual(['Desk', 'regar @d', newTask()])
      await press(key)
      expect([markedOne(), newTask().value, active()]).toStrictEqual([after.mark, after.words, newTask()])
      expect(of('saveTask')).toStrictEqual([])
    })

    it('goes on through the list with an arrow held down', async () => {
      await open({ agents: [desk, DORA, DINO] })
      await writeIn(newTask(), '@d')
      await press('ArrowDown')
      await press('ArrowDown', { repeat: true })
      expect(markedOne()).toBe('Dora')
      await press('ArrowDown', { repeat: true })
      expect(markedOne()).toBe('Desk')
    })

    it('picks nobody and adds no to-do with the Enter that ended it, until another one', async () => {
      await open({ agents: [desk, DORA] })
      await writeIn(newTask(), 'regar @d')
      await press('Enter', { isComposing: true })
      await press('Enter', { repeat: true })
      expect([markedOne(), newTask().value]).toStrictEqual(['Desk', 'regar @d'])
      await writeIn(newTask(), 'regar')
      await press('Enter', { isComposing: true })
      await press('Enter', { repeat: true })
      await flush()
      expect(of('saveTask')).toStrictEqual([])
      await press('Enter')
      await flush()
      expect(of('saveTask')).toHaveLength(1)
    })

    it('leaves the person in the new to-do with Esc, until another one', async () => {
      await open()
      await writeIn(newTask(), 'regar')
      await expect(press('Escape', { isComposing: true })).resolves.toBeFalsy()
      expect(active()).toBe(newTask())
      await press('Escape')
      expect([newTask().value, active()]).toStrictEqual(['regar', document.body])
    })

    it('leaves the search as it is with Esc, until another one', async () => {
      await open()
      await writeIn(searchField(), 'regar')
      // Taken from the browser, which clears a search field with any Esc.
      await expect(press('Escape', { isComposing: true })).resolves.toBeTruthy()
      expect([searchField().value, active()]).toStrictEqual(['regar', searchField()])
      await press('Escape')
      expect([searchField().value, active()]).toStrictEqual(['', document.body])
    })

    it.each([['title', titleField], ['notes', notesField]] as const)('leaves the to-do open with Esc in its %s, until another one', async (name, field) => {
      await open({ tasks: [task('t1')] })
      await click(card('t1'))
      await writeIn(field(), 'regar')
      await expect(press('Escape', { isComposing: true })).resolves.toBeFalsy()
      await flush()
      expect([field().value, active()]).toStrictEqual(['regar', field()])
      expect(of('saveTask')).toStrictEqual([])
      await close()
      expect(panel()).toBeNull()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', [name]: 'regar' } }])
    })

    it.each(['Escape', 'Tab'])('leaves the question of who does another one open while the title is written, until another one: %s', async (key) => {
      await open({ agents: [desk, DORA], tasks: [task('t1'), task('t2')] })
      await click(card('t1'))
      await click(card('t2').querySelector('.bd-go')!)
      await flush()
      await writeIn(titleField(), 'regar')
      expect(question()).not.toBeNull()
      await expect(press(key, { isComposing: true })).resolves.toBeFalsy()
      expect(question()).not.toBeNull()
      expect([titleField().value, active()]).toStrictEqual(['regar', titleField()])
      await press(key)
      expect(question()).toBeNull()
      expect(titleField().value).toBe('regar')
    })
  })

  describe('the open to-do, when it changes on another device', () => {
    const NEWER = 'De outro aparelho'
    const NEWER_NOTES = 'Também o sótão.'
    beforeEach(async () => {
      await open({ tasks: [task('t1', { agentId: 'a1', notes: 'Só o térreo.' })] })
      await click(card('t1'))
      calls.length = 0
    })

    it('shows its new title and details, and saves nothing when it is left', async () => {
      await elsewhere({ title: NEWER, notes: NEWER_NOTES })
      expect(shows()).toStrictEqual([NEWER, NEWER_NOTES])
      await leaveField(titleField())
      await leaveField(notesField())
      await elsewhere({ notes: '' })
      expect(shows()).toStrictEqual([NEWER, ''])
      await close()
      expect(panel()).toBeNull()
      expect(of('saveTask')).toStrictEqual([])
    })

    it('keeps the new title when only its details are written here', async () => {
      await elsewhere({ title: NEWER })
      await type(notesField(), 'Só o jardim.')
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', notes: 'Só o jardim.' } }])
      expect(list[0]).toMatchObject({ title: NEWER, notes: 'Só o jardim.' })
    })

    it('keeps the new details when only its title is written here', async () => {
      await elsewhere({ notes: NEWER_NOTES })
      await type(titleField(), 'Título novo')
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', title: 'Título novo' } }])
      expect(list[0]).toMatchObject({ title: 'Título novo', notes: NEWER_NOTES })
    })

    it('keeps a new title that this page has not heard of when only its details are written here', async () => {
      unheard({ title: NEWER })
      expect(shows()[0]).toBe('Tarefa t1')
      await type(notesField(), 'Só o jardim.')
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', notes: 'Só o jardim.' } }])
      expect(list[0]).toMatchObject({ title: NEWER, notes: 'Só o jardim.' })
      expect(card('t1').textContent).toContain(NEWER)
    })

    it.each([' ', '\n'])('saves nothing over new details that this page has not heard of when only %j was added to them here', async (more) => {
      unheard({ notes: NEWER_NOTES })
      await type(notesField(), `Só o térreo.${more}`)
      await leaveField(notesField())
      await type(titleField(), 'Título novo')
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', title: 'Título novo' } }])
      expect(list[0]).toMatchObject({ title: 'Título novo', notes: NEWER_NOTES })
    })

    it('leaves what is being written in it, and that is what stays', async () => {
      await type(titleField(), 'Título n')
      await elsewhere({ title: NEWER, notes: NEWER_NOTES })
      expect(shows()).toStrictEqual(['Título n', NEWER_NOTES])
      await type(titleField(), 'Título novo')
      await elsewhere({ title: 'De novo', notes: 'De novo.' })
      expect(shows()).toStrictEqual(['Título novo', 'De novo.'])
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', title: 'Título novo' } }])
      expect(list[0]).toMatchObject({ title: 'Título novo', notes: 'De novo.' })
    })

    it('leaves what is written in it while the words before are being saved', async () => {
      const saved = heldSave()
      await type(notesField(), 'Só o jardim.')
      await leaveField(notesField())
      await type(notesField(), 'Só o jardim e o portão.')
      await saved()
      await elsewhere({ title: NEWER })
      expect(shows()).toStrictEqual([NEWER, 'Só o jardim e o portão.'])
      onSave = undefined
      await close()
      expect(of('saveTask').at(-1)).toStrictEqual({ task: { id: 't1', notes: 'Só o jardim e o portão.' } })
    })

    it('follows it again once the words written here are saved', async () => {
      await type(titleField(), 'Título novo')
      await leaveField(titleField())
      await elsewhere({ title: NEWER })
      expect(shows()).toStrictEqual([NEWER, 'Só o térreo.'])
      await type(notesField(), 'Só o jardim.')
      await close()
      expect(of('saveTask')).toStrictEqual([
        { task: { id: 't1', title: 'Título novo' } },
        { task: { id: 't1', notes: 'Só o jardim.' } }
      ])
    })

    it('takes words put back as they were for no change', async () => {
      await type(titleField(), 'Tarefa t1!')
      await elsewhere({ title: NEWER })
      await type(titleField(), 'Tarefa t1')
      await leaveField(titleField())
      expect(shows()).toStrictEqual([NEWER, 'Só o térreo.'])
      await close()
      expect(of('saveTask')).toStrictEqual([])
    })

    it('goes on following it in a field whose words were put back and that was not left', async () => {
      await type(notesField(), 'Só o térreo. E')
      await type(notesField(), 'Só o térreo.')
      await elsewhere({ title: NEWER, notes: NEWER_NOTES })
      expect(shows()).toStrictEqual([NEWER, NEWER_NOTES])
      await type(notesField(), 'Só o jardim.')
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', notes: 'Só o jardim.' } }])
    })

    it('follows it in a field with only a space or a new line more, and leaves them while that field stays the same', async () => {
      await type(titleField(), 'Tarefa t1 ')
      await type(notesField(), 'Só o térreo.\n')
      await elsewhere({ title: NEWER })
      expect(shows()).toStrictEqual([NEWER, 'Só o térreo.\n'])
      await elsewhere({ notes: NEWER_NOTES })
      expect(shows()).toStrictEqual([NEWER, NEWER_NOTES])
      await type(notesField(), `${NEWER_NOTES} E o portão.`)
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', notes: `${NEWER_NOTES} E o portão.` } }])
    })

    it('keeps the words that could not be saved, whatever it says by then', async () => {
      refuseSave = 'Não consegui salvar a tarefa.'
      await type(notesField(), 'Só o jardim.')
      await leaveField(notesField())
      await elsewhere({ title: NEWER, notes: NEWER_NOTES })
      expect(shows()).toStrictEqual([NEWER, 'Só o jardim.'])
      await close()
      expect(panel()).not.toBeNull()
      refuseSave = undefined
      await close()
      expect(panel()).toBeNull()
      expect(of('saveTask').at(-1)).toStrictEqual({ task: { id: 't1', notes: 'Só o jardim.' } })
    })

    it('saves what was written since then when the words before were refused, and says why once', async () => {
      const saved = heldSave()
      await type(titleField(), 'Título')
      await leaveField(titleField())
      await type(titleField(), 'Título novo')
      await press('Escape')
      refuseSave = 'Não consegui salvar a tarefa.'
      await saved()
      expect(panel()).not.toBeNull()
      refuseSave = undefined
      await saved()
      expect(panel()).toBeNull()
      expect(of('saveTask')).toStrictEqual(['Título', 'Título novo'].map((title) => ({ task: { id: 't1', title } })))
      expect(toasts).toStrictEqual(['Não consegui salvar a tarefa.'])
    })

    it('saves the words written in one field and then in the other, each once', async () => {
      const saved = heldSave()
      await type(titleField(), 'Título novo')
      await leaveField(titleField())
      await type(notesField(), 'Só o jardim.')
      await leaveField(notesField())
      await press('Escape')
      await saved()
      await saved()
      expect(panel()).toBeNull()
      expect(of('saveTask')).toStrictEqual([
        { task: { id: 't1', title: 'Título novo' } },
        { task: { id: 't1', notes: 'Só o jardim.' } }
      ])
    })
  })

  describe('the open to-do, on a server that asks for the title in every save', () => {
    beforeEach(async () => {
      isOlder = true
      await open({ tasks: [task('t1', { agentId: 'a1' })] })
      await click(card('t1'))
      calls.length = 0
    })

    it('has its details saved with the title it has', async () => {
      await elsewhere({ title: 'De outro aparelho' })
      await type(notesField(), 'Só o jardim.')
      await close()
      expect(of('saveTask')).toStrictEqual([{ task: { id: 't1', title: 'De outro aparelho', notes: 'Só o jardim.' } }])
      expect(list[0]).toMatchObject({ title: 'De outro aparelho', notes: 'Só o jardim.' })
      expect(toasts).toStrictEqual([])
    })

    it('takes the title it has by the time its details go, after what was on its way and did not go', async () => {
      const saved = heldSave()
      await click(panel()!.querySelector('.bd-pick button')!)
      await flush()
      await type(notesField(), 'Só o jardim.')
      await leaveField(notesField())
      expect(of('saveTask')).toHaveLength(1)
      await elsewhere({ title: 'De outro aparelho' })
      refuseSave = 'Não consegui salvar a tarefa.'
      await saved()
      refuseSave = undefined
      await saved()
      expect(of('saveTask').at(-1)).toStrictEqual({ task: { id: 't1', title: 'De outro aparelho', notes: 'Só o jardim.' } })
      expect(list[0]?.title).toBe('De outro aparelho')
    })
  })

  it('saves all that is written in the open to-do, also while it is being saved, before another that started takes the person to its DM', async () => {
    let answer!: (v: { conversationId: string }) => void
    onStart = async () => await new Promise((resolve) => { answer = resolve })
    await open({ tasks: [task('t1', { agentId: 'a1' }), task('t2', { agentId: 'a1' })] })
    await click(card('t2'))
    await startOpen()
    const title = panel()!.querySelector<HTMLInputElement>('input.title-in')!
    const saved = heldSave()
    await type(title, 'Título')
    await act(async () => {
      answer({ conversationId: 'dm-desk' })
    })
    await flush()
    await type(title, 'Título novo')
    await saved()
    expect(state().view).toStrictEqual({ kind: 'board' })
    await saved()
    expect(of('saveTask')).toStrictEqual(['Título', 'Título novo'].map((words) => ({ task: { id: 't2', title: words } })))
    expect(state().view).toStrictEqual({ kind: 'conversation', id: 'dm-desk' })
  })

  it('leaves alone who went elsewhere while what they wrote in another to-do was being saved', async () => {
    await open({ tasks: [task('t1', { agentId: 'a1' }), task('t2', { agentId: 'a1' })] })
    await click(card('t2'))
    onStart = async () => {
      await type(panel()!.querySelector<HTMLInputElement>('input.title-in')!, 'Título novo')
      return { conversationId: 'dm-desk' }
    }
    const saved = heldSave()
    await startOpen()
    await flush()
    expect(of('saveTask')).toHaveLength(1)
    setState((s) => ({ ...s, view: { kind: 'conversation', id: 'c-geral' } }))
    await saved()
    expect(state().view).toStrictEqual({ kind: 'conversation', id: 'c-geral' })
  })

  const places = (): (string | null)[] => [...panel()!.querySelectorAll('select option')].map((o) => o.getAttribute('value'))
  const choose = async (value: string): Promise<void> => {
    const select = panel()!.querySelector('select') as HTMLSelectElement
    await act(async () => {
      for (const o of select.querySelectorAll('option')) {
        if (o.getAttribute('value') === value) o.setAttribute('selected', '')
        else o.removeAttribute('selected')
      }
      select.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await flush()
  }
  const rooms = [
    { id: 'dm-desk', kind: 'dm', name: 'Desk', members: ['a1'] },
    { id: 'c-geral', kind: 'channel', name: 'geral', members: ['a1'] },
    { id: 'c-outro', kind: 'channel', name: 'outro', members: ['a2'] },
    { id: 'c-guardado', kind: 'channel', name: 'guardado', members: ['a1'], archived: true, people: [{ id: 'ana', since: 1 }] },
    { id: 'c-par', kind: 'channel', name: 'par', members: [], pair: true, people: [{ id: 'ana', since: 1 }, { id: 'bia', since: 1 }] }
  ]

  // Three requests, made in this order, the last one of another agent. `since`: when each came to wait on the person; the
  // others are at work.
  describe.each(['proposal', 'question'] as const)('the column of what waits on the person, for a %s', (kind) => {
    const REQUESTS = ['roof', 'gate', 'lamp']
    const now = Date.now()
    const at = (id: string): number => now - 60_000 + REQUESTS.indexOf(id)
    type Since = Record<string, number>
    const news = async (since: Since): Promise<void> => {
      await act(async () => {
        agentNews({ type: 'agent_replies', conversationId: 'dm-desk', replies: REQUESTS.map((id) => {
          const asked = since[id]
          const reply = { id: `r-${id}`, requestId: id, agentId: agentOf(id), conversationId: 'dm-desk', createdAt: at(id) }
          if (asked === undefined) {
            return { ...reply, status: 'running' as const }
          }
          const times = { createdAt: asked, expiresAt: asked + 3_600_000 }
          return { ...reply, status: 'done' as const, finishedAt: asked, ...(kind === 'proposal'
            ? { proposal: { id: `p-${id}`, tool: 'create_channel' as const, channelName: id, status: 'pending' as const, state: 'pending' as const, ...times } }
            : { question: { id: `p-${id}`, question: 'Which one?', choices: [], messageId: `a-${id}`, status: 'open' as const, ...times } }) }
        }) })
      })
    }
    const show = async (since: Since): Promise<void> => {
      await open({ agents: [desk, { ...desk, id: 'a2', name: 'Shed', handle: 'shed' }] })
      await act(async () => {
        setState((s) => ({ ...s, messages: { 'dm-desk': REQUESTS.map((id) => ({ id, conversationId: 'dm-desk', text: `Fix the ${id}`, author: { kind: 'person', id: 'ana' }, at: at(id) })) } }))
      })
      await news(since)
    }
    const waiting = (): string[] => waitingCards().map((c) => REQUESTS.find((id) => c.dataset.card === `reply:${id}:${agentOf(id)}`) ?? '')

    it('has the card that comes below the others, and the keyboard stays where it was', async () => {
      await show({ gate: now - 20_000 })
      const gate = waitingCards()[0]!
      await focus(gate)
      await news({ gate: now - 20_000, roof: now })
      expect(waiting()).toStrictEqual(['gate', 'roof'])
      expect(waitingCards()[0]).toBe(gate)
      expect(active()).toBe(gate)
      expect([...gate.classList]).toContain('focus')
      await press('ArrowDown')
      expect(active()).toBe(waitingCards()[1])
      // One the person only hears of now, which was asked before the others.
      await news({ gate: now - 20_000, roof: now, lamp: now - 40_000 })
      expect(waiting()).toStrictEqual(['gate', 'roof', 'lamp'])
      expect(active()).toBe(waitingCards()[1])
    })

    it.each(['the search', 'an agent picked'])('is as it was once the filter goes: %s', async (filter) => {
      await show({ gate: now - 20_000 })
      const search = document.querySelector<HTMLInputElement>('input[type=search]')!
      const mate = document.querySelector<HTMLElement>('[data-who=a1]')
      const narrow = async (on: boolean): Promise<void> => {
        await (filter === 'the search' ? type(search, on ? 'lamp' : '') : click(mate!))
      }
      await narrow(true)
      await news({ gate: now - 20_000, lamp: now - 10_000 })
      await news({ gate: now - 20_000, lamp: now - 10_000, roof: now - 40_000 })
      expect(waiting()).toStrictEqual(filter === 'the search' ? ['lamp'] : ['gate', 'roof'])
      await narrow(false)
      expect(waiting()).toStrictEqual(['gate', 'lamp', 'roof'])
    })

    it('has first the one that has waited longest, on a page that just opened', async () => {
      await show({ gate: now - 20_000, roof: now })
      expect(waiting()).toStrictEqual(['gate', 'roof'])
      await news({ gate: now - 20_000, roof: now, lamp: now - 40_000 })
      expect(waiting()).toStrictEqual(['gate', 'roof', 'lamp'])
      await act(async () => {
        root.render(null)
      })
      await act(async () => {
        root.render(<BoardPage />)
      })
      expect(waiting()).toStrictEqual(['lamp', 'gate', 'roof'])
    })

    it('has at the end the one that was answered and asks again', async () => {
      await show({ gate: now - 10_000, roof: now - 20_000 })
      expect(waiting()).toStrictEqual(['roof', 'gate'])
      await news({ gate: now - 10_000 })
      expect(waiting()).toStrictEqual(['gate'])
      await news({ gate: now - 10_000, roof: now })
      expect(waiting()).toStrictEqual(['gate', 'roof'])
    })
  })

  it.each(['c-geral', 'c-guardado', 'c-outro', 'dm-desk'])('opens completed work in %s and drops its card when the conversation disappears', async conversationId => {
    await open({ conversations: rooms })
    const now = Date.now()
    await act(async () => {
      setState((s) => ({ ...s, messages: { [conversationId]: [
        { id: 'ask', conversationId, text: 'Review this', author: { kind: 'person', id: 'ana' }, at: now },
        { id: 'answer', conversationId, text: 'Reviewed', author: { kind: 'agent', id: 'a1' }, at: now }
      ] } }))
      agentNews({ type: 'agent_replies', conversationId, replies: [{
        id: 'r', requestId: 'ask', answerId: 'answer', agentId: 'a1', conversationId, createdAt: now, finishedAt: now, status: 'done'
      }] })
    })
    const done = () => document.querySelector('[data-col=done] .bd-card')
    expect(done()?.textContent).toContain('Reviewed')
    await click(done()!)
    expect(state().view).toEqual({ kind: 'conversation', id: conversationId })
    expect(panel()).toBeNull()
    expect(buttons(L('ui.board.doItAgain'))).toHaveLength(0)

    // Even if the old messages and reply progress are still cached, the card is gone.
    await act(async () => setState((s) => ({ ...s, view: { kind: 'board' }, conversations: s.conversations.filter(c => c.id !== conversationId) })))
    expect(done()).toBeNull()
    expect(of('saveTask')).toEqual([])
    expect(of('startTask')).toEqual([])
  })

  it('sends a to-do to a channel its agent is in, never one set aside or between two people, and opens it once started', async () => {
    onStart = async () => ({ conversationId: 'c-geral' })
    await open({ conversations: rooms, tasks: [task('t1', { agentId: 'a1' })] })
    await click(card('t1'))
    expect(places()).toEqual(['', 'c-geral'])
    expect(panel()!.querySelector('select option')!.textContent).toBe(L('ui.board.dmWithName', { name: 'Desk' }))
    await choose('c-geral')
    expect(of('saveTask')).toEqual([{ task: { id: 't1', conversationId: 'c-geral' } }])
    expect(card('t1').textContent).toContain('#geral')
    await click(panel()!.querySelector('.bd-side-foot .bd-btn.ink')!)
    await flush()
    expect(of('startTask')).toEqual([{ id: 't1' }])
    expect(state().view).toEqual({ kind: 'conversation', id: 'c-geral' })
  })

  it('shows a destination the person lost as unavailable, never as the DM, and lets the server say why it does not start', async () => {
    onStart = async () => {
      throw new Error("That channel isn't available to you.")
    }
    await open({ conversations: rooms, tasks: [task('t1', { agentId: 'a1', conversationId: 'c-sumiu' }), task('t2', { agentId: 'a1', conversationId: 'c-guardado' })] })
    for (const id of ['t1', 't2']) expect(card(id).textContent).toContain(L('ui.board.channelUnavailable'))
    expect(card('t1').textContent).not.toContain('DM')
    await click(card('t1'))
    const select = panel()!.querySelector('select') as HTMLSelectElement
    expect(places()).toEqual(['', 'c-sumiu', 'c-geral'])
    const chosen = [...select.querySelectorAll('option')].find((o) => o.getAttribute('value') === 'c-sumiu')!
    expect(chosen.textContent).toBe(L('ui.board.channelUnavailable'))
    expect(chosen.hasAttribute('disabled')).toBe(true)
    // Opening it names no channel and saves nothing.
    expect(panel()!.textContent).not.toContain('sumiu')
    expect(of('saveTask')).toEqual([])
    await click(panel()!.querySelector('.bd-side-foot .bd-btn.ink')!)
    await flush()
    expect(of('startTask')).toEqual([{ id: 't1' }])
    expect(toasts).toEqual(["That channel isn't available to you."])
    expect(state().view).toEqual({ kind: 'board' })
    // Back to the DM only when the person picks it.
    await choose('')
    expect(of('saveTask')).toEqual([{ task: { id: 't1', conversationId: '' } }])
  })

  it('offers only agents in the chosen channel when a start requires an assignee', async () => {
    const lea = { ...desk, id: 'a2', name: 'Lea', handle: 'lea' } as Agent
    await open({ agents: [desk, lea], conversations: rooms, tasks: [task('t1', { conversationId: 'c-geral' })] })
    await click(startButtons()[0]!)
    const picks = [...document.querySelectorAll('.bd-pop button')]
    expect(picks).toHaveLength(1)
    expect(picks[0]?.textContent).toContain('Desk')
    expect(of('startTask')).toEqual([])
  })

  it('opens a to-do that no agent in its channel can take, and gives the keyboard back to its card', async () => {
    await open({ conversations: rooms, tasks: [task('t1', { agentId: 'a1' }), task('t2', { conversationId: 'c-sumiu' })] })
    await focus(card('t1'))
    await click(card('t1'))
    expect(panel()!.getAttribute('aria-label')).toBe('Tarefa t1')
    const begin = card('t2').querySelector('.bd-go')!
    await focus(begin)
    await click(begin)
    expect(panel()!.getAttribute('aria-label')).toBe('Tarefa t2')
    await focus(panel()!.querySelector('.title-in')!)
    await press('Escape')
    await flush()
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(card('t2'))
    expect(of('startTask')).toStrictEqual([])
  })

  it('takes a to-do out of a channel when it goes to an agent who is not there', async () => {
    const lea = { ...desk, id: 'a2', name: 'Lea', handle: 'lea' } as Agent
    await open({ agents: [desk, lea], conversations: rooms, tasks: [task('t1', { agentId: 'a1', conversationId: 'c-geral' })] })
    await click(card('t1'))
    await click(buttons('Lea')[0]!)
    await flush()
    expect(of('saveTask')).toEqual([{ task: { id: 't1', agentId: 'a2', conversationId: '' } }])
  })

  it.each(['c-sumiu', 'c-guardado'])('keeps unavailable destination %s on reassignment until the person chooses the DM', async conversationId => {
    const lea = { ...desk, id: 'a2', name: 'Lea', handle: 'lea' } as Agent
    await open({ agents: [desk, lea], conversations: rooms, tasks: [task('t1', { agentId: 'a1', conversationId })] })
    await click(card('t1'))
    await click(buttons('Lea')[0]!)
    await flush()
    expect(of('saveTask')).toEqual([{ task: { id: 't1', agentId: 'a2' } }])
    expect(card('t1').textContent).toContain(L('ui.board.channelUnavailable'))
    expect(places()).toContain(conversationId)
    await choose('')
    expect(of('saveTask').at(-1)).toEqual({ task: { id: 't1', conversationId: '' } })
    expect(card('t1').textContent).not.toContain(L('ui.board.channelUnavailable'))
  })

  it('preserves the SQLite board’s reassignment to a DM for a missing channel', async () => {
    const lea = { ...desk, id: 'a2', name: 'Lea', handle: 'lea' } as Agent
    await open({ agents: [desk, lea], conversations: rooms, tasks: [task('t1', { agentId: 'a1', conversationId: 'c-sumiu' })] })
    setServed({})
    await click(card('t1'))
    await click(buttons('Lea')[0]!)
    await flush()
    expect(of('saveTask')).toEqual([{ task: { id: 't1', agentId: 'a2', conversationId: '' } }])
  })
})
