// The web app, with the real store and an in-process PostgreSQL RPC stand-in.
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, test, vi } from 'vitest'
import { toAgent } from '../src/shared/agents'
import { L, setLang } from '../src/shared/lang'
import type { CoreEvent, Method } from '../src/shared/rpc'
import type { Role, Skill, SkillVersion } from '../src/shared/types'
import { isRecord } from '../src/core/ai/service'
import { FailedError, NoAnswer, Refused } from '../src/renderer/src/rpc-errors'
import { answerQuestion, confirmDialog, questionNow } from '../src/renderer/src/confirm'
import { setServed } from '../src/renderer/src/served'
import type { PendingSkillImports } from '../src/renderer/src/skill-batch'

const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
Object.assign(globalThis, {
  window, document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true,
  location: { hash: '#/skills', pathname: '/', search: '' }, history: { replaceState() {} },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }
})
let coreDown: () => void
Object.assign(window, { __TUCANO_WEB__: true, tucano: {
  onNavigate() {}, viewing() {}, onCoreDown(listener: () => void) { coreDown = listener }
} })
Object.assign(document, { oninput: null })
vi.mock('open-bot-avatar/dom', () => ({ mountAvatar: () => new Proxy({}, { get: () => () => {} }) }))
const methods: Method[] = ['snapshot', 'listSkills', 'saveSkill', 'skillVersions', 'restoreSkill', 'archiveSkill', 'removeSkill', 'importSkill', 'report']
const agent = toAgent({ id: 'desk', name: 'Desk', handle: 'desk', instructions: '', wiki: 'none', createdAt: 1, updatedAt: 1 }, false)
const retired = { ...agent, id: 'old', name: 'Maple', handle: 'maple', archived: true }
const me = { id: 'fern', name: 'Fern', role: 'admin', about: '' } as const
const other = { ...me, id: 'oak', name: 'Oak' }
const skill: Skill = {
  id: 'one', name: 'weekly', description: 'At the end of the week', body: 'List **completed** tasks.',
  state: 'active', agents: [agent.id], createdAt: 1, updatedAt: 2
}
const archived: Skill = { ...skill, id: 'two', state: 'archived', name: 'retired', updatedAt: 5 }
const version: SkillVersion = { ...skill, id: 9, skillId: skill.id, by: other.id, at: 2, body: 'Older instructions' }
let emit: (event: CoreEvent) => void
let rows = [skill, archived]
const call = vi.fn(async (method: Method, _params?: unknown): Promise<unknown> => {
  if (method === 'snapshot') return {
    postgres: { methods }, you: me.id, people: [me, other], settings: { language: 'en', onboarding: { done: true } },
    agents: [agent, retired], conversations: [{ kind: 'channel', id: 'news', name: 'news', members: [] }], messages: [],
    connectors: [], approvals: [], memories: [], artifacts: [], computers: [], browsers: [], routines: [], skills: rows
  }
  if (method === 'listSkills') return rows
  if (method === 'report') return { skills: [] }
  if (method === 'skillVersions') return [version]
  if (method === 'saveSkill' || method === 'importSkill') return skill
  if (method === 'archiveSkill' || method === 'removeSkill' || method === 'restoreSkill' || method === 'markRead') return
  throw new Error('Unexpected RPC ' + method)
})
const deadlines: number[] = []
vi.mock('../src/renderer/src/rpc', () => ({
  connect: async (apply: typeof emit) => void (emit = apply), disconnect() {}, call,
  callWithTimeout: async (ms: number, method: Method, params: unknown) => {
    if (method === 'importSkills') {
      deadlines.push(ms)
    }
    return await call(method, params)
  }
}))
const { createRoot } = await import('react-dom/client')
const store = await import('../src/renderer/src/store')
const { Hub } = await import('../src/renderer/src/components/Hubs')
const { Dialogs, PAGES } = await import('../src/renderer/src/components/Dialogs')
const { SkillsPage } = await import('../src/renderer/src/components/Skills')
const el = document.getElementById('root')!
let root: ReturnType<typeof createRoot>
const text = () => el.textContent ?? ''
const render = () => act(async () => root.render(<><Hub tab="skills"><SkillsPage /></Hub><Dialogs /></>))
const as = (role: Role) => act(async () => emit({ type: 'people', people: [{ ...me, role }, other] }))
const update = (changed: Skill) => act(async () => {
  rows = rows.map(k => k.id === changed.id ? changed : k)
  emit({ type: 'skills_changed' })
})
const button = (label: string) => [...el.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label)
const click = (target: string | Element) => act(async () => {
  const b = typeof target === 'string' ? button(target) : target
  if (!b) throw new Error('Missing button ' + target)
  b.dispatchEvent(new window.Event('click', { bubbles: true }))
})
const open = () => click(el.querySelector('button.skill-line')!)
const expand = () => click(el.querySelector('.read-group h2 button')!)
const readsFiles = () => vi.stubGlobal('FileReader', class {
  result = 'data:text/markdown;base64,SGk='
  onload?: () => void
  readAsDataURL() { this.onload?.() }
})
const chooseFile = (name: string, size = 2) => act(async () => {
  const input = el.querySelector<HTMLInputElement>('input[type=file]')!
  Object.assign(input, { files: [{ name, size }] })
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
})
const type = (field: Element, value: string) => act(async () => {
  if (field.tagName === 'INPUT') field.setAttribute('type', 'text')
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
  field.dispatchEvent(new window.Event('input', { bubbles: true }))
})
beforeAll(async () => {
  await store.start()
})
beforeEach(async () => {
  setLang('en')
  setServed({ postgres: { methods } })
  rows = [skill, archived]
  // The role event reads the skills immediately. Use this test's RPC, even if the previous test delayed its answer.
  call.mockReset()
  await as('admin')
  store.getState().skillImports.pending.clear()
  call.mockClear()
  root = createRoot(el)
})
afterEach(async () => {
  // One left open by a case that failed isn't for the next to find.
  const left = questionNow()
  if (left) {
    answerQuestion(left, false)
  }
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('offers the tab and command only on servers that support skills', async () => {
  expect(store.getState().view?.kind).toBe('skills')
  const listed = () => PAGES(false).some(p => p.view.kind === 'skills')
  await render()
  expect(el.querySelector('[data-tab="skills"]')).toBeTruthy()
  expect(listed()).toBe(true)
  setServed({ postgres: { methods: ['snapshot'] } })
  await render()
  expect(el.querySelector('[data-tab="skills"], .skill-line')).toBeNull()
  expect(listed()).toBe(false)
  expect(call).not.toHaveBeenCalled()
})

it('members see only active recipes, their agents and the sharing notice, without metrics or writes', async () => {
  await as('member')
  call.mockClear()
  await render()
  expect(text()).toContain(L('ui.skills.teamSharing'))
  expect(text()).toContain('Desk')
  expect(text()).not.toMatch(/Archived|New skill|Import|not read yet|proposals/i)
  await open()
  for (const shown of [skill.name, skill.description, 'List completed tasks.']) expect(text()).toContain(shown)
  expect(text()).not.toMatch(/History|Edit|Archive|Performance/)
  expect(button('change')).toBeUndefined()
  expect(call).not.toHaveBeenCalled()
})

it('withdraws a member’s open recipe on agent archival and ignores a list read started before it', async () => {
  await as('member')
  await render()
  await open()
  let finish!: (skills: Skill[]) => void
  call.mockReturnValueOnce(new Promise<Skill[]>(resolve => { finish = resolve }))
  await act(async () => emit({ type: 'skills_changed' }))
  rows = []
  await act(async () => emit({ type: 'agent', agent: { ...agent, archived: true } }))
  expect(text()).not.toContain(skill.description)
  await act(async () => finish([skill]))
  expect(text()).not.toContain(skill.description)
  rows = [skill]
  await act(async () => emit({ type: 'agent', agent }))
  expect(text()).toContain(skill.description)
})

it('creates a team recipe for selected active agents without passing an edit revision', async () => {
  await render()
  await click('New skill')
  const [name, description, body] = el.querySelectorAll('.agent-form input, .agent-form textarea')
  await type(name!, 'summary')
  await type(description!, 'After a meeting')
  await type(body!, 'List the decisions.')
  await click('Selected agents')
  await click('Create skill')
  expect(call).toHaveBeenCalledWith('saveSkill', expect.objectContaining({ skill: {
    name: 'summary', description: 'After a meeting', body: 'List the decisions.', agents: [agent.id]
  } }))
  expect(call).not.toHaveBeenCalledWith('saveSkill', expect.objectContaining({ expectedAt: expect.anything() as unknown }))
  expect(el.querySelector('[role=dialog]')).toBeNull()
})

const ids = (): unknown[] => call.mock.calls.flatMap(([method, params]) => method === 'saveSkill' ? [isRecord(params) ? params.clientId : undefined] : [])

test('requires an explicit second creation on a server without dated ids and edits without an idempotency key', async () => {
  await render()
  await click('New skill')
  const [name, description, body] = el.querySelectorAll('.agent-form input, .agent-form textarea')
  await type(name!, 'summary')
  await type(description!, 'After a meeting')
  await type(body!, 'List the decisions.')
  call.mockRejectedValueOnce(new NoAnswer('No answer'))
  await click('Create skill')
  expect(text()).toContain(L('ui.formDrafts.duplicate'))
  expect(button('Create skill')).toBeUndefined()
  expect(button(L('ui.formDrafts.retry'))).toBeUndefined()
  expect(call).toHaveBeenLastCalledWith('listSkills', undefined)
  await type(body!, 'List the doubts.')
  await click(L('ui.formDrafts.check'))
  expect(ids()).toHaveLength(1)
  await click(L('ui.formDrafts.another'))
  const [first, next] = ids()
  expect(first).toMatch(/^[\w-]{1,100}$/u)
  expect(next).not.toBe(first)
  expect(el.querySelector('[role=dialog]')).toBeNull()
  await open()
  await click('Edit')
  await click('Save')
  expect(ids()).toHaveLength(3)
  expect(ids()[2]).toBeUndefined()
})

it('shows an archived assignment and lets an admin replace it without selecting everyone', async () => {
  await update({ ...skill, agents: [retired.id] })
  await render()
  await open()
  await click('change')
  const picker = () => [...el.querySelectorAll('.agent-pill')].map(p => p.getAttribute('aria-label'))
  expect(picker()).toEqual(['Desk', 'Maple · Archived'])
  await click('Maple · Archived')
  expect(picker()).toContain('Maple · Archived')
  await click('Desk')
  await click('Maple · Archived')
  expect(picker()).toEqual(['Desk'])
  await click('Save')
  expect(call).toHaveBeenLastCalledWith('saveSkill', {
    skill: expect.objectContaining({ agents: [agent.id] }), expectedAt: skill.updatedAt
  })
})

it('does not load images or expose local file links from a shared recipe', async () => {
  await as('member')
  await update({ ...skill, body: '![pixel](https://example.com/p.png) [local](tucano-local:note) [guide](https://example.com/guide)' })
  await render()
  await open()
  expect(el.querySelector('.recipe img')).toBeNull()
  expect([...el.querySelectorAll('.recipe a[href]')].map(a => a.getAttribute('href'))).toEqual(['https://example.com/guide'])
})

it('edits the opened revision, even after live updates, and leaves a rejected draft intact', async () => {
  await as('owner')
  await render()
  await open()
  await click('Edit')
  expect(el.querySelector('[role=dialog]')?.textContent).toContain(L('ui.skills.teamSharing'))
  await click('All agents')
  await update({ ...skill, updatedAt: 3, body: 'Another edit' })
  call.mockRejectedValueOnce(new Refused('Reload this skill', 'changed'))
  await click('Save')
  expect(call).toHaveBeenLastCalledWith('saveSkill', {
    skill: { id: skill.id, name: skill.name, body: skill.body, description: skill.description, agents: [] },
    expectedAt: skill.updatedAt
  })
  expect(text()).toContain('Reload this skill')
  expect(el.querySelector('[role=dialog]')).toBeTruthy()
  await as('member')
  expect(el.querySelector('[role=dialog], .skill__history')).toBeNull()
  await as('admin')
  expect(el.querySelector('[role=dialog]')).toBeNull()
})

it('loads versions for admins, names the editor and uses the displayed revision for each action', async () => {
  await render()
  await open()
  expect(call).toHaveBeenCalledWith('skillVersions', { skillId: skill.id })
  expect(text()).toContain('changed by Oak')
  await click('what changed')
  expect(text()).toContain(version.body)
  await click('Restore version')
  expect(call).toHaveBeenLastCalledWith('restoreSkill', { skillId: skill.id, versionId: version.id, expectedAt: 2 })
  await update({ ...skill, updatedAt: 4 })
  await click('Archive')
  expect(call).toHaveBeenLastCalledWith('archiveSkill', { id: skill.id, archived: true, expectedAt: 4 })
  await expand()
  await click('Reactivate')
  expect(call).toHaveBeenLastCalledWith('archiveSkill', { id: archived.id, archived: false, expectedAt: 5 })
  await click('Delete')
  await update({ ...archived, updatedAt: 6 })
  await click('Delete “retired”')
  expect(call).toHaveBeenLastCalledWith('removeSkill', { id: archived.id, expectedAt: 5 })
})

it('hides unsupported actions and does not scan a server computer or invent statistics', async () => {
  setServed({ postgres: { methods: ['saveSkill', 'report', 'localSkills', 'linkSkill'] } })
  await render()
  expect(text()).not.toMatch(/Find existing skills|Import|not read yet/)
  await expand()
  expect(text()).not.toMatch(/Reactivate|Delete/)
  await open()
  expect(text()).not.toMatch(/Performance|History|Archive/)
  expect(call).not.toHaveBeenCalled()
})

const dialog = () => el.querySelector('[role=dialog]')
const timesSent = (method: Method) => call.mock.calls.filter(([m]) => m === method).length
// What the page asks before it changes the skills of everyone.
const QUESTIONS = [
  { asks: 'to archive the ticked ones', method: 'archiveSkill', open: async () => {
    await click(el.querySelector('.skill-row input')!)
    await click('Archive')
  } },
  { asks: 'to delete one for good', method: 'removeSkill', open: async () => {
    if (!button('Delete')) {
      await expand()
    }
    await click('Delete')
  } },
  { asks: 'to import one', method: 'importSkill', open: async () => { await chooseFile('SKILL.md') } }
] as const
const agree = () => dialog()!.querySelector('.modal__foot')!.lastElementChild!

test.each(QUESTIONS)('closes the question $asks as its person no longer manages, sends nothing, and asks again once they do', async ({ method, open: ask }) => {
  readsFiles()
  await render()
  await ask()
  await as('member')
  expect(dialog()).toBeNull()
  expect(timesSent(method)).toBe(0)
  expect(store.getState().skillArchive).toBeNull()
  await as('admin')
  expect(dialog()).toBeNull()
  await ask()
  await click(agree())
  expect(timesSent(method)).toBe(1)
})

test.each(QUESTIONS)('closes the question $asks when the role is back before the page is drawn', async ({ method, open: ask }) => {
  readsFiles()
  await render()
  await ask()
  await act(async () => {
    emit({ type: 'people', people: [{ ...me, role: 'member' }, other] })
    emit({ type: 'people', people: [me, other] })
  })
  expect(dialog()).toBeNull()
  expect(timesSent(method)).toBe(0)
  expect(store.getState().skillArchive).toBeNull()
})

test.each(QUESTIONS)('sends nothing when whoever was asked $asks agrees just as the role goes', async ({ method, open: ask }) => {
  readsFiles()
  await render()
  await ask()
  await act(async () => {
    agree().dispatchEvent(new window.Event('click', { bubbles: true }))
    emit({ type: 'people', people: [{ ...me, role: 'member' }, other] })
  })
  expect(dialog()).toBeNull()
  expect(timesSent(method)).toBe(0)
  expect(store.getState().skillArchive).toBeNull()
})

test.each(QUESTIONS)('keeps the question $asks away from the page, until its person no longer manages', async ({ method, open: ask }) => {
  readsFiles()
  await render()
  await ask()
  const title = dialog()!.getAttribute('aria-label')
  await act(async () => { root.render(<Dialogs />) })
  expect(dialog()?.getAttribute('aria-label')).toBe(title)
  await as('member')
  expect(dialog()).toBeNull()
  expect(timesSent(method)).toBe(0)
})

test.each(QUESTIONS)('keeps the question $asks for an owner who becomes an administrator', async ({ method, open: ask }) => {
  readsFiles()
  await as('owner')
  await render()
  await ask()
  await as('admin')
  await click(agree())
  expect(timesSent(method)).toBe(1)
})

test.each(QUESTIONS)('leaves what something else asks, in the place of the question $asks', async ({ method, open: ask }) => {
  readsFiles()
  await render()
  await ask()
  let left: Promise<boolean> | undefined
  await act(async () => { left = confirmDialog({ title: 'Leave it?', confirm: 'Yes' }) })
  await as('member')
  expect(dialog()?.getAttribute('aria-label')).toBe('Leave it?')
  await click(agree())
  await expect(left).resolves.toBeTruthy()
  expect(timesSent(method)).toBe(0)
  expect(store.getState().skillArchive).toBeNull()
})

test.each(QUESTIONS)('leaves what something else asks just as the role goes, in the place of the question $asks', async ({ method, open: ask }) => {
  readsFiles()
  await render()
  await ask()
  await act(async () => {
    void confirmDialog({ title: 'Leave it?', confirm: 'Yes' })
    emit({ type: 'people', people: [{ ...me, role: 'member' }, other] })
  })
  expect(dialog()?.getAttribute('aria-label')).toBe('Leave it?')
  expect(timesSent(method)).toBe(0)
  expect(store.getState().skillArchive).toBeNull()
})

test('closes the last of two questions in a row', async () => {
  await render()
  await expand()
  const again = button('Delete')!
  await click(again)
  await click(again)
  await as('member')
  expect(dialog()).toBeNull()
  expect(timesSent('removeSkill')).toBe(0)
})

it('discards late versions after an edit and hides restore when only history is available', async () => {
  setServed({ postgres: { methods: ['saveSkill', 'listSkills', 'skillVersions'] } })
  await render()
  let finish!: (versions: SkillVersion[]) => void
  call.mockReturnValueOnce(new Promise<SkillVersion[]>(resolve => { finish = resolve }))
  await open()
  expect(text()).toContain('Fetching the history')
  await update({ ...skill, updatedAt: 8 })
  await act(async () => finish([]))
  expect(text()).toContain('changed by Oak')
  expect(button('Restore version')).toBeUndefined()
})

it('keeps the recipe readable on history failure and hides management without a current role', async () => {
  await render()
  call.mockRejectedValueOnce(new Error('internal details'))
  await open()
  expect(el.querySelector('[role=alert]')?.textContent).toBe(L('ui.skills.skillHistory.loadFailed'))
  expect(text()).toContain('List completed tasks.')
  expect(text()).not.toContain('internal details')
  await act(async () => emit({ type: 'people', people: [] }))
  expect(text()).not.toMatch(/New skill|Archived|History/)
})

it('accepts only SKILL.md and discloses the assignment before sending the file', async () => {
  readsFiles()
  await render()
  const input = el.querySelector<HTMLInputElement>('input[type=file]')!
  expect(input.getAttribute('accept')).toBe('.md')
  await chooseFile('bundle.skill')
  await chooseFile('notes.md')
  await chooseFile('SKILL.md', 0)
  await chooseFile('SKILL.md', 256 * 1024 + 1)
  expect(store.getState().toasts.at(-1)?.text).toBe(L('shared.skills.markdownOnly'))
  expect(el.querySelector('[role=dialog]')).toBeNull()
  expect(call).not.toHaveBeenCalled()
  await chooseFile('SKILL.md')
  expect(text()).toContain(L('ui.skills.importEveryone'))
  expect(call).not.toHaveBeenCalled()
  await click(el.querySelector('.modal__foot .btn--primary')!)
  expect(call).toHaveBeenCalledWith('importSkill', { name: 'SKILL.md', data: 'SGk=' })
  expect(el.querySelector('[role=dialog]')).toBeTruthy()
})

it('preserves desktop imports, linked skills, metrics and saves without a server revision', async () => {
  setServed({})
  await render()
  expect(text()).toContain('Find existing skills')
  expect(el.querySelector('input[type=file]')?.getAttribute('accept')).toBe('.skill,.zip,.md')
  expect(text()).toContain('not read yet')
  await open()
  expect(el.querySelector('[title=Performance]')?.textContent).toBe('not read yet')
  await click('Edit')
  await click('Save')
  expect(call).toHaveBeenLastCalledWith('saveSkill', { skill: expect.objectContaining({ id: skill.id }) })
})

// How an agent's page opens it (#203).
test('opens on the skill it is given, and on the list when that one is gone', async () => {
  const lists = (): boolean => document.querySelector('.skill-line') !== null
  await act(async () => {
    root.render(<SkillsPage id={skill.id} />)
    await Promise.resolve()
  })
  expect(lists()).toBeFalsy()
  expect(document.body.textContent).toContain('weekly')
  await act(async () => {
    root.render(<SkillsPage id="gone" key="gone" />)
    await Promise.resolve()
  })
  expect(lists()).toBeTruthy()
})

test('lets go of a picked skill that another admin archived, even if it comes back', async () => {
  await update({ ...archived, state: 'active', updatedAt: 6 })
  store.selectSkills(new Set([skill.id, archived.id]))
  await update({ ...skill, state: 'archived', updatedAt: 7 })
  expect([...store.getState().selectedSkills]).toStrictEqual([archived.id])
  await update({ ...skill, updatedAt: 8 })
  expect([...store.getState().selectedSkills]).toStrictEqual([archived.id])
})

test('keeps what is picked when the list could not be read', async () => {
  store.selectSkills(new Set([skill.id]))
  call.mockRejectedValueOnce(new NoAnswer('No answer'))
  await update(skill)
  expect(store.getState().skills).toStrictEqual([])
  expect([...store.getState().selectedSkills]).toStrictEqual([skill.id])
})

test('archives every picked skill when the list is being read again halfway', async () => {
  const second = { ...skill, id: 'three', name: 'monthly' }
  rows = [skill, second]
  await update(second)
  store.selectSkills(new Set([skill.id, second.id]))
  call.mockImplementation(async (method, params): Promise<unknown> => {
    if (method === 'listSkills') {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5)
      })
      return rows
    }
    if (method !== 'archiveSkill' || !isRecord(params)) {
      throw new Error(`Unexpected RPC ${method}`)
    }
    rows = rows.map((k) => (k.id === params.id ? { ...k, state: 'archived' } : k))
    // A change to an agent withdraws the list until it is read again.
    emit({ type: 'agent', agent: { ...agent, archived: store.getState().agents.every((a) => a.id !== agent.id || !a.archived) } })
    return null
  })
  await act(async () => {
    await store.archiveSkills(async () => true)
  })
  expect(call.mock.calls.flatMap(([method, params]) => (method === 'archiveSkill' && isRecord(params) ? [params.id] : []))).toStrictEqual([skill.id, second.id])
  expect(store.getState().selectedSkills.size).toBe(0)
})

