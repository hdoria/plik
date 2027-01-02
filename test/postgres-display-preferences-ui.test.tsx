// The account picker, the actual sidebar and the renderer's settings events share one store.
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { toAgent } from '../src/shared/agents'
import { lang, LANGS, langName } from '../src/shared/lang'
import type { CoreEvent, Method } from '../src/shared/rpc'

const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
Object.assign(window, { tucano: { onNavigate() {}, viewing() {} } })
Object.assign(globalThis, {
  window, document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
})

const older: Method[] = ['peopleAndRoles', 'setMyTheme']
const methods: Method[] = [...older, 'setMySkin', 'setMyLanguage', 'setMyFold']
const me = { id: 'a', role: 'member', name: 'Ana', about: '' }
const people = [me, { id: 'b', role: 'owner', name: 'Bia', about: '' }]
const desk = toAgent({ id: 'desk', name: 'Desk', handle: 'desk', instructions: '', wiki: 'none', archived: true, createdAt: 1, updatedAt: 2 }, true)
let emit: (e: CoreEvent) => void
const write = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => null)
vi.mock('../src/renderer/src/rpc', () => ({
  connect: async (apply: typeof emit) => void (emit = apply),
  disconnect() {},
  call: async (method: string, params: unknown) => {
    if (method === 'peopleAndRoles') return { access: { ...me, roles: [], permissions: ['post'] }, people, roles: [], members: [] }
    if (method === 'snapshot') return {
      you: me.id, people, settings, agents: [desk], postgres: { methods },
      conversations: [{ id: 'dm', kind: 'dm', name: desk.id, members: [desk.id], owner: me.id }],
      messages: [], memories: [], connectors: [], artifacts: [], approvals: [], browsers: [], computers: [], routines: [], skills: []
    }
    return write(method, params)
  }
}))
vi.mock('../src/renderer/src/components/Workspaces', () => ({ WorkspaceMenu: () => null, SidebarFoot: () => null }))
vi.mock('../src/renderer/src/components/Update', () => ({ UpdateNote: () => null }))
vi.mock('../src/renderer/src/components/Feedback', () => ({ SurveyLine: () => null }))
const { createRoot } = await import('react-dom/client')
const { PeopleRolesPage } = await import('../src/renderer/src/components/PeopleRoles')
const { LanguagePicker } = await import('../src/renderer/src/components/Pages')
const { Sidebar } = await import('../src/renderer/src/components/Sidebar')
const { useFold, FoldToggle } = await import('../src/renderer/src/components/Fold')
const { setServed } = await import('../src/renderer/src/served')
const store = await import('../src/renderer/src/store')
const settings = { ...store.getState().settings, folded: ['section:channels', '+sector:archived'] }
let root: ReturnType<typeof createRoot>
beforeAll(() => store.start())
beforeEach(() => {
  setServed({ postgres: { methods } })
  emit({ type: 'settings', settings })
  write.mockClear()
  root = createRoot(document.getElementById('root')!)
})
afterEach(async () => {
  await act(async () => root.unmount())
  setServed({})
})
const click = (el: HTMLElement) => act(async () => el.click())
const radio = (language: string) => document.querySelector<HTMLButtonElement>(`.lang-picker [lang="${language}"]`)!
const fold = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.fold-toggle')].find(el => el.textContent === text)!
const expanded = (text: string) => fold(text).getAttribute('aria-expanded')

it('offers the app languages beside the theme and applies only the confirmed language', async () => {
  await act(async () => root.render(<PeopleRolesPage />))
  expect([...document.querySelectorAll('.people-roles .lang-picker [role=radio]')].map(el => el.textContent)).toEqual(LANGS.map(langName))
  await click(radio('pt'))
  expect(write).not.toHaveBeenCalled()
  await click(radio('en'))
  expect(write).toHaveBeenCalledExactlyOnceWith('setMyLanguage', { language: 'en' })
  expect(lang()).toBe('pt')
  await act(async () => emit({ type: 'settings', settings: { ...settings, language: 'en' } }))
  expect(lang()).toBe('en')
  expect(radio('en').getAttribute('aria-checked')).toBe('true')
  expect(store.getState().settings.folded).toEqual(settings.folded)
})

const label = (button: HTMLButtonElement) => button.querySelector('.skins__name')?.textContent

