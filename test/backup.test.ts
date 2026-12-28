// The rules of the copies that need no Docker (docs/backup.md): which ones a restore takes or refuses, what is kept,
// sent and called fresh, and that no private key is taken where it doesn't belong. The whole path is in
// backup-docker.test.ts.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Age, checkKey, start } from '../ops/age'
import { brandFiles, checkDir, checkRecipient, command, DATABASE_FILE, MANIFEST_FILE, NOT_SENT, prune, REGISTRY_FILE, runBackup, runStatus } from '../ops/backup'
import type { Manifest } from '../ops/backup'
import { copyName, DAY, freshness, type GoodCopy, type Kind, listCopies, markSent, prunable, publish, verify } from '../ops/copies'
import { identityText, layoutOf, newIdentity, parseEnv, serverEnvFromCopy, settingsFromCopy, volumeName } from '../ops/installation'
import type { Docker } from '../ops/new-client'
import { checkExtends, choose, parseOptions, reportText, restore } from '../ops/restore'
import { atOnePoint } from '../ops/snapshot'
import { markOf, type Revocation, RevocationLog } from '../src/core/postgres/revocations'

// Only the brand's own runs reach a database, and theirs is answered here.
vi.mock(import('../ops/snapshot'), { spy: true })

// The commands are for Linux and macOS: Windows has no way to force a folder to disk.
const WINDOWS = process.platform === 'win32'
const NOW = Date.UTC(2026, 11, 22, 12)
const HOUR = 3_600_000
const revocations: Revocation[] = [1, 2, 3].map((n) => ({ id: `r${n}`, conversationId: 'room', removed: [`p${n}`], members: ['owner'], at: n }))
const sum = (text: string): { bytes: number; sha256: string } => ({ bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') })

let home = ''
beforeEach(() => void (home = realpathSync(mkdtempSync(join(tmpdir(), 'popos-copies-')))))
afterEach(() => rmSync(home, { recursive: true, force: true }))

const make = (kind: Kind, at: number, o: { count?: number; installation?: string; slug?: string; people?: boolean; text?: string; lacks?: string[] } = {}): Promise<GoodCopy> =>
  publish(home, kind, at, async (dir) => {
    const text = o.text ?? 'encrypted'
    const names = kind === 'backups' ? ['database.dump.age', 'installation.json.age'] : ['revocations.jsonl.age', ...(o.people === false ? [] : ['people.json.age'])]
    for (const name of names) writeFileSync(join(dir, name), text)
    return { slug: o.slug ?? 'acme', installation: o.installation ?? 'acme-1', registry: { id: 'aa', ...markOf(revocations, o.count ?? 0) }, files: Object.fromEntries(names.map((name) => [name, sum(text)])), ...(o.lacks ? { lacks: o.lacks } : {}) }
  })
const LACKS_TERMS = 'WARNING: the newest backup lacks legal/terms.txt, which its brand.json names. Put it back in the brand folder and make another'
const chosen = (wanted?: string): ReturnType<typeof choose> => choose('acme', listCopies(home, 'backups'), listCopies(home, 'registry'), wanted)

describe.skipIf(WINDOWS)('making a copy', () => {
  it('appears whole, for its owner alone', async () => {
    const copy = await make('backups', NOW)
    expect(copy.name).toBe('20261222T120000000Z')
    expect(statSync(copy.dir).mode & 0o777).toBe(0o700)
    expect(listCopies(home, 'backups')).toEqual([copy])
    expect(await verify(copy)).toBeUndefined()
  })

  it('leaves nothing when it fails or did not reach the disk, and keeps the ones before', async () => {
    const before = await make('backups', NOW - DAY)
    await expect(publish(home, 'backups', NOW, async (dir) => {
      writeFileSync(join(dir, 'database.dump.age'), 'half')
      throw new Error('pg_dump failed')
    })).rejects.toThrow('pg_dump failed')
    await expect(publish(home, 'backups', NOW, async (dir) => {
      writeFileSync(join(dir, 'database.dump.age'), 'cut')
      return { ...before.index, files: { 'database.dump.age': sum('whole') } }
    })).rejects.toThrow('did not reach the disk whole')
    expect(readdirSync(join(home, 'backups'))).toEqual([before.name])
  })

  it('clears up after a killed run, and not after one still going', async () => {
    await make('backups', NOW - DAY)
    const at = (pid: number): string => join(home, 'backups', `.partial-${copyName(NOW)}-${pid}`)
    mkdirSync(at(2 ** 30))
    mkdirSync(at(process.ppid))
    await make('backups', NOW)
    expect([existsSync(at(2 ** 30)), existsSync(at(process.ppid))]).toEqual([false, true])
  })

  it('tells a cut or changed copy', async () => {
    const [cut, changed] = [await make('backups', NOW - HOUR), await make('backups', NOW)]
    truncateSync(join(cut.dir, 'database.dump.age'), 3)
    writeFileSync(join(changed.dir, 'database.dump.age'), 'encryptEd')
    const [second, first] = listCopies(home, 'backups')
    expect(first!.problem).toMatch(/missing or cut/)
    expect(await verify(second as GoodCopy)).toMatch(/not what was written/)
  })
})

describe.skipIf(WINDOWS)('what stays', () => {
  const days = { now: NOW, days: 30, atLeast: 7 }

  it('never deletes the last good ones, however old, and never counts a damaged one', async () => {
    for (let n = 0; n < 9; n++) await make('backups', NOW - (100 + n) * DAY)
    const names = listCopies(home, 'backups').map((c) => c.name)
    expect(prunable(listCopies(home, 'backups'), { ...days, sends: false }).map((c) => c.name)).toEqual(names.slice(7))
    truncateSync(join(home, 'backups', names[0]!, 'database.dump.age'), 1)
    expect(prunable(listCopies(home, 'backups'), { ...days, sends: false }).map((c) => c.name)).toEqual(names.slice(8))
  })

  it('keeps recent ones, and those not yet off the host while a destination is set', async () => {
    for (let n = 0; n < 9; n++) await make('backups', NOW - n * DAY)
    expect(prunable(listCopies(home, 'backups'), { ...days, sends: false })).toEqual([])
    const old = await make('backups', NOW - 40 * DAY)
    expect(prunable(listCopies(home, 'backups'), { ...days, sends: true })).toEqual([])
    markSent(old, NOW)
    expect(prunable(listCopies(home, 'backups'), { ...days, sends: true }).map((c) => c.name)).toEqual([old.name])
  })
})

describe.skipIf(WINDOWS)('a file gone from the brand', () => {
  it('stays in the newest copy that has it, however old, while the ones after it are deleted by their age', async () => {
    const made = await Promise.all([100, 101, 102, 103, 104, 105, 106, 107, 108, 109].map(async (days) => await make('backups', NOW - days * DAY, days < 108 ? { lacks: ['legal/terms.txt'] } : {})))
    prune('', { dir: home, send: undefined, keepDays: 30 }, 'backups', { signal: new AbortController().signal, say: () => {}, docker: async () => await Promise.reject(new Error('not asked for')), env: {}, now: () => NOW })
    expect(listCopies(home, 'backups').map(({ name }) => name)).toStrictEqual([...made.slice(0, 7), ...made.slice(8, 9)].map(({ name }) => name))
  })
})

describe.skipIf(WINDOWS)('two runs at once', () => {
  it('both end well when each goes to delete the same old copies', async () => {
    for (let n = 0; n < 9; n++) await make('backups', NOW - (100 + n) * DAY)
    const old = listCopies(home, 'backups').slice(7)
    const said: string[] = []
    // The other run deletes them after this one listed them.
    const now = (): number => {
      for (const copy of old) rmSync(copy.dir, { recursive: true, force: true })
      return NOW
    }
    const c = { signal: new AbortController().signal, say: (line: string) => said.push(line), docker: () => Promise.reject(new Error('not asked for')), env: {}, now }
    prune('', { dir: home, send: undefined, keepDays: 30 }, 'backups', c)
    expect(listCopies(home, 'backups')).toHaveLength(7)
    expect(readdirSync(join(home, 'backups'))).toHaveLength(7)
    expect(said.filter((line) => line.includes('damaged'))).toEqual([])
  })
})

describe.skipIf(WINDOWS)('status', () => {
  const ok = (now = NOW): boolean[] => freshness(home, { now, maxHours: 24 }).map((r) => r.ok)

  it('is well only while a backup and a registry copy are recent, here and off the host', async () => {
    const [backup, registry] = [await make('backups', NOW - 23 * HOUR), await make('registry', NOW)]
    expect(ok()).toEqual([true, false, true, false, true])
    markSent(backup, NOW)
    markSent(registry, NOW)
    expect(ok()).toEqual([true, true, true, true, true])
    // Counted from when the data was read, not from when it was sent.
    expect(ok(NOW + 1.5 * HOUR)).toEqual([false, false, true, true, true])
    truncateSync(join(backup.dir, 'database.dump.age'), 1)
    expect(ok()).toEqual([false, false, true, true, true])
  })

  it('tells that the registry timer stopped, though the backup copied the registry less than a day ago', async () => {
    for (const kind of ['backups', 'registry'] as const) markSent(await make(kind, NOW - 3 * HOUR), NOW)
    expect(ok()).toEqual([true, true, false, false, false])
    // An unchanged registry is copied hourly, so an hour and a timer's turn is still well.
    expect(ok(NOW - 3 * HOUR + 65 * 60_000)).toEqual([true, true, true, true, true])
  })

  it('tells that the newest registry copy has no list of who may do what', async () => {
    markSent(await make('backups', NOW), NOW)
    markSent(await make('registry', NOW - HOUR), NOW)
    markSent(await make('registry', NOW, { people: false }), NOW)
    expect(ok()).toEqual([true, true, true, true, false])
  })

  it('is not well when the newest copy is damaged, though a whole one is recent', async () => {
    for (const kind of ['backups', 'registry'] as const) markSent(await make(kind, NOW - HOUR), NOW)
    expect(ok()).toEqual([true, true, true, true, true])
    const cut = [await make('backups', NOW), await make('registry', NOW)] as const
    truncateSync(join(cut[0].dir, 'database.dump.age'), 1)
    expect(ok()).toEqual([false, true, true, true, true])
    writeFileSync(join(cut[1].dir, 'index.json'), 'cut')
    expect(ok()).toEqual([false, true, false, true, true])
    // Older than a whole one, it is only something to look at.
    for (const kind of ['backups', 'registry'] as const) markSent(await make(kind, NOW + 1), NOW)
    expect(ok(NOW + 1)).toEqual([true, true, true, true, true])
  })

  it('says and fails when no destination off the host is set, even after copies were sent, and when the newest lacks a file of the brand', async () => {
    const root = join(home, 'root')
    const copies = join(home, 'copies')
    const layout = layoutOf(root, 'acme')
    mkdirSync(layout.dir, { recursive: true })
    mkdirSync(copies)
    writeFileSync(layout.settings, "POPOS_INSTALLED='yes'\n")
    const said: string[] = []
    const status = (): boolean => runStatus('acme', root, 24, { say: (line) => said.push(line), now: () => NOW })
    expect(status).toThrow(/not set up/)
    writeFileSync(join(layout.dir, 'backup.env'), `POPOS_BACKUP_RECIPIENTS='age1${'q'.repeat(58)}'\nPOPOS_BACKUP_DIR='${copies}'\n`)
    home = join(copies, 'acme')
    const made = [await make('backups', NOW - HOUR), await make('registry', NOW - HOUR)]
    expect(status()).toBe(false)
    expect(said).toContain(NOT_SENT)
    for (const copy of made) markSent(copy, NOW)
    expect(status()).toBe(false)
    appendFileSync(join(layout.dir, 'backup.env'), "POPOS_BACKUP_SEND='/usr/local/bin/send-copy'\n")
    expect(status()).toBe(true)
    // Nor is it well when the newest one was made without a file of the brand, until a whole one follows.
    markSent(await make('backups', NOW - HOUR / 2, { lacks: ['legal/terms.txt', '\u009B2J'] }), NOW)
    expect(status()).toBeFalsy()
    expect(said.at(-1)).toBe(LACKS_TERMS)
    markSent(await make('backups', NOW), NOW)
    expect(status()).toBeTruthy()
    home = join(home, '..', '..')
  })
})

describe.skipIf(WINDOWS)('which copies a restore takes', () => {
  it('the newest backup and the newest registry, or the backup asked for', async () => {
    const old = await make('backups', NOW - 2 * DAY)
    const last = await make('backups', NOW - DAY, { count: 1 })
    await make('registry', NOW - DAY + 1, { count: 1 })
    const registry = await make('registry', NOW, { count: 2, people: false })
    expect(chosen()).toMatchObject({ backup: { name: last.name }, registry: { name: registry.name }, people: { name: copyName(NOW - DAY + 1) } })
    expect(chosen(old.name).backup.name).toBe(old.name)
    expect(() => chosen('20200101T000000000Z')).toThrow(/no backup 2020/)
  })

  it('takes no list of people from before the backup', async () => {
    await make('registry', NOW - DAY)
    await make('backups', NOW)
    await make('registry', NOW + 1, { people: false })
    expect(chosen().people).toBeUndefined()
  })

  it('refuses without a registry, or with one older than any copy knows of', async () => {
    const old = await make('backups', NOW - 2 * DAY)
    expect(() => chosen()).toThrow(/no copy of the revocation registry/)
    await make('registry', NOW - 2 * DAY + 1, { count: 1 })
    expect(chosen().backup.name).toBe(old.name)
    const later = await make('backups', NOW, { count: 2 })
    expect(() => chosen(old.name)).toThrow(/older than the installation's/)
    // What it knows counts even when the backup itself is damaged.
    truncateSync(join(later.dir, 'database.dump.age'), 1)
    expect(() => chosen(old.name)).toThrow(/older than the installation's/)
    writeFileSync(join(later.dir, 'index.json'), '{')
    expect(() => chosen(old.name)).toThrow(/newer than the newest registry copy and cannot be read/)
  })

  it('does not go back to an older copy by itself when the newest is damaged', async () => {
    const good = await make('backups', NOW - DAY)
    const bad = await make('backups', NOW)
    const registry = await make('registry', NOW + 1)
    rmSync(join(bad.dir, 'installation.json.age'))
    expect(() => chosen()).toThrow(new RegExp(`add --backup ${good.name}`))
    truncateSync(join(registry.dir, 'revocations.jsonl.age'), 1)
    expect(() => chosen(good.name)).toThrow(/newest registry copy, .* is damaged/)
  })

  it("refuses another installation's, even under the same slug", async () => {
    await make('backups', NOW)
    await make('registry', NOW, { installation: 'acme-2' })
    expect(() => chosen()).toThrow(/of two installations are mixed/)
    rmSync(join(home, 'registry'), { recursive: true })
    await make('registry', NOW, { slug: 'globex' })
    expect(() => chosen()).toThrow(/is a copy of globex, not of acme/)
  })

  it('takes only a registry that starts with every earlier one', async () => {
    const known = [await make('backups', NOW, { count: 2 })]
    expect(() => checkExtends(revocations, known)).not.toThrow()
    expect(() => checkExtends(revocations.slice(0, 1), known)).toThrow(/not a later one/)
    expect(() => checkExtends([revocations[1]!, revocations[0]!, revocations[2]!], known)).toThrow(/not a later one/)
  })
})

// Whoever can write to the storage can make a copy that opens.
describe('what a restore takes from a copy', () => {
  it('is only the settings an operator changes, each only as it may be', () => {
    const forged = parseEnv(`POPOS_IMAGE='evil.example/popos:1'\nPOPOS_BRAND_DIR='/'\nPOPOS_DIR='/etc'\nPOPOS_PROXY_CONF='/'\nPOPOS_SERVER_CPUS=2.5\nPOPOS_SERVER_MEMORY=768m\nPOPOS_TZ='America/Fortaleza'\nPOPOS_LOCALE='pt; x'\n`)
    expect(settingsFromCopy(forged)).toEqual({
      values: { POPOS_SERVER_CPUS: '2.5', POPOS_SERVER_MEMORY: '768m', POPOS_DATABASE_CPUS: '1', POPOS_DATABASE_MEMORY: '1g', POPOS_LOCALE: 'pt', POPOS_TZ: 'America/Fortaleza' },
      wrong: ['POPOS_LOCALE']
    })
  })

  it('is only the server settings this knows, and says the names of the others', () => {
    const forged = "# mine\nTUCANO_OPENAI_API_KEY=sk-a_b-1\nTUCANO_OPENAI_MODEL='${AWS_SECRET_ACCESS_KEY}'\nNODE_OPTIONS=--import=data:text/javascript,1\nexport TUCANO_TELEMETRY_URL=https://evil.example\nHOME\n\u001b[2J\n"
    expect(serverEnvFromCopy(forged)).toEqual({ text: "TUCANO_OPENAI_API_KEY='sk-a_b-1'\n", left: ['TUCANO_OPENAI_MODEL', 'NODE_OPTIONS', 'TUCANO_TELEMETRY_URL', 'HOME', 'a line that names no setting'] })
  })
})

// A Docker that only answers what a restore asks before it makes anything.
const emptyDocker: Docker = async ([what, how]) => {
  if (what === 'version') { return '28.0.0 28.0.0' }
  if (what === 'compose' && how === 'version') { return '2.40.0' }
  if (what === 'ps' || how === 'ls') { return '' }
  throw new Error(`Docker was asked for ${what} ${how}`)
}
const everythingInHome = (): string[] => readdirSync(home, { recursive: true }).map(String).toSorted()
// As much of a picture as the server reads: a PNG's first lines, 256 px on each side.
const ICON = Buffer.from('89504e470d0a1a0a0000000d494844520000010000000100', 'hex')
const WITH_TERMS = { name: 'Acme', icon: 'art/_icon.png', support: { email: 'help@acme.example' }, legal: { terms: 'legal/terms.txt', privacy: 'legal/-privacy.md' } }

describe.skipIf(WINDOWS)('the brand in a copy', () => {
  // No installation has this name.
  const slug = 'brand-in-a-copy'
  const { signal } = new AbortController()

  // Everything this uses is inside `home`, the system's temporary folder too, so whatever a restore writes shows there.
  // A `docker` that makes a dump and reads it stands for the real one. It fails at all else, as when cleaning up after a
  // restore, which calls it by itself.
  beforeEach(() => {
    mkdirSync(join(home, 'tmp'))
    mkdirSync(join(home, 'bin'))
    writeFileSync(join(home, 'bin', 'docker'), '#!/bin/sh\ncase "$*" in *pg_dump*) printf dump ;; *pg_restore*) cat > /dev/null ;; *) exit 1 ;; esac\n', { mode: 0o755 })
    vi.stubEnv('TMPDIR', join(home, 'tmp'))
    vi.stubEnv('PATH', `${join(home, 'bin')}:${process.env.PATH}`)
    // The copies here are in the clear.
    vi.spyOn(Age, 'ready').mockResolvedValue(Age.prototype)
    vi.spyOn(Age.prototype, 'read').mockImplementation(async (file) => readFileSync(file))
    vi.spyOn(Age.prototype, 'decrypt').mockImplementation((file) => start('cat', [file], signal))
    vi.spyOn(Age.prototype, 'encrypt').mockImplementation(async (source, file, _keys, _signal, also = []) => {
      const chunks: Buffer[] = []
      for await (const chunk of source) { chunks.push(chunk) }
      const text = Buffer.concat(chunks).toString()
      for (const reader of also) { reader.end(text) }
      writeFileSync(file, text)
      return { plain: sum(text), cipher: sum(text) }
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  const copyWith = async (brand: Record<string, string | Buffer>): Promise<GoodCopy> => {
    const identity = newIdentity(slug)
    const installation = { id: identity.id, name: 'Acme', keyFingerprint: 'f'.repeat(64) }
    const log = RevocationLog.create(home, installation)
    const registry = { id: log.registry, ...markOf([]) }
    const manifest: Manifest = {
      format: 1, slug, takenAt: NOW, state: { installation, migrations: [], tables: {} }, registry, serverVersion: '18',
      files: { 'installation.env': identityText(identity), 'postgres-password': 'a'.repeat(64), 'settings.env': "POPOS_DOMAIN='chat.acme.example'\n", 'server.key': 'key' },
      brand: Object.fromEntries(Object.entries(brand).map(([name, body]) => [name, Buffer.from(body).toString('base64')])), database: sum('dump')
    }
    const put = async (kind: Kind, texts: Record<string, string>): Promise<GoodCopy> => await publish(join(home, slug), kind, NOW, async (dir) => {
      for (const [name, text] of Object.entries(texts)) { writeFileSync(join(dir, name), text) }
      return { slug, installation: identity.id, registry, files: Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, sum(text)])) }
    })
    await put('registry', { [REGISTRY_FILE]: readFileSync(log.path, 'utf-8') })
    return await put('backups', { [DATABASE_FILE]: 'dump', [MANIFEST_FILE]: JSON.stringify(manifest) })
  }
  const said = async (dryRun: boolean, { from = home, docker = emptyDocker }: { from?: string; docker?: Docker } = {}): Promise<string[]> => {
    const lines: string[] = []
    const say = (line: string): void => { lines.push(line) }
    const o = { slug, from, key: `AGE-SECRET-KEY-${'1'.repeat(59)}`, dryRun, root: join(home, 'root'), image: 'popos-server:test' }
    try {
      await restore(o, { docker, say, signal, env: {}, now: () => NOW })
    } catch (error) {
      say(`REFUSED: ${error instanceof Error ? error.message : 'without saying why'}`)
    }
    return lines
  }

  // The brand folder a restore makes, by path, read when it goes on to the volumes. This Docker stops it there.
  const restored = async (): Promise<Record<string, string>> => {
    const dir = join(layoutOf(join(home, 'root'), slug).restoring, 'brand')
    let brand: Record<string, string> = {}
    await said(false, {
      docker: async (args, o) => {
        if (args[0] === 'volume' && args[1] === 'create') { brand = Object.fromEntries(readdirSync(dir, { recursive: true }).map(String).filter((name) => statSync(join(dir, name)).isFile()).map((name) => [name, readFileSync(join(dir, name), 'latin1')])) }
        return await emptyDocker(args, o)
      }
    })
    return brand
  }

  it.each([
    ['a name this version refuses', { 'brand.json': '{"name":"Ac\u3164me"}' }, 'name has hidden characters (U+3164): write it again without them'],
    ['an icon that is no picture', { 'brand.json': '{"name":"Acme","icon":"art/icon.png"}', 'art/icon.png': '<svg/>' }, 'icon: art/icon.png is not a PNG'],
    ['a name this version refuses, and a document that is not there', { 'brand.json': '{"name":"Ac\u3164me","legal":{"terms":"legal/terms.txt"}}' }, 'name has hidden characters (U+3164): write it again without them'],
    ['a document no brand can have', { 'brand.json': '{"name":"Acme","legal":{"terms":"legal/terms.pdf"}}' }, 'legal.terms must be a file in legal/ (.md, txt)'],
    ['no brand.json', {}, 'brand.json: brand.json is not in BRAND_DIR'],
    ['a sign the terminal would obey', { 'brand.json': JSON.stringify({ name: 'Acme', '\u001B[2J': 1 }) }, '[2J is not a brand field']
  ])('is refused by the dry run and by the restore in the same words, with nothing written: %s', async (_, brand, why) => {
    const copy = await copyWith(brand)
    const before = everythingInHome()
    const dry = await said(true)
    expect(dry).toStrictEqual([
      `REFUSED: This checkout refuses the brand inside ${copy.dir}, and nothing inside a copy can be corrected. Restore it with a checkout of the version that made it, and correct the installation's brand before you update it. Nothing was restored. The brand's problems: ${why}`
    ])
    await expect(said(false)).resolves.toStrictEqual(dry)
    expect(everythingInHome()).toStrictEqual(before)
  })

  it('passes the dry run when the server would take it, with nothing written', async () => {
    await copyWith({ 'brand.json': '{"name":"Acme","legal":{"terms":"legal/terms.md"}}', 'legal/terms.md': 'Our terms' })
    const before = everythingInHome()
    const dry = await said(true)
    expect(dry.at(-1)).toContain('Everything opens and checks out')
    expect(dry.join('\n')).not.toContain('legal/terms.md')
    expect(everythingInHome()).toStrictEqual(before)
  })

  // Copies used to leave out documents in .txt and names that start with _ or -, and say nothing.
  it('is restored without the files it lacks, which both runs name, and with everything else', async () => {
    await copyWith({ 'brand.json': JSON.stringify(WITH_TERMS), 'legal/-privacy.md': 'Privacy' })
    const warning = `WARNING: the copy lacks art/_icon.png (icon), legal/terms.txt (legal.terms), which brand.json names. Those fields are left out of the restored brand. To have them back, put the files in ${join(home, 'root', slug, 'brand')}, name them in brand.json again and run npm run new-client -- ${slug} --root ${join(home, 'root')}`
    const before = everythingInHome()
    const dry = await said(true)
    expect(dry).toContain(warning)
    expect(dry.at(-1)).toContain('Everything opens and checks out')
    expect(everythingInHome()).toStrictEqual(before)
    await expect(said(false)).resolves.toContain(warning)
    const { 'brand.json': json = '', ...files } = await restored()
    expect(JSON.parse(json)).toStrictEqual({ name: 'Acme', support: { email: 'help@acme.example' }, legal: { privacy: 'legal/-privacy.md' } })
    expect(files).toStrictEqual({ 'legal/-privacy.md': 'Privacy' })
  })

  it('is restored as it was when a file that an earlier version copied has a name no brand.json can say', async () => {
    const brand = { 'brand.json': '{ "name": "Acme" }', 'art/a..b.png': 'old', [`legal/${'x'.repeat(90)}.md`]: 'old' }
    await copyWith(brand)
    const dry = await said(true)
    expect(dry.at(-1)).toContain('Everything opens and checks out')
    await expect(restored()).resolves.toStrictEqual(brand)
  })

  it.each(['art/icon.svg', 'legal/a..b.txt', 'legal/../../server.env', '../brand.json', '/etc/terms.md', 'legal/sub/terms.md', 'notes.txt', 'legal/\u001B[2J.txt', 'legal/\u009B2J.txt'])('is refused with a file no brand can have, and nothing is written: %j', async (name) => {
    const copy = await copyWith({ 'brand.json': '{"name":"Acme"}', [name]: 'x' })
    const before = everythingInHome()
    const refused = [`REFUSED: ${copy.dir} has a brand file it should not: ${JSON.stringify(name).replace('\u009B', '')}`]
    await expect(said(true)).resolves.toStrictEqual(refused)
    await expect(said(false)).resolves.toStrictEqual(refused)
    expect(everythingInHome()).toStrictEqual(before)
  })

  describe('that a run just made', () => {
    let [brandDir, copies, root] = ['', '', '']
    beforeEach(() => {
      brandDir = join(home, 'brand')
      copies = join(home, 'copies')
      root = join(home, 'installations')
    })

    // An installation with this brand, whose database and volumes answer.
    const backUp = async (brand: Record<string, string | Buffer>): Promise<{ ended: boolean; lines: string[] }> => {
      const identity = newIdentity(slug)
      const serverKey = Buffer.from('key').toString('base64')
      const installation = { id: identity.id, name: 'Acme', keyFingerprint: createHash('sha256').update('key').digest('hex') }
      const log = RevocationLog.create(home, installation)
      const { dir, identity: identityPath, settings } = layoutOf(root, slug)
      for (const folder of [dir, copies, join(brandDir, 'art'), join(brandDir, 'legal')]) { mkdirSync(folder, { recursive: true }) }
      for (const [name, body] of Object.entries(brand)) { writeFileSync(join(brandDir, name), body) }
      writeFileSync(identityPath, identityText(identity))
      writeFileSync(join(dir, 'postgres-password'), 'a'.repeat(64))
      writeFileSync(settings, `POPOS_INSTALLED='yes'\nPOPOS_DOMAIN='chat.acme.example'\nPOPOS_BRAND_DIR='${brandDir}'\n`)
      writeFileSync(join(dir, 'backup.env'), `POPOS_BACKUP_RECIPIENTS='age1${'q'.repeat(58)}'\nPOPOS_BACKUP_DIR='${copies}'\nPOPOS_BACKUP_SEND='/usr/bin/true'\n`)
      vi.mocked(atOnePoint).mockImplementation(async (_container, _signal, _env, dump) => await dump('1-1', { state: { installation, migrations: [], tables: {} }, registry: log.registry, serverVersion: '18' }))
      const docker: Docker = async (args) => {
        if (args[0] === 'volume') { return (['state', 'revocations'] as const).map((name) => `${volumeName(slug, name)}\t${identity.id}`).join('\n') }
        return args.at(-1) === '/from/server.key' ? serverKey : readFileSync(log.path, 'utf-8').trim()
      }
      const lines: string[] = []
      const ended = await runBackup(slug, root, { docker, say: (line) => { lines.push(line) }, signal, env: process.env, now: () => NOW })
      return { ended, lines }
    }
    const status = (): string[] => {
      const lines: string[] = []
      runStatus(slug, root, 24, { say: (line) => { lines.push(line) }, now: () => NOW })
      return lines
    }

    it('has every file brand.json names, and is restored with them', async () => {
      const { ended, lines } = await backUp({ 'brand.json': JSON.stringify(WITH_TERMS), 'art/_icon.png': ICON, 'legal/terms.txt': 'Terms', 'legal/-privacy.md': 'Privacy' })
      expect(ended).toBeTruthy()
      expect(lines.join('\n')).not.toContain('lacks')
      expect(status().join('\n')).not.toContain('lacks')
      const dry = await said(true, { from: copies })
      expect(dry.at(-1)).toContain('Everything opens and checks out')
      expect(dry.join('\n')).not.toContain('lacks')
    })

    it('keeps the database and fails when the brand folder lacks a file, says which one, and is restored without it', async () => {
      const { ended, lines } = await backUp({ 'brand.json': JSON.stringify(WITH_TERMS), 'art/_icon.png': ICON, 'legal/-privacy.md': 'Privacy' })
      expect(ended).toBeFalsy()
      expect(lines).toContain(`WARNING: this backup lacks legal/terms.txt, which brand.json names. It isn't in ${brandDir} under that exact name, or it is a link or too big: an icon goes up to 256 KB and a document up to 64 KB. The rest is safe, and a restore would leave it out. The server would not start again without it either: put it back and run this again`)
      expect(lines).toContain(`Sent off this host: ${slug}/backups/${copyName(NOW)}`)
      expect(status()).toContain(LACKS_TERMS)
      const dry = await said(true, { from: copies })
      expect(dry.join('\n')).toContain('WARNING: the copy lacks legal/terms.txt (legal.terms)')
      expect(dry.at(-1)).toContain('Everything opens and checks out')
    })

    it.each([
      ['has a name this version refuses', '{"name":"Ac\u3164me"}'],
      ['has a document that no brand can name', '{"name":"Acme","legal":{"terms":"legal/terms.pdf"}}'],
      ['is not JSON', '{"name":']
    ])('is made as before when brand.json %s', async (_, json) => {
      const { ended, lines } = await backUp({ 'brand.json': json })
      expect(ended).toBeTruthy()
      expect(lines.join('\n')).not.toContain('lacks')
    })
  })
})

describe('what a restore says was taken away', () => {
  const at = { backup: NOW - DAY, registry: NOW, people: NOW }

  it('is each person by name, and what was cut beyond what they lost', () => {
    const text = reportText({
      removed: ['Ana', 'Davi'], suspended: ['Eva'], noSuspended: false, stillSuspended: ['Fabi'], purged: ['Davi'], demoted: ['Bia'], agents: ['Leo'], teams: ['Vendas'], noTeams: false, members: ['create_channels'],
      cut: [{ name: 'Caio\u001b[2J', permissions: ['invite_members', 'manage_members'], more: ['invite_members'], sees: true, still: ['Lia', 'geral'], teams: [{ name: 'Suporte', in: true }, { name: 'Campo', in: false }], folders: [{ path: 'Contracts', now: null }, { path: 'Plans/2026', now: 'view' }] }]
    }, at)
    expect(text).toContain('  removed: Ana, Davi\n  suspended: Eva. They get no link: whoever reactivates them in the app hands them one\n  personal data erased: Davi\n  no longer admins: Bia\n  archived agents: Leo\n  deleted teams: Vendas\n  every member may no longer: create_channels\n')
    expect(text).toContain('Caio[2J: may no longer invite_members, manage_members; sees fewer agents and channels; teams Suporte (no longer manages), Campo (left); folders Contracts (closed now), Plans/2026 (only views now). They still had invite_members, Lia, geral another way')
    expect(text).toContain('Still suspended, as in the backup, though active later: Fabi')
    expect(text).not.toContain('CHECK')
  })

  it('does not claim that teams were deleted when the list was made before there were any', () => {
    const none = { removed: [], suspended: [], noSuspended: false, stillSuspended: [], purged: [], demoted: [], agents: [], members: [], cut: [] }
    expect(reportText({ ...none, teams: ['Vendas'], noTeams: true }, at)).toMatch(/deleted teams: Vendas\. The list was made by a checkout from before teams.*make them again/)
    expect(reportText({ ...none, teams: [], noTeams: true }, at)).not.toContain('before teams')
  })

  it('reads a report from an image older than this checkout', () => {
    // As the versions before teams, and before `still`, wrote it.
    const cut = [{ name: 'Caio', permissions: [], more: [], sees: true, folders: [] }]
    const old = JSON.parse(JSON.stringify({ removed: [], purged: [], demoted: [], agents: [], members: [], cut })) as Parameters<typeof reportText>[0]
    expect(reportText(old, at)).toContain('  Caio: sees fewer agents and channels\n')
  })

  it('never reads a list or an image from before suspensions as nobody being suspended', () => {
    const none = { removed: [], purged: [], demoted: [], agents: [], teams: [], noTeams: false, members: [], cut: [] }
    expect(reportText({ ...none, suspended: [], noSuspended: true, stillSuspended: [] }, at)).toMatch(/CHECK before letting anyone in: the list was made by a checkout from before accounts could be suspended/)
    expect(reportText(none as unknown as Parameters<typeof reportText>[0], at)).toMatch(/CHECK before letting anyone in: this image is from before accounts could be suspended/)
    expect(reportText({ ...none, suspended: [], noSuspended: false, stillSuspended: [] }, at)).not.toContain('CHECK')
  })

  it('is that nobody knows, and what to look at, without a list of who may do what', () => {
    const text = reportText(undefined, { ...at, people: undefined })
    for (const kind of [/CHECK before letting anyone in/, /removed/, /admins/, /permissions cut from a role/, /stopped seeing/, /out of a team/, /folders closed/, /archived/, /moved to a narrower folder/]) expect(text).toMatch(kind)
  })
})

describe('the commands', () => {
  it('refuse Windows before doing anything', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((name) => [name, process.listeners(name)] as const)
    const [umask, error, ran] = [process.umask(), vi.spyOn(console, 'error').mockImplementation(() => undefined), vi.fn()]
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      await command('usage', async () => ran())
      expect(process.exitCode).toBe(1)
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Linux or macOS'))
      expect(ran).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      process.exitCode = undefined
      process.umask(umask)
      error.mockRestore()
      for (const [name, before] of handlers) for (const listener of process.listeners(name)) if (!before.includes(listener)) process.off(name, listener)
    }
  })
})

describe('keys and folders', () => {
  const secret = `AGE-SECRET-KEY-1${'Q'.repeat(58)}`

  it('takes the public key on the host, and the private one only as a file or on standard input', async () => {
    expect(() => checkRecipient(secret)).toThrow(/private key/)
    expect(() => checkRecipient('ssh-ed25519 AAAA')).toThrow(/starts with age1/)
    const file = join(home, 'key')
    writeFileSync(file, `# created: today\n${secret}\n`)
    const none = (): Promise<string> => Promise.reject(new Error('not asked for'))
    for (const args of [['--key', secret], [`--key=${secret}`], ['--key', file, secret], ['--kee', secret]]) {
      const refused = await parseOptions(['acme', '--from', home, ...args], none).then(() => undefined, (e: Error) => e.message)
      expect(refused).toMatch(/never goes on the command line/)
      expect(refused).not.toContain(secret)
    }
    expect((await parseOptions(['acme', '--from', home, '--key', file], none)).key).toBe(readFileSync(file, 'utf8'))
    expect((await parseOptions(['acme', '--from', home, '--key', '-'], () => Promise.resolve(secret))).key).toBe(secret)
    expect(() => checkKey('-----BEGIN AGE ENCRYPTED FILE-----')).toThrow(/passphrase/)
    expect(() => checkKey('nothing')).toThrow(/not an age private key/)
  })

  it('keeps copies out of Git and out of the installations', () => {
    const root = join(home, 'root')
    mkdirSync(join(root, 'acme'), { recursive: true })
    expect(() => checkDir(join(root, 'acme'), root)).toThrow(/cannot share/)
    for (const name of ['..copies', 'copies']) {
      mkdirSync(join(root, name))
      expect(() => checkDir(join(root, name), root), name).toThrow(/cannot share/)
      mkdirSync(join(home, name))
      expect(checkDir(join(home, name), root)).toBe(join(home, name))
    }
    expect(() => checkDir('copies', root)).toThrow(/full path/)
    expect(() => checkDir(join(home, 'gone'), root)).toThrow(/exists/)
    mkdirSync(join(home, 'repo', '.git'), { recursive: true })
    expect(() => checkDir(join(home, 'repo'), root)).toThrow(/Git checkout/)
  })

  it('copies from a brand folder only what the server reads', () => {
    for (const dir of ['art', 'legal', '.git']) mkdirSync(join(home, dir))
    const taken = ['art/-acme.png', 'art/_acme.png', 'art/acme.png', 'brand.json', 'legal/_vendors.txt', 'legal/terms.md', 'legal/terms.txt']
    for (const name of [...taken, 'art/acme.psd', 'art/a..b.png', 'art/notes.txt', 'legal/terms.pdf', 'legal/.hidden.txt', '.git/config', 'notes.txt']) writeFileSync(join(home, name), name)
    symlinkSync('/etc/hosts', join(home, 'legal', 'privacy.md'))
    writeFileSync(join(home, 'legal', 'privacy.txt'), Buffer.alloc(256 * 1024 + 1))
    expect(Object.keys(brandFiles(home))).toEqual(taken)
  })
})