const packFile = (name: string) => new File([`---\nname: ${name}\ndescription: After testing\n---\nRun.`], 'SKILL.md')
async function reviewFiles(files: File[]): Promise<void> {
  setServed({ postgres: { methods: [...methods, 'importSkills'] } })
  await render()
  const input = el.querySelector<HTMLInputElement>('input[type=file]:not([webkitdirectory])')
  if (!input) {
    throw new Error('Missing multiple picker')
  }
  expect(input.multiple).toBeTruthy()
  expect(el.querySelector('input[webkitdirectory]')).toBeTruthy()
  await act(async () => {
    Object.assign(input, { files })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await vi.waitFor(() => { expect(el.querySelector('.skill-add__step [role=status]')).toBeNull() })
}

test('reviews files locally, keeps selections across searches and never grants every agent implicitly', async () => {
  await reviewFiles([packFile('Plan'), packFile('Build'), packFile('Other'), packFile('Plán'), packFile('Weekly'), new File(['bad'], 'other.md')])
  expect(text()).toContain("There's already a skill called plan.")
  expect(text()).toContain("There's already a skill called weekly.")
  expect(text()).toContain(L('ui.skills.batch.invalid'))
  expect(el.querySelectorAll('.skill-add__item input:disabled')).toHaveLength(3)
  rows = [...rows, { ...skill, id: 'race', name: 'other' }]
  await update(skill)
  expect(text()).toContain("There's already a skill called other.")
  rows = rows.filter(row => row.id !== 'race')
  await update(skill)
  expect(text()).not.toContain("There's already a skill called other.")
  expect(call.mock.calls.every(([name]) => name === 'listSkills')).toBeTruthy()
  call.mockClear()
  const search = el.querySelector('.skill-add__step input')
  if (!search) {
    throw new Error('Missing search')
  }
  await type(search, 'plan')
  await click('Tick all 1')
  await type(search, 'Build')
  await click('Tick all 1')
  expect(button('Import and activate (2)')?.hasAttribute('disabled')).toBeTruthy()
  await click('Selected agents')
  expect(call).not.toHaveBeenCalled()
  call.mockResolvedValueOnce(['imported', 'duplicate'])
  await act(async () => {
    await click('Import and activate (2)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  })
  expect(call).toHaveBeenCalledWith('importSkills', expect.objectContaining({
    agents: ['desk'], check: false,
    files: ['Plan', 'Build'].map(name => ({ name: 'SKILL.md', data: Buffer.from(`---\nname: ${name}\ndescription: After testing\n---\nRun.`).toString('base64') }))
  }))
  expect(text()).toContain('Imported')
  expect(text()).toContain("There's already a skill called build.")
  expect(el.querySelectorAll('.skill-add__item input:enabled')).toHaveLength(1)
  await as('member')
  expect(el.querySelector('[role=dialog]')).toBeNull()
  await as('admin')
  expect(text()).not.toContain('After testing')
})

test.each([Array.from({ length: 65 }, () => packFile('a')), Array.from({ length: 17 }, () => new File([new Uint8Array(250 * 1024)], 'SKILL.md'))].map(files => ({ files })))('rejects an excessive selection before reading it ($files.length files)', async ({ files }) => {
  await reviewFiles(files)
  expect(text()).toContain(L('shared.skills.batchLimit'))
  expect(call).not.toHaveBeenCalled()
})

test('waits for a receipt after a lost reply, checks again before retry and starts afresh only on refusal', async () => {
  const { sendBatch } = await import('../src/renderer/src/skill-batch')
  const pending: PendingSkillImports = new Map()
  const send = async () => await sendBatch([{ name: 'SKILL.md', data: 'QQ==' }], [], pending, () => true)
  const lost = new NoAnswer('no answer')
  call.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost)
  await expect(send()).resolves.toStrictEqual({ error: L('ui.skills.batch.unknown'), uncertain: true })
  const files = [{ name: 'SKILL.md', data: 'QQ==' }]
  await expect(sendBatch(files, ['desk'], pending, () => true)).resolves.toStrictEqual({ error: L('ui.skills.batch.unknown'), uncertain: true })
  expect(call).toHaveBeenCalledTimes(2)
  call.mockRejectedValueOnce(lost)
  await expect(send()).resolves.toStrictEqual({ error: L('ui.skills.batch.unknown'), uncertain: true })
  let reviewOpen = true
  call.mockImplementationOnce(async () => {
    reviewOpen = false
    return ['imported']
  })
  await sendBatch(files, [], pending, () => reviewOpen)
  expect(pending.size).toBe(1)
  call.mockResolvedValueOnce(null).mockRejectedValueOnce(new Refused('Denied', 'not-allowed'))
  await expect(send()).resolves.toStrictEqual({ error: 'Denied', uncertain: false })
  call.mockRejectedValueOnce(lost).mockResolvedValueOnce(['imported'])
  await expect(send()).resolves.toStrictEqual({ results: ['imported'] })
  const calls = call.mock.calls.flatMap(([m, p]) => m === 'importSkills' && isRecord(p) ? [p] : [])
  expect(calls.map(p => p.check)).toStrictEqual([false, true, true, true, true, false, false, true])
  expect(new Set(calls.slice(0, 6).map(p => p.clientId)).size).toBe(1)
  expect(calls[0]?.clientId).not.toBe(calls[6]?.clientId)
  expect(calls[6]?.clientId).toBe(calls[7]?.clientId)
  expect(pending.size).toBe(0)
})

test('drops a late upload result after access ends and does not send a follow-up', async () => {
  await reviewFiles([packFile('private-recipe')])
  await click('Tick all 1')
  await click('All agents')
  let lose!: (error: Error) => void
  call.mockReturnValueOnce(new Promise<never>((_resolve, reject) => { lose = reject }))
  await click('Import and activate (1)')
  await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  await as('member')
  await as('admin')
  await act(async () => { lose(new NoAnswer('lost')) })
  expect(call.mock.calls.filter(([m]) => m === 'importSkills')).toHaveLength(1)
  expect(text()).not.toContain('private-recipe')
  expect(store.getState().skillImports.pending.size).toBe(0)
})


test('does not read or count an oversized recipe against the remaining files', async () => {
  const big = new File([new Uint8Array(5 * 1024 * 1024)], 'SKILL.md')
  const read = vi.spyOn(big, 'arrayBuffer')
  await reviewFiles([big, packFile('small')])
  expect(text()).toContain(L('ui.skills.batch.invalid'))
  expect(button('Tick all 1')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
})

test('keeps the batch id on a generic failure and gives a slow upload and receipt enough time', async () => {
  const { sendBatch } = await import('../src/renderer/src/skill-batch')
  const pending: PendingSkillImports = new Map()
  const data = Buffer.alloc(250 * 1024).toString('base64')
  const files = Array.from({ length: 15 }, () => ({ name: 'SKILL.md', data }))
  const send = async () => await sendBatch(files, [], pending, () => true)
  deadlines.length = 0
  call.mockRejectedValueOnce(new FailedError('Unavailable')).mockRejectedValueOnce(new NoAnswer('lost'))
  await expect(send()).resolves.toStrictEqual({ error: L('ui.skills.batch.unknown'), uncertain: true })
  expect(pending.size).toBe(1)
  const results = files.map(() => 'imported')
  call.mockResolvedValueOnce(results)
  await expect(send()).resolves.toStrictEqual({ results })
  const calls = call.mock.calls.flatMap(([m, p]) => m === 'importSkills' && isRecord(p) ? [p] : [])
  expect(calls.map(p => p.check)).toStrictEqual([false, true, true])
  expect(new Set(calls.map(p => p.clientId)).size).toBe(1)
  expect(deadlines.every(ms => ms > 60_000 && ms <= 120_000)).toBeTruthy()
  expect(pending.size).toBe(0)
})

test('keeps the same selection when the library reports a creation before its answer', async () => {
  await reviewFiles([packFile('uncertain')])
  await click('Tick all 1')
  await click('All agents')
  call.mockRejectedValueOnce(new NoAnswer('lost')).mockRejectedValueOnce(new NoAnswer('lost'))
  await act(async () => {
    await click('Import and activate (1)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  })
  rows = [...rows, { ...skill, id: 'new', name: 'uncertain' }]
  await update(skill)
  expect(button('Import and activate (1)')?.hasAttribute('disabled')).toBeFalsy()
  call.mockResolvedValueOnce(['imported'])
  await act(async () => {
    await click('Import and activate (1)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(4) })
  })
  expect(text()).toContain('Imported')
  const calls = call.mock.calls.flatMap(([m, p]) => m === 'importSkills' && isRecord(p) ? [p] : [])
  expect(calls.map(p => p.check)).toStrictEqual([false, true, true])
  expect(new Set(calls.map(p => p.clientId)).size).toBe(1)
})

test.each([true, false])('imports the remaining file after a conflicting name appears (lost reply: %s)', async (lost) => {
  await reviewFiles([packFile('collision'), packFile('remaining-file')])
  await click('Tick all 2')
  await click('All agents')
  const error = lost ? new NoAnswer('lost') : new Refused('Denied', 'not-allowed')
  call.mockRejectedValueOnce(error)
  if (lost) {
    call.mockRejectedValueOnce(error)
  }
  await act(async () => {
    await click('Import and activate (2)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(lost ? 2 : 1) })
  })
  expect(el.querySelector('.skill-add__step [role=alert]')).toBeTruthy()
  rows = [...rows, { ...skill, id: 'collision', name: 'collision' }]
  await update(skill)
  if (lost) {
    call.mockResolvedValueOnce(null).mockResolvedValueOnce(['duplicate', 'imported'])
  } else {
    call.mockResolvedValueOnce(['imported'])
  }
  await act(async () => {
    await click(lost ? 'Import and activate (2)' : 'Import and activate (1)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(lost ? 5 : 3) })
  })
  expect(text()).toContain('Imported')
  const writes = call.mock.calls.flatMap(([method, params]) => method === 'importSkills' && isRecord(params) && params.check === false ? [params] : [])
  expect(writes).toHaveLength(2)
  expect(writes[1]?.files).toHaveLength(lost ? 2 : 1)
  expect(writes[1]?.clientId === writes[0]?.clientId).toBe(lost)
})

test.each(['reopened', 'renamed'])('recovers the original receipt after reopening a committed import named %s', async (activeName) => {
  const files = [packFile('reopened')]
  await reviewFiles(files)
  await click('Tick all 1')
  await click('All agents')
  let receive!: (results: string[]) => void
  call.mockRejectedValueOnce(new NoAnswer('lost'))
    .mockReturnValueOnce(new Promise<string[]>(resolve => { receive = resolve }))
  await act(async () => {
    await click('Import and activate (1)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  })
  const sent = call.mock.calls.find(([method]) => method === 'importSkills')?.[1]
  if (!isRecord(sent)) {
    throw new Error('Missing import request')
  }
  const close = el.querySelector(`[title="${L('ui.modal.close')}"]`)
  if (!close) {
    throw new Error('Missing close button')
  }
  let finishClosing!: () => void
  const closing = new Promise<void>(resolve => { finishClosing = resolve })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
  const shade = close.closest('.modal')!
  Object.assign(shade, { animate: () => ({ finished: closing }) })
  Object.assign(shade.firstElementChild!, { animate: () => ({ finished: closing }) })
  await click(close)
  await act(async () => { receive(['imported']) })
  expect(el.querySelector('.modal[inert]')).toBeTruthy()
  expect(store.getState().skillImports.pending.size).toBe(1)
  await act(async () => { finishClosing() })
  expect(el.querySelector('[role=dialog]')).toBeNull()
  rows = [...rows, { ...skill, id: 'reopened', name: activeName }]
  await update(skill)
  const different = new File([await files[0]!.text(), ' Changed.'], 'SKILL.md')
  await reviewFiles([different, ...files, ...files])
  expect(el.querySelectorAll('.skill-add__item input:enabled')).toHaveLength(1)
  await click('Tick all 1')
  await click('Selected agents')
  call.mockClear()
  await click('Import and activate (1)')
  await vi.waitFor(() => { expect(text()).toContain(L('ui.skills.batch.unknown')) })
  expect(call).not.toHaveBeenCalled()
  await click('All agents')
  call.mockResolvedValueOnce(['imported'])
  await act(async () => {
    await click('Import and activate (1)')
    await vi.waitFor(() => { expect(call).toHaveBeenCalledOnce() })
  })
  expect(text()).toContain('Imported')
  const calls = call.mock.calls.flatMap(([method, params]) => method === 'importSkills' && isRecord(params) ? [params] : [])
  expect(calls.map(params => params.check)).toStrictEqual([true])
  expect(calls.map(params => params.clientId)).toStrictEqual([sent.clientId])
})

test('identifies an archived agent in a pending selection and blocks activation', async () => {
  await reviewFiles([packFile('notes')])
  await click('Tick all 1')
  await click('Selected agents')
  await act(async () => { emit({ type: 'agent', agent: { ...agent, archived: true } }) })
  expect(el.querySelector('.skill-add__step [role=alert]')?.textContent).toContain('Desk')
  expect(button('Import and activate (1)')?.hasAttribute('disabled')).toBeTruthy()
  await act(async () => { emit({ type: 'agent', agent }) })
  expect(el.querySelector('.skill-add__step [role=alert]')).toBeNull()
  expect(button('Import and activate (1)')?.hasAttribute('disabled')).toBeFalsy()
})

test.each(['tucano:reloading', 'tucano:signed-out', 'snapshot', 'coreDown'])('withdraws files and pending ids on %s', async event => {
  await reviewFiles([packFile('private-recipe')])
  expect(text()).toContain('private-recipe')
  const session = store.getState().skillImports
  session.pending.set('digest', { clientId: 'request', fileDigests: [] })
  await act(async () => {
    if (event === 'coreDown') {
      coreDown()
    } else if (event === 'snapshot') {
      await store.start()
    } else {
      window.dispatchEvent(new window.Event(event))
    }
  })
  expect(store.getState().skillImports.pending.size).toBe(0)
  expect(store.getState().skillImports).not.toBe(session)
  expect(text()).not.toContain('private-recipe')
})