it('offers every look, starts on the plain one and shows the picked one at once', async () => {
  await act(async () => root.render(<PeopleRolesPage />))
  const looks = () => [...document.querySelectorAll<HTMLButtonElement>('.people-roles .skins__one')]
  const look = (name: string) => looks().find(button => label(button) === name)!
  const on = () => looks().filter(el => el.getAttribute('aria-checked') === 'true').map(label)
  expect(looks().map(label)).toStrictEqual(['Plik', 'Mata', 'Praia', 'Ipê', 'Sertão', 'Serra', 'Cidade', 'Olinda', 'Papel', 'Delta', 'Popcode'])
  expect(on()).toStrictEqual(['Papel'])
  await click(look('Delta'))
  expect(write).toHaveBeenCalledExactlyOnceWith('setMySkin', { skin: 'delta' })
  expect(on()).toStrictEqual(['Delta'])
  await click(look('Popcode'))
  expect(write).toHaveBeenLastCalledWith('setMySkin', { skin: 'popcode' })
  expect(on()).toStrictEqual(['Popcode'])
  await click(look('Plik'))
  expect(write).toHaveBeenLastCalledWith('setMySkin', { skin: 'plik' })
  expect(on()).toStrictEqual(['Plik'])
})

it('writes only the clicked section and interprets the archived mark as open', async () => {
  await act(async () => root.render(<Sidebar />))
  expect(expanded('Canais')).toBe('false')
  expect(expanded('Arquivados')).toBe('true')
  for (const name of ['Canais', 'Pessoas', 'Arquivados', 'Agentes']) await click(fold(name))
  expect(write.mock.calls).toEqual([
    ['setMyFold', { key: 'section:channels', marked: false }],
    ['setMyFold', { key: 'section:people-talks', marked: true }],
    ['setMyFold', { key: '+sector:archived', marked: false }],
    ['setMyFold', { key: 'section:agents', marked: true }]
  ])
  expect(store.getState().settings.folded).toEqual(['section:people-talks', 'section:agents'])
  expect(expanded('Arquivados')).toBe('false')
  await act(async () => emit({ type: 'settings', settings: { ...settings, folded: [] } }))
  expect(expanded('Agentes')).toBe('true')
  await click(fold('Arquivados'))
  expect(write).toHaveBeenLastCalledWith('setMyFold', { key: '+sector:archived', marked: true })
})

it('undoes a refused fold without overwriting a newer settings event', async () => {
  await act(async () => root.render(<Sidebar />))
  write.mockRejectedValueOnce(new Error('Unavailable'))
  await click(fold('Canais'))
  expect(expanded('Canais')).toBe('false')
  expect(store.getState().settings.folded).toEqual(settings.folded)

  let fail!: (error: Error) => void
  write.mockImplementationOnce(() => new Promise<undefined>((_, reject) => { fail = reject }))
  await click(fold('Canais'))
  expect(expanded('Canais')).toBe('true')
  await act(async () => {
    emit({ type: 'settings', settings: { ...settings, folded: ['section:agents'] } })
    fail(new Error('Late failure'))
  })
  expect(store.getState().settings.folded).toEqual(['section:agents'])
})

it.each([
  ['Pessoas', 0], ['Pessoas', 1], ['Canais', 0], ['Canais', 1]
] as const)('undoes two refused clicks, second on %s and failure %i arriving first', async (second, first) => {
  await act(async () => root.render(<Sidebar />))
  const refuse: Array<(error: Error) => void> = []
  const pending = () => new Promise<undefined>((_, reject) => { refuse.push(reject) })
  write.mockImplementationOnce(pending).mockImplementationOnce(pending)
  await click(fold('Canais'))
  await click(fold(second))
  await act(async () => refuse[first]!(new Error('Unavailable')))
  expect(expanded('Canais')).toBe(first === 0 ? 'false' : 'true')
  await act(async () => refuse[1 - first]!(new Error('Unavailable')))
  expect(expanded('Canais')).toBe('false')
  expect(expanded('Pessoas')).toBe('true')
  expect(store.getState().settings.folded).toEqual(settings.folded)
})

