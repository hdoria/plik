// Concurrent changes to roles, invites and preferences through the web server (#34). Hold a database reply while a second
// connection commits, then check what the page sees. Only runs with Docker and POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PostgresAdministration } from '../src/core/postgres/administration'
import type { Change } from '../src/core/postgres/administration'
import { MEMBER_DEFAULTS } from '../src/shared/administration'
import type { PendingInvite, Permission } from '../src/shared/administration'
import type { PeopleAndRoles } from '../src/shared/people-view'
import { oversees } from '../src/shared/people-view'
import { loadMigrations, migrate } from '../src/core/postgres/migrations'
import { PostgresPeople } from '../src/core/postgres/people'
import { PostgresTeams } from '../src/core/postgres/teams'
import { PostgresChatPages } from '../src/server/postgres-chat'
import { servePeople } from '../src/server/postgres-people'
import type { CoreEvent, Snapshot } from '../src/shared/rpc'
import type { Person } from '../src/shared/types'
import { openPage, type Page } from './helpers/postgres-page'
import { claimRegistry, cleanProof, connection, discardRevocations, ensureRoot, ensureServer, freePort, proofInstallation, type ProofInstallation } from './helpers/postgres-proof'

const PROOF = process.env['POSTGRES_PROOF'] === '1'

// A click on a box of what every member holds, with the number its page gave it.
const BOX = 'create_channels'
const OTHER = 'dm_agents'
const on = (...add: Permission[]): Change<Permission> => ({ add, remove: [] })
const off = (...remove: Permission[]): Change<Permission> => ({ add: [], remove })
const click = async (page: Page, n: number, change: Change<Permission>): Promise<unknown> => await page.call('setMemberPermissions', change, n)

// What a person chose about their own display, as it is kept.
interface Kept { folded?: string[]; language?: string; skin?: string; theme?: string; typingHidden?: boolean }
const marked = (key: string, mark = true): object => ({ key, marked: mark })
const folded = (prefs: Kept, key: string): boolean => prefs.folded?.includes(key) === true
const heard = (page: Page): number => page.events().filter((e) => e.type === 'settings').length