const themes = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('.people-roles [aria-label="Tema"] [role=radio]')]
const looks = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('.people-roles .skins__one')]
const pick = async (buttons: HTMLButtonElement[], name: string): Promise<void> => { await click(buttons.find((b) => b.textContent === name)!) }
const picked = (buttons: HTMLButtonElement[]): string[] => buttons.filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.textContent ?? '')
// The server saved something: their pages hear the settings as they are now.
const says = async (said: Partial<typeof settings>): Promise<void> => { await act(async () => { emit({ type: 'settings', settings: { ...settings, ...said } }) }) }
const twoFolds = (): (string | null)[] => [expanded('Canais'), expanded('Agentes')]

// Each click goes out at once, in a request of its own. The settings that one brings are all of them, as they were when
// it was saved, and may come with a later click on screen that isn't saved yet (#1903).
describe('with clicks the server has not answered yet', () => {
  const calls: { answer: () => void; refuse: () => void }[] = []
  beforeEach(async () => {
    calls.length = 0
    // oxlint-disable-next-line promise/avoid-new -- answered when the test says
    write.mockImplementation(async () => await new Promise((resolve, reject) => {
      calls.push({ answer: () => { resolve(null) }, refuse: () => { reject(new Error('Unavailable')) } })
    }))
    await act(async () => { root.render(<><PeopleRolesPage /><Sidebar /></>) })
  })
  // What waits for an answer stays over the settings, so none is left for the next test.
  afterEach(async () => {
    await act(async () => {
      for (const call of calls) {
        call.answer()
      }
    })
    write.mockImplementation(async () => null)
  })

  const answer = async (n: number): Promise<void> => { await act(async () => { calls[n]!.answer() }) }
  const refuse = async (n: number): Promise<void> => { await act(async () => { calls[n]!.refuse() }) }

  it('keeps the last theme on screen when the settings of the click before it come', async () => {
    await pick(themes(), 'Claro')
    await pick(themes(), 'Escuro')
    // Neither waited for the other.
    expect(write.mock.calls).toStrictEqual([['setMyTheme', { theme: 'light' }], ['setMyTheme', { theme: 'dark' }]])
    await says({ theme: 'light' })
    expect(picked(themes())).toStrictEqual(['Escuro'])
    await answer(0)
    expect(picked(themes())).toStrictEqual(['Escuro'])
    await says({ theme: 'dark' })
    await answer(1)
    expect(picked(themes())).toStrictEqual(['Escuro'])
    // With nothing of this page on its way, what another one picks shows here.
    await says({ theme: 'system' })
    expect(picked(themes())).toStrictEqual(['Do sistema'])
  })

  // The server took the last one first, so the one before it saves nothing and may be answered much later.
  it.each([
    { first: async () => { await pick(themes(), 'Claro') }, last: async () => { await pick(themes(), 'Escuro') }, now: ['Escuro'], of: 'theme', saved: { theme: 'dark' as const }, shown: () => picked(themes()) },
    { first: async () => { await pick(looks(), 'Delta') }, last: async () => { await pick(looks(), 'Praia') }, now: ['Praia'], of: 'look', saved: { skin: 'praia' as const }, shown: () => picked(looks()) },
    { first: async () => { await click(fold('Canais')) }, last: async () => { await click(fold('Canais')) }, now: ['false', 'true'], of: 'section', saved: {}, shown: twoFolds }
  ])('keeps the last $of from its answer until the one of the click before it, and after', async ({ first, last, now, saved, shown }) => {
    await first()
    await last()
    await says(saved)
    await answer(1)
    expect(shown()).toStrictEqual(now)
    await answer(0)
    expect(shown()).toStrictEqual(now)
  })

  it('keeps the last theme when both are answered before any settings come, the last one first', async () => {
    await pick(themes(), 'Claro')
    await pick(themes(), 'Escuro')
    await answer(1)
    expect(picked(themes())).toStrictEqual(['Escuro'])
    await answer(0)
    expect(picked(themes())).toStrictEqual(['Escuro'])
  })

  it('keeps the last theme when the click before it is answered first, which saved nothing', async () => {
    await pick(themes(), 'Claro')
    await pick(themes(), 'Escuro')
    await answer(0)
    expect(picked(themes())).toStrictEqual(['Escuro'])
    await says({ theme: 'dark' })
    await answer(1)
    expect(picked(themes())).toStrictEqual(['Escuro'])
  })

  it('keeps the last look on screen when the settings of the click before it come', async () => {
    await pick(looks(), 'Delta')
    await pick(looks(), 'Praia')
    expect(write.mock.calls).toStrictEqual([['setMySkin', { skin: 'delta' }], ['setMySkin', { skin: 'praia' }]])
    await says({ skin: 'delta' })
    await answer(0)
    expect(picked(looks())).toStrictEqual(['Praia'])
    await says({ skin: 'praia' })
    await answer(1)
    expect(picked(looks())).toStrictEqual(['Praia'])
  })

  it('keeps a section as it was last clicked, and the one beside it, when the settings of one click come', async () => {
    await click(fold('Canais'))
    await click(fold('Agentes'))
    await click(fold('Canais'))
    expect(write).toHaveBeenCalledTimes(3)
    expect(twoFolds()).toStrictEqual(['false', 'false'])
    await says({ folded: ['+sector:archived'] })
    expect(twoFolds()).toStrictEqual(['false', 'false'])
    await answer(0)
    expect(twoFolds()).toStrictEqual(['false', 'false'])
    await says({ folded: ['+sector:archived', 'section:agents'] })
    await answer(1)
    expect(twoFolds()).toStrictEqual(['false', 'false'])
  })

  it('keeps the theme, the look and a section on screen when another of them is saved', async () => {
    const shown = (): (string | null)[] => [...picked(themes()), ...picked(looks()), expanded('Agentes')]
    await pick(themes(), 'Escuro')
    await pick(looks(), 'Praia')
    await click(fold('Agentes'))
    expect(shown()).toStrictEqual(['Escuro', 'Praia', 'false'])
    await says({ skin: 'praia' })
    await answer(1)
    expect(shown()).toStrictEqual(['Escuro', 'Praia', 'false'])
    await says({ skin: 'praia', theme: 'dark' })
    await answer(0)
    expect(shown()).toStrictEqual(['Escuro', 'Praia', 'false'])
  })

  it('shows what another page picked after it, once it is answered', async () => {
    await pick(themes(), 'Claro')
    await says({ theme: 'dark' })
    await answer(0)
    expect(picked(themes())).toStrictEqual(['Escuro'])
  })

  it.each(['before', 'after'])('shows the theme that was saved when the last click is refused, heard of %s that click', async (when) => {
    await pick(themes(), 'Claro')
    if (when === 'before') {
      await says({ theme: 'light' })
    }
    await pick(themes(), 'Escuro')
    if (when === 'after') {
      await says({ theme: 'light' })
    }
    await answer(0)
    await refuse(1)
    expect(picked(themes())).toStrictEqual(['Claro'])
  })

  it.each([[0, 1, 'Escuro'], [1, 0, 'Claro']])('goes back to the theme from before two refused clicks, number %i refused first', async (first, second, between) => {
    const before = picked(themes())
    await pick(themes(), 'Claro')
    await pick(themes(), 'Escuro')
    await refuse(first)
    expect(picked(themes())).toStrictEqual([between])
    await refuse(second)
    expect(picked(themes())).toStrictEqual(before)
  })
})