describe.skipIf(!PROOF)('concurrent changes on the PostgreSQL people screen', () => {
  let root = ''
  let registries = ''
  let db: ProofInstallation
  let admin: pg.Pool
  let server: Server
  let base = ''
  const pages: Page[] = []
  const people = new Map<string, Person>()
  let duringRead: (() => Promise<void>) | undefined
  let reading: string[] | undefined
  let holdAfterCommit: (() => Promise<void>) | undefined
  let holdNextPhoto: (() => Promise<void>) | undefined

  beforeAll(async () => {
    root = join(mkdtempSync(join(tmpdir(), 'pg-theme-order-')), 'proof')
    mkdirSync(root)
    registries = mkdtempSync(join(tmpdir(), 'pg-theme-order-registry-'))
    const { path, id } = ensureRoot(root)
    db = proofInstallation(path, id, 'empty', { id: randomUUID(), port: await freePort() }, { adminPassword: randomBytes(24).toString('hex'), appPassword: '', serverKey: randomBytes(32).toString('base64') })
    await ensureServer(db)
    admin = new pg.Pool(connection(db, 'admin'))
    admin.on('error', () => undefined)
    await migrate(admin, loadMigrations())
    const registry = await claimRegistry(admin, db, registries)
    const pool = new Proxy(admin, {
      get(target, key) {
        if (key === 'connect' && reading) {
          const log = reading
          return async () => {
            const client = await target.connect()
            return new Proxy(client, {
              get(connection, name) {
                if (name !== 'query') return Reflect.get(connection, name, connection)
                return async (query: string | pg.QueryConfig, params?: unknown[]) => {
                  const result = await connection.query(query, params)
                  const sql = typeof query === 'string' ? query : query.text
                  log.push(sql.trim().split(/\s+/)[0]!.toUpperCase())
                  if (holdAfterCommit && /^COMMIT/.test(sql)) {
                    const hold = holdAfterCommit
                    holdAfterCommit = undefined
                    await hold()
                  }
                  if (duringRead && /^\s*SELECT/i.test(sql)) {
                    const change = duringRead
                    duringRead = undefined
                    await change()
                  }
                  return result
                }
              }
            })
          }
        }
        if (key === 'query')
          return async (...args: unknown[]) => {
            const answer = await (target.query as (...a: unknown[]) => Promise<unknown>)(...args)
            const sql = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown }).text)
            if (holdNextPhoto && /^SELECT picture FROM people/.test(sql)) {
              const hold = holdNextPhoto
              holdNextPhoto = undefined
              await hold()
            }
            return answer
          }
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      }
    })
    const chat = new PostgresChatPages(pool, registry, { installation: { name: 'Pomar' }, log: () => undefined })
    servePeople(chat, pool)
    const store = new PostgresPeople(admin)
    const owner = await store.activateOwner('Ana Ficticia', () => undefined)
    if ('error' in owner) throw new Error(owner.error)
    const invite = await store.createInvite(owner.person, { role: 'member' })
    const joined = await store.join(invite.code, 'Bruno Ficticio', Date.now(), { lang: 'pt' })
    if ('error' in joined) throw new Error(joined.error)
    for (const p of [owner.person, joined.person]) people.set(p.id, p)
    // The server's sign-in, in short: whom the header names.
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      const who = people.get(String(req.headers['x-person'] ?? ''))
      if (!who || !chat.handles(url.pathname)) return void res.writeHead(401).end()
      chat.handle(req, res, url, who)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }, 300_000)

  afterAll(async () => {
    for (const page of pages) page.close()
    server?.closeAllConnections()
    await new Promise((r) => server?.close(r))
    await admin?.end()
    if (root && existsSync(join(root, 'proof.json'))) await cleanProof(root)
    if (registries) discardRevocations(registries)
  }, 120_000)

  const member = (): Person => [...people.values()].find((p) => p.role === 'member')!
  const ownerId = (): string => [...people.values()].find((p) => p.role === 'owner')!.id
  const administration = (): PostgresAdministration => new PostgresAdministration(admin)
  const ownersPage = async (): Promise<Page> => {
    const page = await openPage(base, { 'x-person': ownerId() })
    pages.push(page)
    return page
  }
  const myPage = async (): Promise<Page> => {
    const page = await openPage(base, { 'x-person': member().id })
    pages.push(page)
    return page
  }
  const prefsNow = async (): Promise<Kept> => {
    const { rows } = await admin.query<{ prefs: Kept }>('SELECT prefs FROM people WHERE id = $1', [member().id])
    return rows[0]!.prefs
  }
  // The request of a click alone, with no wait for its answer: how the server took it.
  const send = async (page: Page, call: object, who = ownerId()): Promise<number> => {
    const { status } = await fetch(`${base}/rpc?c=${page.id}`, {
      body: JSON.stringify({ method: 'setMemberPermissions', ...call }),
      headers: { 'content-type': 'application/json', origin: base, 'x-person': who },
      method: 'POST'
    })
    return status
  }
  // What every member holds now.
  const held = async (): Promise<Permission[]> => {
    const { members } = await administration().peopleAndRoles(ownerId())
    return members
  }
  // How many changes of it the team's history tells.
  const told = async (): Promise<number> => {
    const { rows } = await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM activity WHERE kind = 'members.permissions'")
    return rows[0]!.n
  }
  const themeOf = (events: CoreEvent[]): string | undefined => events.flatMap((e) => (e.type === 'settings' ? [e.settings.theme] : [])).at(-1)
  const kept = async (id: string): Promise<string> => (await admin.query<{ theme: string }>("SELECT prefs->>'theme' AS theme FROM people WHERE id = $1", [id])).rows[0]!.theme

  it('keeps the shared picture cleared when an older save returns last', async () => {
    const who = { 'x-person': [...people.values()].find(p => p.role === 'owner')!.id }
    const one = await openPage(base, who)
    const two = await openPage(base, who)
    const other = await openPage(base, { 'x-person': member().id })
    pages.push(one, two, other)
    const picture = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    reading = []
    holdAfterCommit = () => gate
    const first = one.call('setWorkspacePicture', { picture })
    try {
      await expect.poll(() => holdAfterCommit).toBeUndefined()
      expect((await other.call<Snapshot>('snapshot')).settings.workspacePicture).toBe(picture)
      await two.call('setWorkspacePicture', {})
    } finally {
      reading = undefined
      holdAfterCommit = undefined
      release()
      await first
    }
    for (const page of [one, two, other]) {
      expect((await page.call<Snapshot>('snapshot')).settings).not.toHaveProperty('workspacePicture')
      expect(page.events().filter(e => e.type === 'workspace_picture')).toEqual([{ type: 'workspace_picture', picture: null }])
    }
  }, 60_000)

  it('does not resend an earlier picture when its read finishes after removal', async () => {
    const who = { 'x-person': member().id }
    const one = await openPage(base, who)
    const two = await openPage(base, who)
    pages.push(one, two)
    const picture = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='
    const before = [one, two].map((page) => page.events().length)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    holdNextPhoto = () => gate
    const first = one.call('setMyPicture', { picture })
    try {
      await expect.poll(() => !!holdNextPhoto).toBe(false)
      await two.call('setMyPicture', {})
    } finally {
      release()
      await first
    }
    await Promise.all([one.call('snapshot'), two.call('snapshot')])
    for (const [i, page] of [one, two].entries()) {
      expect(page.events().slice(before[i]).filter((e) => e.type === 'people' || e.type === 'person_picture'))
        .toEqual([{ type: 'person_picture', id: member().id, picture: null }])
    }
  }, 60_000)

  it.each([
    ['dark', 'light'],
    ['system', 'dark']
  ])('keeps both pages on the newest theme when %s returns after %s', async (older, newer) => {
    const who = { 'x-person': member().id }
    const one = await openPage(base, who)
    const two = await openPage(base, who)
    pages.push(one, two)
    const before = [one.events().length, two.events().length]
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    reading = []
    holdAfterCommit = () => gate
    const first = one.call('setMyTheme', { theme: older })
    try {
      // Prove the first write committed and its answer is still held before starting the second.
      await expect.poll(() => holdAfterCommit).toBeUndefined()
      expect(await kept(member().id)).toBe(older)
      await two.call('setMyTheme', { theme: newer })
      await expect.poll(() => themeOf(one.events().slice(before[0]))).toBe(newer)
      await expect.poll(() => themeOf(two.events().slice(before[1]))).toBe(newer)
    } finally {
      reading = undefined
      holdAfterCommit = undefined
      release()
      await first
    }
    // A reply on each stream follows all settings events sent by these calls.
    await Promise.all([one.call('snapshot'), two.call('snapshot')])
    expect(await kept(member().id)).toBe(newer)
    expect(themeOf(one.events().slice(before[0]))).toBe(newer)
    expect(themeOf(two.events().slice(before[1]))).toBe(newer)
    // Their other preferences stay as they were.
    expect((await admin.query<{ prefs: Record<string, unknown> }>('SELECT prefs FROM people WHERE id = $1', [member().id])).rows[0]!.prefs).toMatchObject({ language: 'pt', onboarding: { done: true } })
    await one.call('setMyTheme', { theme: 'system' })
  }, 60_000)

  it('merges folds from two tabs with a rename and a language change even when the theme reply arrives last', async () => {
    const owner = [...people.values()].find(p => p.role === 'owner')!
    const store = new PostgresPeople(admin)
    const invite = await store.createInvite(owner, { role: 'member' })
    const joined = await store.join(invite.code, 'Pia Ficticia', Date.now(), { lang: 'pt' })
    if ('error' in joined) throw new Error(joined.error)
    const { id } = joined.person
    people.set(id, joined.person)
    const one = await openPage(base, { 'x-person': id })
    const two = await openPage(base, { 'x-person': id })
    pages.push(one, two)
    const latest = (page: Page) => page.events().flatMap(e => e.type === 'settings' ? [e.settings] : []).at(-1)
    const keys = ['section:agents', 'section:channels']
    const expected = { workspaceName: 'Pia Prado', theme: 'dark', language: 'en', onboarding: { done: true } }
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    reading = []
    holdAfterCommit = () => gate
    const theme = one.call('setMyTheme', { theme: 'dark' })
    try {
      await expect.poll(() => holdAfterCommit).toBeUndefined()
      expect(await kept(id)).toBe('dark')
      await Promise.all([
        one.call('setMyFold', { key: keys[0], marked: true }),
        two.call('setMyFold', { key: keys[1], marked: true }),
        one.call('setMyLanguage', { language: 'en' }),
        two.call('setMyName', { name: expected.workspaceName })
      ])
      for (const page of [one, two]) {
        await expect.poll(() => latest(page)).toMatchObject(expected)
        await expect.poll(() => latest(page)?.folded?.slice().sort()).toEqual(keys)
      }
    } finally {
      reading = undefined
      holdAfterCommit = undefined
      release()
      await theme
    }
    // A snapshot reply on each stream follows even the delayed write's events.
    for (const page of [one, two]) {
      const { settings } = await page.call<Snapshot>('snapshot', {})
      expect(settings).toMatchObject(expected)
      expect(settings.folded?.slice().sort()).toEqual(keys)
      expect(latest(page)).toEqual(settings)
    }
  }, 60_000)

  // Commit a change on another connection after the first SELECT has fixed this request's snapshot.
  async function readAcrossChange<T>(read: () => Promise<T>, selects: number, change: () => Promise<void>): Promise<T> {
    const commands: string[] = []
    reading = commands
    duringRead = change
    try {
      const result = await read()
      expect(duringRead).toBeUndefined()
      expect(commands).toEqual(['BEGIN', ...Array(selects).fill('SELECT'), 'COMMIT'])
      return result
    } finally {
      reading = undefined
      duringRead = undefined
    }
  }

  it.each(['gain', 'loss', 'removal'] as const)('reads one version across a concurrent %s of access', async (change) => {
    const owner = [...people.values()].find((p) => p.role === 'owner')!
    const store = new PostgresPeople(admin)
    const invite = await store.createInvite(owner, { role: 'member' })
    const joined = await store.join(invite.code, `Reader ${change}`)
    if ('error' in joined) throw new Error(joined.error)
    const reader = joined.person
    people.set(reader.id, reader)
    const writer = new PostgresAdministration(admin)
    const { role } = await writer.createRole(owner.id, { name: `Role ${change}`, permissions: ['manage_roles'] })
    const grant = () => writer.changePersonRoles(owner.id, reader.id, { add: [role.id], remove: [] })
    if (change !== 'gain') await grant()

    const page = await openPage(base, { 'x-person': reader.id })
    pages.push(page)
    const view = () => page.call<PeopleAndRoles>('peopleAndRoles')
    const before = await view()
    const ownerDetails = (v: PeopleAndRoles) => v.people.find((p) => p.id === owner.id)?.permissions
    expect(!!ownerDetails(before)).toBe(change !== 'gain')
    expect(before.access).toStrictEqual(await page.call('myAccess'))

    const during = await readAcrossChange(view, 4, async () => {
      if (change === 'gain') await grant()
      if (change === 'removal') await writer.removePerson(owner.id, reader.id)
      if (change === 'loss') {
        await writer.changePersonRoles(owner.id, reader.id, { add: [], remove: [role.id] })
        await writer.createRole(owner.id, { name: 'Later', permissions: ['invite_members'] })
      }
    })
    expect(during).toStrictEqual(before)

    if (change === 'removal') {
      await expect(view()).rejects.toThrow(/permissão|permission/i)
      return
    }
    const after = await view()
    // What the page offers follows `access`: it says the same as the lists, before and after.
    for (const v of [during, after]) {
      expect(oversees(v.access)).toBe(!!ownerDetails(v))
      expect(v.access.roles.map((r) => r.id)).toStrictEqual(v.people.find((p) => p.id === reader.id)?.roles)
    }
    if (change === 'gain') {
      expect(ownerDetails(after)).toContain('manage_roles')
      expect(after.roles.find((r) => r.id === role.id)?.holders).toEqual([reader.id])
    } else {
      expect(ownerDetails(after)).toBeUndefined()
      expect(after.roles).toEqual([])
      expect(after.people.find((p) => p.id === reader.id)?.roles).toEqual([])
    }
  }, 60_000)

  it('lists invites in the same snapshot that allowed the reader to invite', async () => {
    const owner = [...people.values()].find((p) => p.role === 'owner')!
    const reader = member()
    const writer = new PostgresAdministration(admin)
    const { role } = await writer.createRole(owner.id, { name: 'Recruiting', permissions: ['invite_members'] })
    await writer.changePersonRoles(owner.id, reader.id, { add: [role.id], remove: [] })
    // Its team is one the reader manages, so its name comes with it.
    const teams = new PostgresTeams(admin)
    const { team } = await teams.createTeam(owner.id, { name: 'Field' })
    await teams.setManagers(owner.id, team.id, { add: [reader.id], remove: [] })
    const first = await writer.createInvite(owner.id, { role: 'member', teams: [team.id] })
    const page = await openPage(base, { 'x-person': reader.id })
    pages.push(page)
    const list = () => page.call<PendingInvite[]>('openInvites')
    const before = await list()
    expect(before.find((i) => i.id === first.id)?.teams).toStrictEqual(['Field'])

    const during = await readAcrossChange(list, 3, async () => {
      await writer.deleteRole(owner.id, role.id)
      await teams.deleteTeam(owner.id, team.id)
      await writer.revokeInvite(owner.id, first.id)
      await writer.createInvite(owner.id, { role: 'admin' })
    })
    expect(during).toStrictEqual(before)
    await expect(list()).rejects.toThrow(/permissão|permission/i)
  }, 60_000)

  // Each click goes out at once, in a request of its own, and the network may bring a later one first (#1788).
  describe('the last click on a box of what every member holds', () => {
    beforeEach(async () => {
      await administration().setMemberPermissions(ownerId(), [...MEMBER_DEFAULTS])
    })

    it('stays when the click before it arrives after it, which changes nothing and is in no history', async () => {
      const page = await ownersPage()
      const before = await told()
      await click(page, 12, on(BOX))
      await click(page, 11, off(BOX))
      await expect(held()).resolves.toStrictEqual([...MEMBER_DEFAULTS])
      await expect(told()).resolves.toBe(before + 1)
      // The next one is a click like any other.
      await click(page, 13, off(BOX))
      await expect(held()).resolves.not.toContain(BOX)
    }, 60_000)

    // Off, on and off again.
    it.each([[11, 12, 13], [11, 13, 12], [12, 11, 13], [12, 13, 11], [13, 11, 12], [13, 12, 11]])('stays of three that arrive as %i, %i and %i', async (first, second, third) => {
      const page = await ownersPage()
      const arrives = async (n: number): Promise<unknown> => await click(page, n, n === 12 ? on(BOX) : off(BOX))
      await arrives(first)
      await arrives(second)
      await arrives(third)
      await expect(held()).resolves.toStrictEqual(MEMBER_DEFAULTS.filter((p) => p !== BOX))
    }, 60_000)

    it('stays when the one before it comes as the last one commits, before its page is told', async () => {
      const page = await ownersPage()
      let release!: () => void
      // oxlint-disable-next-line promise/avoid-new -- held until the test lets it go
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      reading = []
      holdAfterCommit = async () => {
        await gate
      }
      const last = click(page, 12, on(BOX))
      try {
        await expect.poll(() => holdAfterCommit).toBeUndefined()
        await click(page, 11, off(BOX))
      } finally {
        reading = undefined
        holdAfterCommit = undefined
        release()
        await last
      }
      await expect(held()).resolves.toContain(BOX)
    }, 60_000)

    it('stays when the one before it was already waiting for it to be saved', async () => {
      const page = await ownersPage()
      let before: Promise<unknown> | undefined
      reading = []
      // The first thing a change reads is its turn, so from here on the last click has it.
      duringRead = async () => {
        before = click(page, 11, off(BOX))
        await expect.poll(async () => {
          const { rowCount } = await admin.query("SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")
          return rowCount
        }).toBe(1)
      }
      try {
        await click(page, 12, on(BOX))
      } finally {
        reading = undefined
        duringRead = undefined
      }
      await before
      expect(before).toBeDefined()
      await expect(held()).resolves.toContain(BOX)
    }, 60_000)

    it('takes nothing from another box, clicked before it, alone or in the same request', async () => {
      const page = await ownersPage()
      await click(page, 13, on(BOX))
      await click(page, 12, off(OTHER))
      await expect(held()).resolves.toStrictEqual(MEMBER_DEFAULTS.filter((p) => p !== OTHER))
      await click(page, 11, { add: [OTHER], remove: [BOX, 'post'] })
      await expect(held()).resolves.toStrictEqual(MEMBER_DEFAULTS.filter((p) => p !== OTHER && p !== 'post'))
    }, 60_000)

    it('is of its own page only: between two pages, the last to arrive stays', async () => {
      const one = await ownersPage()
      const two = await ownersPage()
      await click(one, 12, on(BOX))
      await click(two, 2, off(BOX))
      await expect(held()).resolves.not.toContain(BOX)
      // The first page's other click, late, doesn't undo what the second did.
      await click(one, 11, on(BOX))
      await expect(held()).resolves.not.toContain(BOX)
    }, 60_000)

    it('counts once when the same request arrives twice', async () => {
      const page = await ownersPage()
      const from = { call: 12, changed: new Map<Permission, number>() }
      const arrives = async (): Promise<unknown> => await administration().changeMemberPermissions(ownerId(), on(BOX), Date.now(), from)
      await arrives()
      await click(page, 12, off(BOX))
      await arrives()
      await expect(held()).resolves.not.toContain(BOX)
    }, 60_000)

    it('leaves the one before it standing when it is refused', async () => {
      const page = await ownersPage()
      await expect(click(page, 12, on(BOX, 'manage_roles'))).rejects.toThrow(/válid|valid/iu)
      await click(page, 11, off(BOX))
      await expect(held()).resolves.not.toContain(BOX)
    }, 60_000)

    it('never decides who may click: a number too old is refused as any other', async () => {
      const before = await held()
      const page = await openPage(base, { 'x-person': member().id })
      pages.push(page)
      await expect(click(page, 12, off(BOX))).rejects.toThrow(/dono|owner/iu)
      await expect(click(page, 11, off(BOX))).rejects.toThrow(/dono|owner/iu)
      const late = { call: 11, changed: new Map<Permission, number>([[BOX, 12]]) }
      await expect(administration().changeMemberPermissions(member().id, off(BOX), Date.now(), late)).rejects.toMatchObject({ code: 'owner-only' })
      await expect(held()).resolves.toStrictEqual(before)
    }, 60_000)

    it('stays when its page closes right after it, with the click before it still on its way', async () => {
      const page = await ownersPage()
      const before = await told()
      await expect(send(page, { id: 12, params: on(BOX) })).resolves.toBe(204)
      page.close()
      await expect.poll(told).toBe(before + 1)
      await expect.poll(async () => await send(page, { id: 11, params: off(BOX) })).toBe(410)
      await expect(held()).resolves.toContain(BOX)
    }, 60_000)

    it.each([['a text', '12'], ['nothing', undefined], ['null', null]])('is not taken with %s for its number', async (_, id) => {
      const page = await ownersPage()
      const before = await told()
      await expect(send(page, { id, params: off(BOX) })).resolves.toBe(400)
      await expect(told()).resolves.toBe(before)
      await expect(held()).resolves.toContain(BOX)
    }, 60_000)
  })

  // The same order for what a person chooses about their own display (#1903).
  describe("the last click on one's own display", () => {
    const AGENTS = 'section:agents'
    const CHANNELS = 'section:channels'
    // What each call chooses first and then, and where it is kept.
    const CHOICES = [
      { first: { theme: 'light' }, kept: (prefs: Kept) => prefs.theme, last: { theme: 'dark' }, method: 'setMyTheme', now: 'dark' },
      { first: { skin: 'praia' }, kept: (prefs: Kept) => prefs.skin, last: { skin: 'delta' }, method: 'setMySkin', now: 'delta' },
      { first: marked(AGENTS), kept: (prefs: Kept) => folded(prefs, AGENTS), last: marked(AGENTS, false), method: 'setMyFold', now: false },
      { first: { language: 'en' }, kept: (prefs: Kept) => prefs.language, last: { language: 'pt' }, method: 'setMyLanguage', now: 'pt' },
      { first: { hidden: false }, kept: (prefs: Kept) => prefs.typingHidden, last: { hidden: true }, method: 'setMyTyping', now: true }
    ]

    beforeEach(async () => {
      await admin.query("UPDATE people SET prefs = prefs - 'folded' - 'skin' - 'typingHidden' || jsonb_build_object('theme', 'system', 'language', 'pt') WHERE id = $1", [member().id])
    })

    it.each(CHOICES)('stays when the click before it arrives after it, by $method, and its pages hear nothing of that one', async ({ first, kept: keeps, last, method, now }) => {
      const page = await myPage()
      const before = heard(page)
      await page.call(method, last, 12)
      await page.call(method, first, 11)
      expect(keeps(await prefsNow())).toBe(now)
      expect(heard(page)).toBe(before + 1)
      // The next one is a click like any other.
      await page.call(method, first, 13)
      expect(keeps(await prefsNow())).not.toBe(now)
      expect(heard(page)).toBe(before + 2)
    }, 60_000)

    it.each([[11, 12, 13], [11, 13, 12], [12, 11, 13], [12, 13, 11], [13, 11, 12], [13, 12, 11]])('stays of three that arrive as %i, %i and %i', async (first, second, third) => {
      const page = await myPage()
      const themes = new Map([[11, 'dark'], [12, 'system'], [13, 'light']])
      const skins = new Map([[11, 'delta'], [12, 'mata'], [13, 'praia']])
      const arrives = async (n: number): Promise<unknown> => await Promise.all([
        page.call('setMyTheme', { theme: themes.get(n) }, n),
        page.call('setMySkin', { skin: skins.get(n) }, n + 10),
        // Closed, open and closed again.
        page.call('setMyFold', marked(AGENTS, n !== 12), n + 20)
      ])
      await arrives(first)
      await arrives(second)
      await arrives(third)
      const prefs = await prefsNow()
      expect(prefs).toMatchObject({ folded: [AGENTS], skin: 'praia', theme: 'light' })
    }, 60_000)

    it('stays when the one before it comes as the last one commits, before its page is told', async () => {
      const page = await myPage()
      let release!: () => void
      // oxlint-disable-next-line promise/avoid-new -- held until the test lets it go
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      reading = []
      holdAfterCommit = async () => {
        await gate
      }
      const last = page.call('setMyTheme', { theme: 'dark' }, 12)
      try {
        await expect.poll(() => holdAfterCommit).toBeUndefined()
        await page.call('setMyTheme', { theme: 'light' }, 11)
      } finally {
        reading = undefined
        holdAfterCommit = undefined
        release()
        await last
      }
      await expect(kept(member().id)).resolves.toBe('dark')
      expect(themeOf(page.events())).toBe('dark')
    }, 60_000)

    it('stays when the one before it was already waiting for it to be saved', async () => {
      const page = await myPage()
      let before: Promise<unknown> | undefined
      reading = []
      // The first thing a change reads is the person's row, which it holds from here on.
      duringRead = async () => {
        before = page.call('setMyTheme', { theme: 'light' }, 11)
        await expect.poll(async () => {
          const { rowCount } = await admin.query("SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
          return rowCount
        }).toBe(1)
      }
      try {
        await page.call('setMyTheme', { theme: 'dark' }, 12)
      } finally {
        reading = undefined
        duringRead = undefined
      }
      await before
      expect(before).toBeDefined()
      await expect(kept(member().id)).resolves.toBe('dark')
    }, 60_000)

    it('takes nothing from another choice, clicked before it and arriving after it', async () => {
      const page = await myPage()
      await page.call('setMyTheme', { theme: 'dark' }, 15)
      await page.call('setMySkin', { skin: 'delta' }, 14)
      await page.call('setMyFold', marked(AGENTS), 13)
      await page.call('setMyFold', marked(CHANNELS), 12)
      await page.call('setMyFold', marked('section:people-talks'), 11)
      const prefs = await prefsNow()
      expect(prefs).toMatchObject({ skin: 'delta', theme: 'dark' })
      expect([AGENTS, CHANNELS, 'section:people-talks'].filter((key) => folded(prefs, key))).toHaveLength(3)
      // Late, the one before the last on a section undoes neither that one nor its neighbour.
      await page.call('setMyFold', marked(AGENTS, false), 10)
      await page.call('setMyFold', marked(CHANNELS, false), 16)
      const after = await prefsNow()
      expect([AGENTS, CHANNELS, 'section:people-talks'].filter((key) => folded(after, key))).toStrictEqual([AGENTS, 'section:people-talks'])
    }, 60_000)

    it('is of its own page only: between two pages, the last to arrive stays', async () => {
      const one = await myPage()
      const two = await myPage()
      await one.call('setMyTheme', { theme: 'dark' }, 12)
      await two.call('setMyTheme', { theme: 'light' }, 2)
      await expect(kept(member().id)).resolves.toBe('light')
      // The first page's other click, late, doesn't undo what the second did.
      await one.call('setMyTheme', { theme: 'system' }, 11)
      await expect(kept(member().id)).resolves.toBe('light')
    }, 60_000)

    it('counts once when the same request arrives twice', async () => {
      const one = await myPage()
      const two = await myPage()
      await one.call('setMyTheme', { theme: 'dark' }, 12)
      await two.call('setMyTheme', { theme: 'light' }, 12)
      await expect(send(one, { id: 12, method: 'setMyTheme', params: { theme: 'dark' } }, member().id)).resolves.toBe(204)
      await expect.poll(() => one.answers(12)).toBe(2)
      await expect(kept(member().id)).resolves.toBe('light')
    }, 60_000)

    it('leaves the one before it standing when it is refused', async () => {
      const page = await myPage()
      await expect(page.call('setMyTheme', { theme: 'sepia' }, 12)).rejects.toThrow(/válid|valid/iu)
      await page.call('setMyTheme', { theme: 'light' }, 11)
      await expect(kept(member().id)).resolves.toBe('light')
    }, 60_000)

    it('stays when its page closes right after it, with the click before it still on its way', async () => {
      const page = await myPage()
      const late = { id: 11, method: 'setMyTheme', params: { theme: 'light' } }
      await expect(send(page, { id: 12, method: 'setMyTheme', params: { theme: 'dark' } }, member().id)).resolves.toBe(204)
      page.close()
      await expect.poll(async () => await kept(member().id)).toBe('dark')
      await expect.poll(async () => await send(page, late, member().id)).toBe(410)
      await expect(kept(member().id)).resolves.toBe('dark')
    }, 60_000)
  })
})