it('keeps the theme and tab-only folding on servers without the new methods', async () => {
  setServed({ postgres: { methods: older } })
  expect(store.peoplePageServed()).toBe(true)
  await act(async () => root.render(<><PeopleRolesPage /><Sidebar /></>))
  expect(radio('en')).toBeNull()
  expect(document.querySelector('.people-roles [role=radiogroup]')?.getAttribute('aria-label')).toBe('Tema')
  expect(expanded('Arquivados')).toBe('false')
  await click(fold('Arquivados'))
  expect(expanded('Arquivados')).toBe('true')
  expect(write).not.toHaveBeenCalled()
})

function Group() {
  const { open, toggle } = useFold('group:test')
  return <FoldToggle open={open} onToggle={toggle}>Group</FoldToggle>
}

it('does not send arbitrary group ids to the account', async () => {
  await act(async () => root.render(<Group />))
  await click(fold('Group'))
  expect(expanded('Group')).toBe('false')
  expect(write).not.toHaveBeenCalled()
})

it('still uses the local settings for a local picker and group', async () => {
  setServed({})
  await act(async () => root.render(<><LanguagePicker /><Group /></>))
  await click(radio('en'))
  await click(fold('Group'))
  expect(write.mock.calls).toEqual([
    ['updateSettings', { patch: { language: 'en' } }],
    ['updateSettings', { patch: { folded: [...settings.folded, 'group:test'] } }]
  ])
})
