import { readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'

// What the phone apps call against what the server answers. The server has one list: the root's
// test/fixtures/tucano-rpc.json, which test/postgres-web-chat.test.ts holds to the running server.
//
// It reads the source and draws no screen, so it doesn't see:
// - a `serves` that names the wrong method, or whose answer hides nothing;
// - a gate gone from a file that asks about the same method somewhere else;
// - a new name that isn't one of Tucano's and reaches one of the PASSED_ON calls in a variable.

/**
 * What the apps still call and the server doesn't answer, by the issue that will replace it. A new
 * absent method fails here, and so does one that no longer belongs: each issue takes its own out.
 */
const EXCEPTIONS: Record<string, string[]> = {
  '#150 push notifications': ['setPush'],
}

/** The exceptions that no `serves` names, by why. Any other has to be asked about in both apps. */
const UNGATED: Record<string, string[]> = {}

/** The exceptions with a way in from more than one file: each of these files has to ask. */
const WAYS_IN: Record<string, Record<string, string[]>> = {
  iPhone: {
    setPush: ['Chat.swift', 'FirstSteps.swift', 'Root.swift', 'Store.swift'],
  },
  Android: {
    setPush: ['Chat.tsx', 'More.tsx', 'StartFirstSteps.tsx', 'Store.ts', 'Today.tsx'],
  },
}

/**
 * The calls whose method isn't written there: the wrappers of the Store and the Link. A new one
 * hides its names from this test: write the name in the call, or add the place here once you know
 * what goes through it.
 */
const PASSED_ON: Record<string, string[]> = {
  iPhone: [
    'FormDrafts.swift: request(kind.receipt)', // The routine and skill receipts are checked below.
    'HistoryQuery.swift: ServerCall(request.method)', // Keeps the method and adds the continuation cursor.
    'Link.swift: call(method)',
    'RoutineDesk.swift: request(method)', // Forwards the temporary draft's requests unchanged, checked below.
    'ServerCall.swift: call(c.method)', 'ServerCall.swift: call(c.method)',
    'Store.swift: act(call.method)', // undoWikiChange supplies ServerCall.wikiUndoChange.
    'Store.swift: act(method)',
    'Store.swift: call($0)', // HistoryQuery supplies olderMessages or threadMessages via ServerCall.
    'Store.swift: call(message)', 'Store.swift: call(message)', 'Store.swift: call(method)', 'Store.swift: call(method)', 'Store.swift: perform(call.method)',
    'Store.swift: request(call.method)', 'Store.swift: request(call.method)', 'Store.swift: request(method)', 'Store.swift: request(method)',
    'Store.swift: request(method)', // FormDrafts passes beginFormSave, routineMade or skillMade.
    'Store.swift: request(method)', 'Unconfirmed.swift: request(call)', 'WikiDesk.swift: request(call)',
  ],
  Android: [
    'Store.ts: act(method)', 'Store.ts: call(method)', 'Store.ts: call(method)', 'Store.ts: request(method)', 'Store.ts: request(method)',
  ],
}

/** Only a server on PostgreSQL answers these, and no `serves` names them: why a Tucano without a list is never asked. */
const REACHED: Record<string, string[]> = {
  'in the AI accounts, which open with aiSettings, or with myAiAccounts to who once connected one': [
    'aiAccountSignIn', 'cancelAiAccount', 'checkAiProvider', 'connectAiAccount', 'connectAiProvider', 'finishAiAccount', 'removeAiAccount',
    'removeAiProvider', 'renameAiAccount', 'setAiAccountAudience', 'setAiDefault', 'signInAiAccount',
  ],
  'in the memories of an agent, which open with agentMemories': ['editAgentMemory', 'removeAgentMemory'],
  'in the first setup and the arrival, which the server itself opens': ['endArrival', 'putOffFirstSetup'],
  'read beside the cancelling of an invite, which then only says less': ['peopleAndRoles'],
  'read with no button, and nothing is said when it is refused': ['listSkills', 'myAccess'],
}

/** Asked about and never called: answered only while the server can do something else, by what it says. */
const SIGNS: Record<string, string> = { myEmail: 'the server sends email' }

type Inventory = { sameName: string[]; forkOnly: string[]; forkOptional: Record<string, string[]>; areas: Record<string, string[]> }

const mobile = join(__dirname, '../../../..')
const inventory: Inventory = JSON.parse(readFileSync(join(mobile, '../test/fixtures/tucano-rpc.json'), 'utf8'))
const answered = new Set([...inventory.sameName, ...inventory.forkOnly, ...Object.values(inventory.forkOptional).flat()])
const inherited = new Set(Object.values(inventory.areas).flat().filter((name) => !answered.has(name)))

function sources(folder: string, extension: RegExp): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((path) => extension.test(path) && !/__tests__|__preview__|generated/.test(path))
    .map((path) => join(folder, path))
}

const GATE = /\b(?:serves|methods\.all)\(([^()]*)\)/g
const NAME = /(["'`])([A-Za-z][A-Za-z0-9]*)\1/g
const CALL = /\b(request|call|perform|act|ServerCall)(?:<[^()]*?>)?\(/g
/** The first argument, when it is the whole name. */
const WRITTEN = /^\s*(["'`])([A-Za-z][A-Za-z0-9]*)\1\s*[,)]/
/** `func call(`, and in TypeScript `call(method: string` or `request(req) {`. */
const DEFINED = { before: /\bfunc $/, after: /^(?:\w+\??:|\w+\) \{)/ }
/**
 * Same words, not the server's methods: others' functions, and calls with nothing to name one. One that starts with a
 * dot (`request(.leave)`) is one of the iPhone's ServerCall, which names it where it is written.
 */
const ELSEWHERE = { before: /\b(?:hasOwnProperty|http|Http\.default)\.$/, after: /^\s*(?:\)|\.\w)/ }

const names = (code: string): string[] => [...code.matchAll(NAME)].map((found) => found[2])

function read(files: string[]) {
  const called = new Set<string>()
  const gates = new Map<string, Set<string>>()
  const passedOn: string[] = []
  for (const path of files) {
    const file = basename(path)
    const text = readFileSync(path, 'utf8')
    for (const gate of text.matchAll(GATE)) for (const name of names(gate[1])) gates.set(name, (gates.get(name) ?? new Set()).add(file))
    // A gate names a method without calling it.
    const code = text.replace(GATE, '')
    for (const call of code.matchAll(CALL)) {
      const before = code.slice(Math.max(0, call.index - 30), call.index)
      const after = code.slice(call.index + call[0].length)
      if ([ELSEWHERE, DEFINED].some((other) => other.before.test(before) || other.after.test(after))) continue
      const written = WRITTEN.exec(after)
      if (written) called.add(written[2])
      else passedOn.push(`${file}: ${call[1]}(${after.trimStart().split(/[,)\n]/, 1)[0]})`)
    }
    // The name may reach the call through a variable (`method = … ? "one" : "another"`).
    for (const name of names(code)) if (inherited.has(name)) called.add(name)
  }
  return { called, gates, passedOn: passedOn.sort() }
}

/** What each app says only a server on PostgreSQL answers. */
const LISTED_ONLY = Object.entries({ iPhone: 'ios/Core/Sources/TucanoCore/Served.swift', Android: 'android/src/core/Served.ts' }).map(([app, path]) => {
  const list = /\b(?:listedOnly|LISTED_ONLY)\b[^=\n]*= (?:new Set\()?\[([^\]]*)\]/.exec(readFileSync(join(mobile, path), 'utf8'))
  return [app, names(list?.[1] ?? '')] as const
})
const onlyPostgres = new Set([...inventory.forkOnly, ...Object.values(inventory.forkOptional).flat()])

it('the temporary routine editor forwards the draft method and parameters unchanged', () => {
  const desk = readFileSync(join(mobile, 'ios/Core/Sources/TucanoCore/RoutineDesk.swift'), 'utf8')
  expect(desk).toMatch(/drafts \?\? \.transient \{\s*method, params in\s+try await line\.request\(method, params\)\s*\}/)
})

it('the iPhone asks for a save window and each receipt only when listed', () => {
  const forms = readFileSync(join(mobile, 'ios/Core/Sources/TucanoCore/FormDrafts.swift'), 'utf8')
  expect(forms).toMatch(/case routine, skill\s+var receipt: String \{ rawValue \+ "Made" \}/)
  expect(forms).toMatch(/guard methods\.all\(\["beginFormSave"\]\) else \{ return UUID\(\)\.uuidString \}\s+guard case \.string\(let id\)\? = try await request\("beginFormSave", \[:\]\)/)
  expect(forms).toMatch(/guard methods\.all\(\[kind\.receipt\]\) else \{ throw FormError\.unavailable \}\s+switch try await request\(kind\.receipt, \["clientId": \.string\(id\)\]\)/)
  const iphone = LISTED_ONLY.find(([app]) => app === 'iPhone')?.[1]
  for (const method of ['beginFormSave', 'routineMade', 'skillMade']) {
    expect(onlyPostgres.has(method)).toBe(true)
    expect(iphone).toContain(method)
  }
})

const apps = {
  iPhone: read([...sources(join(mobile, 'ios/Tucano'), /\.swift$/), ...sources(join(mobile, 'ios/Core/Sources'), /\.swift$/)]),
  Android: read(sources(join(mobile, 'android/src'), /\.tsx?$/)),
}

const exceptions = Object.values(EXCEPTIONS).flat().sort()

describe.each(Object.entries(apps))('the methods the %s app calls', (app, { called, gates, passedOn }) => {
  it('are found in its source', () => {
    expect(called.size).toBeGreaterThan(60)
    expect(called).toContain('snapshot')
  })

  it('are written in the call, but for the wrappers', () => {
    expect(passedOn).toEqual(PASSED_ON[app])
  })

  it('are answered by the server, but for the exceptions', () => {
    expect([...called].filter((name) => !answered.has(name)).sort()).toEqual(exceptions)
  })

  it('are asked about when the server lacks them', () => {
    expect(exceptions.filter((name) => !gates.has(name))).toEqual(Object.values(UNGATED).flat().sort())
  })

  it('are asked about by each way in', () => {
    const many = exceptions.filter((name) => (gates.get(name)?.size ?? 0) > 1)
    expect(Object.fromEntries(many.map((name) => [name, [...gates.get(name)!].sort()]))).toEqual(WAYS_IN[app])
  })

  it('are asked about when only a server on PostgreSQL has them', () => {
    expect([...called].filter((name) => onlyPostgres.has(name) && !gates.has(name)).sort()).toEqual(Object.values(REACHED).flat().sort())
  })

  it('are the ones its screens ask about', () => {
    expect([...gates.keys()].filter((name) => !called.has(name))).toEqual(Object.keys(SIGNS))
    expect(Object.keys(SIGNS).filter((name) => !answered.has(name))).toEqual([])
  })
})

// Not the other way round: a new method of the server, which no app calls yet, doesn't have to touch the apps.
describe.each(LISTED_ONLY)('what the %s app keeps from a Tucano without a list', (app, kept) => {
  it('is what the inventory gives to PostgreSQL alone', () => {
    expect(kept.length).toBeGreaterThan(60)
    expect(kept.filter((name) => !onlyPostgres.has(name))).toEqual([])
  })

  it('has every such method the app calls or asks about', () => {
    const { called, gates } = apps[app as keyof typeof apps]
    expect([...called, ...gates.keys()].filter((name) => onlyPostgres.has(name) && !kept.includes(name))).toEqual([])
  })
})

const INVITING = ['closeSharedInvite', 'createSharedInvite', 'invitePerson', 'myEmail', 'openInvites', 'renewInvite', 'revokeInvite', 'sharedInvite', 'teams']

/** Rights the server never said, written by a screen: its own, or a form opened on the role alone. */
const GUESSED = /\bInviteRights\((?!\))|setOpened\((?!form\))|opened = (?!(?:rights|opened)\b)\S/

/** What the iPhone's screens ask of the core, which has the tests: that they ask, and not that they draw it well. Android's are run (Invites.test.ts). */
const WIRED: Record<string, RegExp> = {
  'cancelling takes the invite back': /role: \.destructive\) \{ cancel\(i\) \}[\s\S]*func cancel\([^{]*\{\s+Task \{\s+do \{\s+switch try await desk\.revoke\(i\) \{\s+case \.gone: store\.problem = [^\n]*Nada foi cancelado[^\n]*\s+case \.closed: store\.problem = [^\n]*Este convite já não está aberto[^\n]*\s+case \.unsure: store\.problem = doubt\s+case \.joined\(let names\): store\.problem = [^\n]*Quem entrou depois[^\n]*\\\(names\.joined\(separator: ", "\)\)[^\n]*\n/,
  'cancelling or turning off with no way to know how it ended is said as a doubt': /var doubt: String \{ String\(localized: "Não deu para saber se deu certo\. Confira a lista antes de tentar de novo\."\) \}/,
  'what the person sees is asked': /let scoped = draft\.asksAccess\(opened\)[\s\S]*if scoped \{ access\(/,
  'the address is asked of whoever invites, and the no about it stays beside it': /asksEmail: store\.serves\("myEmail"\)[\s\S]*field\("E-mail", \\\.email[\s\S]*if let emailError \{ Text\(verbatim: emailError\)[\s\S]*if aboutEmail\(error\) \{ emailError = words\(error\) \}/,
  'the form waits for the live snapshot and the rights': /access\.form\(store\.me, loaded: store\.loaded\)[\s\S]*onChange\(of: form, initial: true\) \{ if opened == nil, case \.open\(let rights\) = form/,
  'the rights are read again at the news': /\.task\(id: Moment\(people: store\.peopleRevision, invites: store\.invitesRevision\)\) \{ await access\.read\(store\) \}/,
  'signed out, the rights go': /\.closedOut\(store\) \{ access\.close\(\) \}/,
  'signed out, the form and its link go': /\.closedOut\(store\) \{ dismiss\(\) \}[\s\S]*\.closedOut\(store\) \{ desk\.close\(\) \}/,
  'signed out, the list and its links go': /\.closedOut\(store\) \{ desk\.close\(\); canceling = nil \}/,
  'a link closed brings the next': /onDismiss: \{ if let shown \{ desk\.sent\(shown\) \}; show\(desk\.sheet\(showing: nil\)\) \}/,
  'a link gone closes its sheet': /onChange\(of: desk\.link\?\.id\) \{ show\(desk\.sheet\(showing: ready\)\) \}/,
  'out of the right to make it, a link goes': /switch many \? shared\.face : desk\.face \{\s+case \.form: form\s+case \.link\(let made\): InviteReady\(ready: made, several: many\)\n[\s\S]*onChange\(of: now, initial: true\) \{ _, rights in desk\.follow\(rights\) \}[\s\S]*onChange\(of: rights, initial: true\) \{ _, now in desk\.follow\(now\) \}/,
  'a link copied leaves the clipboard on its own': /setItems\([^\n]*ready\.link[^\n]*\s+options: \[\.expirationDate: Date\(timeIntervalSinceNow: InviteLimits\.copied\)\]\)/,
  'and the sheet says for how long, until it closes': /\{ expires = true \}\s+AccessibilityNotification\.Announcement\(lasts\)\.post\(\)[\s\S]*if expires \{\s+Text\(lasting\)[\s\S]*var lasting: String \{ String\(localized: "O link copiado fica \\\(InviteLimits\.copiedMinutes\) minutos na área de transferência\."\) \}/,
  'a screen reader hears whose invite it is': /spoken\(String\(localized: "Gerar outro link"\), i\)[\s\S]*spoken\(String\(localized: "Cancelar convite"\), i\)/,
  'an invite whose code can not go says what to do, by what this person may, before anything of its email':
    /ForEach\(i\.marks, id: \\\.self\) \{ Pill\(text: mark\(\$0\), color: Theme\.warn\) \}[\s\S]*if renews\(i\) \{\s+Button\("Gerar outro link"\)[\s\S]*func renews\([^\n]*\{ rights\.renews\(i\) && store\.serves\("renewInvite"\) \}[\s\S]*case \.expired: String\(localized: "Vencido"\)\s+case \.needsAnother: String\(localized: "Precisa de outro link"\)\s+case \.mailFailed: String\(localized: "Envio não confirmado"\)[\s\S]*switch i\.note\(renews: renews\(i\)\) \{\s+case \.makeAnother: [^\n]*não está enviando e-mail\. Gere outro link"[^\n]*\s+case \.needsAnother: [^\n]*não está enviando e-mail"[^\n]*\s+case \.mail\(\.sent\): [^\n]*"E-mail enviado"/,
  'the marks of an invite go below a title that leaves no room for them, read after it wherever they are':
    /ViewThatFits\(in: \.horizontal\) \{\s+HStack\(spacing: 8\) \{ name; Spacer\(minLength: 4\); marks \}\s+VStack\(alignment: \.leading, spacing: 8\) \{\s+name\s+if !i\.marks\.isEmpty \{\s+ViewThatFits\(in: \.horizontal\) \{\s+HStack\(spacing: 8\) \{ marks \}\s+VStack\(alignment: \.leading, spacing: 8\) \{ marks \}[\s\S]*heading\(i\)\s+AddressText\(line\(i\)\)/,
  'the link says what it gives': /said\(ready\.summary\)/,
  'the link for several people is read at the news, by whoever may, and goes when they sign out':
    /let asks = rights\?\.shares == true && store\.serves\("sharedInvite"\)[\s\S]*\.onChange\(of: rights, initial: true\) \{ shared\.follow\(\$1\) \}\s+\.task\(id: Moment\(people: store\.peopleRevision, invites: store\.invitesRevision, asks: asks\)\) \{ if asks \{ await shared\.read\(\) \} \}\s+\.closedOut\(store\) \{ shared\.close\(\) \}/,
  'the form and the card of the people follow it': /\.sharedInvite\(shared, store, now\)[\s\S]*\.sharedInvite\(shared, store, rights\)\s+\.closedOut\(store\) \{ making = false; turningOff = nil \}/,
  'one is asked whom to bring only where a link can be made': /if many \|\| \(shared\.state\?\.available == true && store\.serves\("createSharedInvite"\)\) \{ kinds \}[\s\S]*on: !many\) \{ many = false \}[\s\S]*on: many\) \{ many = true \}/,
  'a link for several people is of members, and says what it does before it is made':
    /let draft = many \? self\.draft\.forSeveral : self\.draft\n[\s\S]*if many \{ notes\(link, several\) \}[\s\S]*func notes\([^\n]*\n\s+Section \{\s+Text\("Quem tiver este link entra no servidor\. Mande só para quem deve estar aqui\."\)/,
  'it takes the place of the one on screen, and of no other':
    /let link = shared\.state\?\.link\n[\s\S]*if many \{\s+SavingButton\("Criar link", busy: busy, disabled: several != nil\) \{ makeShared\(replacing: link\) \}[\s\S]*if let link \{\s+Text\("O link que está valendo para[^\n]*\s+Text\(sharedLine\(link, store\)\)[\s\S]*shared\.make\(draft, opened: opened, now: now, here: here, seen: link\)/,
  'a lost answer is said, and heard, as no refusal': /\n {8}\.announces\(shared\.unsure && !shared\.sending \? Self\.sharedDoubt : nil\)\n[\s\S]*if shared\.unsure \{ Text\(verbatim: Self\.sharedDoubt\)[\s\S]*try await shared\.make\([\s\S]*\} catch \{ store\.problem = words\(error\) \}/,
  'without email, one is told why there is no such link': /if shared\.state\?\.available == false \{ Text\(verbatim: needsMail\)/,
  'why it stopped is said': /if let ended = shared\.state\?\.ended \{ Text\(stopped\(ended\)\)/,
  'turning it off asks first, about the one there is now':
    /turningOff\?\.id == shared\.state\?\.link\?\.id[\s\S]*isPresented: asking[^\n]*\n\s+Button\("Desligar link", role: \.destructive\) \{ turnOff\(link\) \}[\s\S]*Button\("Desligar link"\) \{ turningOff = link \}[\s\S]*if try await shared\.turnOff\(link\) == \.unsure \{ store\.problem = doubt \}\s+\} catch \{ store\.problem = words\(error/,
  'another one opens the form on it': /\.sheet\(isPresented: \$making\) \{ InviteMaker\(several: true\) \}/,
}

// The iPhone's screens and its Store have no tests: what they must not lose, by their source.
describe.each([
  ['iPhone', 'ios/Tucano/Invites.swift', 'ios/Core/Sources/TucanoCore', /\b(?:print|debugPrint|dump|NSLog|os_log|Logger)\s*\(/],
  ['Android', 'android/src/screens/Invites.tsx', 'android/src/core', /\bconsole\s*\./],
] as const)('inviting, in the %s app', (app, screen, core, log) => {
  const extension = app === 'iPhone' ? 'swift' : 'ts'
  const files = [screen, `${core}/Invites.${extension}`, `${core}/InviteDesk.${extension}`, `${core}/InviteAccess.${extension}`, `${core}/SharedInvites.${extension}`, `${core}/SharedInviteDesk.${extension}`].map((path) => readFileSync(join(mobile, path), 'utf8'))

  it('asks about each method it leads to', () => {
    expect(INVITING.filter((name) => !apps[app].gates.has(name))).toEqual([])
  })

  it('writes to no log', () => {
    expect(files.filter((text) => log.test(text))).toEqual([])
  })

  it('guesses no rights', () => {
    expect(GUESSED.exec(files[0])?.[0]).toBeUndefined()
  })
})

it('a link for several people lets in as many as the server says, in both apps', () => {
  const most = (path: string, how: RegExp) => how.exec(readFileSync(join(mobile, path), 'utf8'))?.[1]
  const server = most('../src/shared/shared-invite.ts', /SHARED_INVITE_MOST = (\d+);/)
  expect(server).toBeDefined()
  expect(most('android/src/core/SharedInvites.ts', /SHARED_INVITE_MOST = (\d+);/)).toBe(server)
  expect(most('ios/Core/Sources/TucanoCore/SharedInvites.swift', /let most = (\d+)\n/)).toBe(server)
})

it("inviting, the iPhone's screens do what the core decides", () => {
  const screen = readFileSync(join(mobile, 'ios/Tucano/Invites.swift'), 'utf8')
  expect(Object.keys(WIRED).filter((what) => !WIRED[what]!.test(screen))).toEqual([])
  expect(screen).not.toMatch(/UIPasteboard\.general\.(?:url|string) = /)
})

// The phone's language may be another one. Android's follow the app's by themselves (L10n.locale).
it("inviting, the iPhone's screens say every date in the language of the account", () => {
  const screen = readFileSync(join(mobile, 'ios/Tucano/Invites.swift'), 'utf8')
  const dates = screen.split('\n').filter((line) => /\.(?:said|formatted)\(|DateFormatter|style: \.(?:date|time|relative)/.test(line))
  expect(dates).toHaveLength(2)
  expect(dates.filter((line) => !line.includes('.said('))).toEqual([])
})

it.each([
  ['iPhone', 'ios/Tucano/People.swift', /if let rights = access\.rights\(store\.me\), rights\.shares, store\.serves\("sharedInvite"\) \{ SharedInviteCard\(store: store, rights: rights\) \}/],
  ['Android', 'android/src/screens/People.tsx', /\{rights\?\.shares === true && store\.serves\('sharedInvite'\) \? <SharedInviteCard rights=\{rights\} \/> : null\}/],
])('Pessoas, in the %s app, shows the link for several people to whoever may know of it', (_, path, how) => {
  expect(readFileSync(join(mobile, path), 'utf8')).toMatch(how)
})

// The page of an invite opens the app by popos://connect (src/shared/servers.ts).
it("the button on an invite's page opens both apps, as the system is told at build time", () => {
  const said = (path: string): string => readFileSync(join(mobile, path), 'utf8')
  const { expo } = JSON.parse(said('android/app.json')) as { expo: { android: { intentFilters: unknown[] } } }
  expect(expo.android.intentFilters).toContainEqual({ action: 'VIEW', category: ['DEFAULT', 'BROWSABLE'], data: { scheme: 'popos', host: 'connect' } })
  expect(said('ios/project.yml')).toMatch(/CFBundleURLSchemes: \[tucano, popos\]/)
})

// CopiedLink.ts decides by these; the time of day, which the person can set, says nothing of how long it has been there.
it("on Android, a copied link carries when it was copied by the clock that no one sets, and which start of the phone's", () => {
  const pin = readFileSync(join(mobile, 'android/modules/tucano-pin/android/src/main/java/sh/tucano/pin/TucanoPinModule.kt'), 'utf8')
  expect(pin).toMatch(/private fun now\(\) = Moment\(\s+SystemClock\.elapsedRealtime\(\),\s+Settings\.Global\.getInt\([^\n]*Settings\.Global\.BOOT_COUNT, 0\),\s+\)/)
  expect(pin).toMatch(/putBoolean\(COPIED_LINK, true\)\s+putLong\(COPIED_AT, now\.at\)\s+putInt\(COPIED_BOOT, now\.boot\)/)
  expect(pin).toMatch(/takeIf \{ it\.getBoolean\(COPIED_LINK\) \}\?\.let \{ Moment\(it\.getLong\(COPIED_AT, -1\), it\.getInt\(COPIED_BOOT, -1\)\) \}/)
  expect(pin).toMatch(/if \(copiedLink\(\) == Moment\(at\.toLong\(\), boot\)\) \{\s+if [^\n]*clearPrimaryClip\(\)/)
  expect(pin).not.toMatch(/\.timestamp|currentTimeMillis/)
})

// What a network that comes back does is the Core's to say (LineWait.test.ts), and when it is listened to, the Store's (ComingBack.test.ts).
it('on Android, the app hears each network the phone gets, and that it has none, only while someone listens', () => {
  const said = (path: string): string => readFileSync(join(mobile, 'android', path), 'utf8')
  const native = said('modules/tucano-pin/android/src/main/java/sh/tucano/pin/TucanoPinModule.kt')
  expect(native).toMatch(/OnStartObserving\("onNetwork"\) \{ watchNetwork\(\) \}\s+OnStopObserving\("onNetwork"\) \{ leaveNetwork\(\) \}\s+OnDestroy \{ leaveNetwork\(\) \}/)
  expect(native).toMatch(/fun onAvailable\(network: Network\) = sendEvent\("onNetwork", mapOf\("network" to network\.networkHandle\.toString\(\)\)\)/)
  expect(native).toMatch(/fun onLost\(network: Network\) = sendEvent\("onNetwork", mapOf\("network" to null\)\)/)
  expect(native).toMatch(/registerDefaultNetworkCallback\(callback\) \}\.isSuccess\) watching = callback/)
  expect(native).toMatch(/watching\?\.let \{ runCatching \{ connectivity\.unregisterNetworkCallback\(it\) \} \}\s+watching = null/)
  expect(said('modules/tucano-pin/index.ts')).toMatch(/addListener\('onNetwork', \(e\) => heard\(e\.network \?\? null\)\);\s+return \(\) => sub\.remove\(\);/)
  expect(said('src/app/Platform.ts')).toMatch(/\n {2}Network\.watch = TucanoPin\.watchNetwork;\n/)
  expect(JSON.parse(said('app.json')).expo.android.permissions).toContain('android.permission.ACCESS_NETWORK_STATE')
})

// Whoever is invited has the phone they have.
it('both apps ask for the camera of any phone, in every language', () => {
  const said = (path: string): string => readFileSync(join(mobile, path), 'utf8')
  const ask = 'Do lado? Peça pra pessoa apontar a câmera do celular aqui.'
  expect(said('ios/Tucano/Invites.swift')).toContain(`Text("${ask}")`)
  expect(said('android/src/screens/Invites.tsx')).toContain(`t('${ask}')`)
  const catalog = said('ios/Tucano/Localizable.xcstrings')
  expect(Object.keys(JSON.parse(catalog).strings[ask].localizations).sort()).toEqual(['en', 'pt-BR'])
  expect(catalog).not.toMatch(/câmera do iPhone|iPhone camera/)
})

// The system asks before what was copied is read, and the person may say no.
it('on the iPhone, a link the app may not read goes in a field', () => {
  const home = readFileSync(join(mobile, 'ios/Tucano/Home.swift'), 'utf8')
  expect(home).toMatch(/return Pasted\(holds: board\.hasURLs \|\| board\.hasStrings\) \{ board\.hasURLs \? board\.url\?\.absoluteString : board\.string \}\n/)
  expect(home).toMatch(/switch Self\.copied \{[\s\S]*case \.nothing: problem = Problem\([^\n]*Copie o link[^\n]*\n\s+case \.unread:\s+typed = ""\s+typing = true\s+case \.text\(let text\): connect\(text\)/)
  expect(home).toMatch(/\.alert\("Colar um link", isPresented: \$typing\) \{\s+TextField\("Colar um link", text: \$typed\)\n[^\n]*\n\s+Button\("Conectar"\) \{ connect\(typed\) \}[\s\S]*?message: \{ Text\("Não consegui ler o que você copiou\. Cole o link neste campo\."\) \}/)
  // A link from outside takes its place, once it is away: two at a time, and the iPhone may show neither.
  expect(home).toMatch(
    /\n {8}if problem != nil \|\| typing \{\n {12}problem = nil\n {12}typing = false\n {12}desk\.waits\(url\)\n {12}return\n {8}\}\n {8}guard let p = Pairing\.parse\(url\.absoluteString\)/,
  )
})

// What comes after the first yes, and when, is the Core's to say (LinkDeskTests.swift). Android's screen is run (Home.test.ts).
it('on the iPhone, a link from outside is used after the yes to its address, and to the name its server says', () => {
  const home = readFileSync(join(mobile, 'ios/Tucano/Home.swift'), 'utf8')
  expect(home).toMatch(
    /\.alert\(item: Binding\(get: \{ desk\.question \}, set: \{ if \$0 == nil \{ desk\.closed\(\) \} \}\)\) \{ asked in\s+Alert\(\s+title: Text\("Conectar ao servidor em \\\(asked\.link\.name\)\?"\),\n[^\n]*\n\s+primaryButton: \.default\(Text\("Conectar"\)\) \{ desk\.yes\(to: asked, use: pair\) \}/,
  )
  expect(home).toMatch(
    /\n {8}\.alert\(\n {12}desk\.asking\.map \{ String\(localized: "Conectar ao servidor em \\\(\$0\.link\.name\)\?"\) \} \?\? "",\n {12}isPresented: Binding\(get: \{ desk\.asking != nil \}, set: \{ if !\$0 \{ desk\.asking = nil \} \}\), presenting: desk\.asking\n {8}\) \{ named in\n {12}Button\("Conectar"\) \{ pair\(named\.link\) \}\n {12}Button\("Cancelar", role: \.cancel\) \{\}\n {8}\} message: \{ named in\n {12}Text\(String\(localized: "O servidor diz que se chama “\\\(named\.name\)”\. Quem cuida dele escolhe esse nome, então confira o endereço\."\)\)\n/,
  )
  // Of the alerts made with an `Alert`, a view may show only the last.
  expect(home.match(/\bAlert\(/g)).toHaveLength(1)
  // Meanwhile there is a wait on the screen, no other link takes its place, and what came waits for the end of it.
  expect(home).toMatch(/\.overlay \{ if busy \|\| desk\.reading \{ connecting/)
  expect(home).toMatch(/LinkTurn\(url\.absoluteString, pairing: busy \|\| desk\.busy, asking: desk\.holds\(shown: alertIsUp\), covered: /)
  expect(home).toMatch(/\.onChange\(of: busy \|\| desk\.busy\) \{ if !\$1 \{ openArrived\(\) \} \}/)
})

// How long each one waits, and that a tap too soon doesn't count, is the Core's to say too.
it('on the iPhone, one more link from outside waits for the answer to the question that is open', () => {
  const home = readFileSync(join(mobile, 'ios/Tucano/Home.swift'), 'utf8')
  expect(home).toMatch(/\n {8}case \.next:\n {12}desk\.waits\(url\)\n {12}return\n/)
  // Only a link that is read asks, and the only yes is the one in the question.
  expect(home.match(/desk\.asks\(/g)).toHaveLength(1)
  expect(home.match(/desk\.yes\(/g)).toHaveLength(1)
  // It is read when nothing at all is over the screen, also not how the first one ended.
  expect(home).toMatch(/\.onChange\(of: over\) \{ desk\.screen\(clear: !\$1, read: opened\) \}/)
  const over = /private var over: Bool \{\n([^\n]*)\n/.exec(home)?.[1]?.trim().split(' || ')
  expect(over).toEqual(['busy', 'desk.busy', 'desk.question != nil', 'problem != nil', 'typing', 'scanning', 'scanned != nil', 'pasteAfterScan', 'inviting != nil'])
  // Nothing is left for it at a server that the phone just connected to.
  expect(home).toMatch(/try await servers\.add\(p\)\.id\.uuidString\n {16}desk\.connected\(to: p\.origin\)/)
  // What the system was asked for on the way to the front, the person had no time to read.
  expect(home).toMatch(/\.onChange\(of: scene\) \{ if \$1 == \.active \{ desk\.seen\(\) \} \}/)
})

/** What the iPhone's sheet of an invite asks of the core (JoinDesk). Android's is run (Join.test.ts). */
const COMING_IN: Record<string, RegExp> = {
  'it opens by reading the invite, and leaving lets go of it': /\n {8}\.task \{ await desk\.open\(\) \}\n {8}\.onDisappear \{ desk\.close\(\) \}\n/,
  'each step has its own fields': /switch desk\.step \{\s+case \.email: emailField\s+case \.code: codeField\s+case \.one, \.name: nameFields\s+case \.reading, \.confirm, \.noCode, \.stopped: EmptyView\(\)/,
  'an invite it could not read asks for nothing but to be read again':
    /case \.reading: desk\.problem == nil \? String\(localized: "Carregando…"\) : String\(localized: "Não deu pra conectar"\)[\s\S]*case \.reading where desk\.problem != nil: String\(localized: "Tentar de novo"\)[\s\S]*case \.reading: desk\.problem != nil\n[\s\S]*case \.reading: Task \{ await desk\.open\(\) \}/,
  'the button does what the step asks':
    /case \.one: enter \{ await desk\.joinOne\(name\) \}\s+case \.confirm: Task \{ await desk\.confirm\(\) \}\s+case \.email: Task \{ await desk\.sendCode\(email\) \}\s+case \.code: enter \{ await desk\.enter\(code\) \}\s+case \.name: enter \{ await desk\.join\(name\) \}\s+case \.noCode, \.stopped: dismiss\(\)/,
  'nothing goes while something is on its way': /Button\(action: go\) \{(?:(?!\n {16}\}\n)[\s\S])*\n {16}\}\n\s+\.buttonStyle\(\.big\)\n\s+\.disabled\(desk\.busy \|\| !ready\)/,
  'a key is kept, and only who just joined goes through the steps of someone new':
    /guard let came = await coming\(\) else \{ return \}\s+let s = servers\.keep\(origin: pairing\.origin, key: came\.key\)\s+if came\.joined \{ OnboardingMemo\.joined\(s, about: about\) \}\s+dismiss\(\)\s+joined\(s\)/,
  'another code is asked for when the desk says, and the email can be corrected, from the name too':
    /TimelineView\(\.explicit\(\[desk\.resendAt\]\)\)[\s\S]*let may = desk\.mayResend\(\.now\)[\s\S]*await desk\.resend\(\)[^\n]*\n[^\n]*\n\s+\.disabled\(!may \|\| desk\.busy\)\s+\}\s+if desk\.codeTo == nil \{ startAgain \}\s[\s\S]*Button\(desk\.codeTo == nil \? String\(localized: "Usar outro e-mail"\) : String\(localized: "Pedir outro código"\)\) \{ desk\.change\(\) \}\n[^\n]*\n\s+\.disabled\(desk\.busy\)[\s\S]*if desk\.step == \.name \{ startAgain\./,
  'an invite made for an address says where the code goes, and what to do if it is not theirs':
    /case \.confirm: "\\\(String\(localized: "Vamos enviar um código para \\\(desk\.codeTo \?\? ""\) e confirmar que é você\."\)\) \\\(Self\.notYours\)"[\s\S]*case \.code: desk\.codeTo == nil \? sent : "\\\(sent\) \\\(Self\.notYours\)"/,
  'an invite that is over says it as what it was, a link for several people or an invite for one':
    /case \.stopped:\s+desk\.several \? String\(localized: "O link venceu[^\n]*\n\s+: String\(localized: "Ele já foi usado, /,
  'an invite whose code can not go says so, whose it is stays out, and there is only a way out':
    /if !desk\.over \{\s+Text\("Seu acesso é só seu\.[\s\S]*var heading: [\s\S]*case \.noCode: String\(localized: "Este convite não pode ser aceito agora"\)[\s\S]*var detail: [\s\S]*case \.noCode: String\(localized: "Ele pede um código por e-mail, e este servidor não está enviando e-mail\. Peça outro convite a quem te chamou\."\)[\s\S]*var button: [\s\S]*case \.noCode, \.stopped: String\(localized: "Fechar"\)[\s\S]*var ready: [\s\S]*case \.confirm, \.noCode, \.stopped: true[\s\S]*let by = desk\.over \? nil : desk\.invited\.map/,
  'the code goes from the screen once its step is over': /\n {8}\.onChange\(of: desk\.step\) \{\s+if desk\.step != \.code \{ code = "" \}/,
  'the field of the next step is gone to when that step comes, and at no other time':
    /\n {8}\.onChange\(of: desk\.step\) \{(?:(?!\n {8}\}\n)[\s\S])*switch desk\.next \{\s+case \.email: focus = \.email\s+case \.code: focus = \.code\s+case \.name: focus = \.name\s+case nil: break\s+\}\n {8}\}\n(?![\s\S]*focus = \.)/,
  'what went wrong and what changed show, and are said': /if desk\.changed \{\s+Text\(Self\.changed\)[\s\S]*if let words = desk\.problem\?\.words \{\s+Label\(words[\s\S]*\n {8}\.announces\(said, first: true\)\n[\s\S]*return desk\.problem\?\.words \?\? \(desk\.changed \? Self\.changed : /,
  "the server's address always shows, whole: its end says whose it is":
    /\?\? pairing\.name\)\n[^\n]*\n\s+\.lines\(owner == nil \? nil : 2[,)][^\n]*\n\s+if owner != nil \{ Text\(pairing\.name\)(?:(?!lineLimit|\.lines\(|truncationMode)[^\n])*\.fixedSize\(horizontal: false, vertical: true\) \}\n/,
  'what was typed holds while it is on its way': /var emailField: (?:(?!\n {4}\}\n)[\s\S])*\.disabled\(desk\.busy\)[\s\S]*var codeField: (?:(?!VStack)[\s\S])*\.disabled\(desk\.busy\)/,
  'who invited and what one comes in as show': /desk\.invited\.map \{ \$0\.by \?\? "" \} \?\? owner[\s\S]*if let joinsAs = desk\.invited\?\.joinsAs \{\s+Text\(verbatim: joinsAs\)/,
}

// Going to a field speaks too, and would cut the new step short.
it('on the iPhone, what is said first is not cut short by what has the focus', () => {
  const said = readFileSync(join(mobile, 'ios/Tucano/Paused.swift'), 'utf8')
  expect(said).toMatch(/func uncut\([^\n]*\n[^\n]*\[\.accessibilitySpeechAnnouncementPriority: UIAccessibilityPriority\.high\.rawValue\]/)
})

it.each(Object.entries(COMING_IN))('coming in by an invite, on the iPhone: %s', (_, how) => {
  expect(readFileSync(join(mobile, 'ios/Tucano/Join.swift'), 'utf8')).toMatch(how)
})

// The link, the code and the secret of the request let someone in.
it.each([
  ['iPhone', ['ios/Tucano/Join.swift', 'ios/Core/Sources/TucanoCore/JoinDesk.swift', 'ios/Core/Sources/TucanoCore/JoinDoor.swift', 'ios/Core/Sources/TucanoCore/Pairing.swift'], /\b(?:print|debugPrint|dump|NSLog|os_log|Logger)\s*\(|UserDefaults|AppStorage|SceneStorage/],
  ['Android', ['android/src/screens/Join.tsx', 'android/src/core/JoinDesk.ts', 'android/src/core/JoinDoor.ts', 'android/src/core/Pairing.ts'], /\bconsole\s*\.|AsyncStorage|SecureStore/],
] as const)('coming in by an invite, in the %s app, writes to no log and keeps no code on the phone', (_, paths, kept) => {
  expect(paths.filter((path) => kept.test(readFileSync(join(mobile, path), 'utf8')))).toEqual([])
})

/** What the iPhone's sheet asks of the core on the way to a service's page. Android's is run (ServiceSheet.test.ts). */
const PAGE_OPENED: Record<string, RegExp> = {
  'before the tap, it says where one signs in': /if target\.atItsPage\(service\.typed\) \{ Section \{ Text\("Você entra na página do serviço, que abre no navegador\. Use uma conta que tenha só o que os agentes precisam\."\) \} \}/,
  "the fields of the company's own app are there only when the core asks for them": /\n {16}if service\.asksApp \{\n[^\n]*\n {20}OwnApp\(/,
  'and it is missed only when the core says so': /var error: String\? \{ failed \?\? \(service\.missingApp \? String\(localized: "Preencha o Client ID do aplicativo para continuar\."\) : nil\) \}/,
  'how one signs in is picked in the form itself': /Picker\("Como entrar", selection: Binding\(get: [^\n]*, set: \{ typed\["auth"\] = \$0 \}\)\)/,
  'the tap asks once, before anything waits': /SavingButton\(edit == nil \? "Conectar" : "Testar e salvar", busy: busy, disabled: !confirmed \|\| service\.missingRecoveryFields\) \{ connect\(target\) \}[\s\S]*func connect\([^{]*\{\s+guard !service\.missingRecoveryFields, let turn = opening\.ask\(\) else \{ return \}\s+failed = nil\s+Task \{ await go\(target, turn\) \}\s+\}/,
  'editing confirms only the current origin': /private var move: String\? \{ edit\?\.changedOrigin\(service\.typed\) \}\s+private var confirmed: Bool \{ move == nil \|\| service\.typed\["confirmedOrigin"\] == move \}[\s\S]*?\.onChange\(of: service\.typed\["url"\]\) \{ service\.typed\["confirmedOrigin"\] = nil \}/,
  'the answer opens only what the core says, and a failure is said only there':
    /let out = try await store\.connect\(target, service\.typed\)\s+guard let answer = opening\.answered\(turn, out, manages: store\.managesConnections\) else \{ return \}\s+now = Date\(\)\s+service\.answered\(answer\.out, now: now\)\s+if answer\.out == \.connected \{ close\(\) \}[\s\S]*?guard let page = answer\.opens else \{ return \}\s+SignInsUnderWay\.here\.begin\([^\n]*\s+await show\(page\)\s+\} catch \{ if opening\.failed\(turn\) \{ failed = error\.localizedDescription \} \}/,
  'it opens in the browser, and the form hears whether it did': /let opened = await UIApplication\.shared\.open\(page\.url\)\s+service\.shown\(page\.page, opened\)/,
  'another service lets go of it': /func start\([^{]*\{\s+opening\.leave\(\)\s/,
  'closing lets go of it, by each of its buttons': /Button\("Fechar"\) \{ close\(\) \}[\s\S]*Button\("Cancelar"\) \{ close\(\) \}[\s\S]*func close\(\) \{\s+opening\.leave\(\)\s+dismiss\(\)\s+\}/,
  'and so does the sheet going by itself': /\n {8}\.onDisappear \{ opening\.leave\(\) \}\n/,
  'out of the right or signed out, it closes': /\n {8}\.onChange\(of: store\.managesConnections\) \{ if !\$1 \{ close\(\) \} \}\n/,
  'no browser is said, by VoiceOver too, beside the way to try again':
    /\.announces\(service\.unopened \? SignInStep\.unopened : nil\)[\s\S]*else if let safe = SignInPage\(page\) \{[\s\S]*if unopened \{ Text\(Self\.unopened\)[^\n]*\s+Button\("Abrir a página de entrada", systemImage: "safari"\) \{ open\(safe\) \}/,
  'how to come back is said while it waits': /Button\("Abrir a página de entrada"[\s\S]*footer: \{ Text\("A página não abriu\?[^"]*ela não volta ao app sozinha: toque em “Abrir no app” se ela mostrar, ou volte você ao app/,
  'an address that is not safe has a reason and no button': /\} else \{\s+Section \{ Text\("O serviço deu uma página de entrada que não é um endereço https seguro, então o app não abre\. Nada foi conectado\."\)[^\n]*\n\s+\}/,
}

it.each(Object.entries(PAGE_OPENED))("on the way to a service's page, on the iPhone: %s", (_, how) => {
  expect(readFileSync(join(mobile, 'ios/Tucano/ServiceSheet.swift'), 'utf8')).toMatch(how)
})

it("on the iPhone a service's page opens from the tap's answer and from its button, and from nowhere else", () => {
  const sheet = readFileSync(join(mobile, 'ios/Tucano/ServiceSheet.swift'), 'utf8')
  const times = (what: RegExp): number => sheet.match(what)?.length ?? 0
  expect([times(/\bshow\(/g), times(/\.shared\.open\(/g), times(/\bopenURL\(/g), times(/\bdismiss\(\)/g)]).toEqual([3, 1, 1, 1])
})

/** How the iPhone says what agents can do in a service. Android's is run (ServiceSheet.test.ts). */
const ABILITIES: Record<string, RegExp> = {
  'the core says when, and it comes before what is asked': /\n {12}if let can = target\.abilities \{ Abilities\(can: can\) \}\n {12}Group \{\n/,
  'and before where one signs in': /Abilities\(can: can\)[\s\S]*if target\.atItsPage\(service\.typed\)/,
  'a line for reading, and one for changes only where there are any':
    /\n {12}level\(Text\("Leitura"\), can\.reads\)\n {12}if let writes = can\.writes \{ level\(Text\("Escrita"\), writes, Text\("Cada mudança espera a aprovação de quem fez o pedido\."\)\) \}\n/,
  'its title, and that no agent has access yet':
    /header: \{ Text\("O que os agentes poderão fazer"\) \} footer: \{ Text\("Nenhum agente tem acesso até você escolher quais, depois de conectar\. A lista exata de ferramentas também aparece ali\."\) \}/,
  'VoiceOver reads each line as a whole, and none is cut nor held to a height':
    /func level\((?:(?!\n {4}\}\n|lineLimit|\.lines\(|\.frame\()[\s\S])*\n {8}\}\n {8}\.accessibilityElement\(children: \.combine\)\n {4}\}\n/,
}

it.each(Object.entries(ABILITIES))('what agents can do in a service, on the iPhone: %s', (_, how) => {
  expect(readFileSync(join(mobile, 'ios/Tucano/ServiceSheet.swift'), 'utf8')).toMatch(how)
})

// The address of the page has a code that works once.
it.each([
  ['iPhone', ['ios/Tucano/ServiceSheet.swift', 'ios/Core/Sources/TucanoCore/Connections.swift'], /\b(?:print|debugPrint|dump|NSLog|os_log|Logger)\s*\(/],
  ['Android', ['android/src/screens/Connectors.tsx', 'android/src/screens/YouForms.tsx', 'android/src/core/Connections.ts'], /\bconsole\s*\./],
] as const)('connecting a service, in the %s app, writes to no log', (_, paths, log) => {
  expect(paths.filter((path) => log.test(readFileSync(join(mobile, path), 'utf8')))).toEqual([])
})

// What a person types there gives access to their account at the provider.
it.each([
  ['iPhone', ['ios/Tucano/AiAccountScreens.swift', 'ios/Core/Sources/TucanoCore/AiAccounts.swift', 'ios/Core/Sources/TucanoCore/SignInDesk.swift'], /\b(?:print|debugPrint|dump|NSLog|os_log|Logger)\s*\(|UserDefaults|AppStorage|SceneStorage/],
  ['Android', ['android/src/screens/AiAccounts.tsx', 'android/src/core/AiAccounts.ts', 'android/src/core/SignInDesk.ts'], /\bconsole\s*\.|AsyncStorage|SecureStore/],
] as const)('the AI accounts, in the %s app, write to no log and keep nothing on the phone', (_, paths, kept) => {
  expect(paths.filter((path) => kept.test(readFileSync(join(mobile, path), 'utf8')))).toEqual([])
})

const FILING = ['exportAgents', 'importAgentFile', 'previewAgentFile']

/** What each screen of agents in a file asks of the core, or must not lose. */
const FILED: Record<string, Record<string, RegExp>> = {
  iPhone: {
    'out of the right or signed out, both sheets go with what they held':
      /phase == \.signedOut \|\| !allowed, initial: true\)[\s\S]*\.leaves\(store, allowed: store\.exportsAgents\) \{\s+desk\.close\(\)[\s\S]*ExportFile\.erase\(\)\s+dismiss\(\)[\s\S]*\.leaves\(store, allowed: store\.importsAgents\) \{\s+desk\.close\(\)[\s\S]*?dismiss\(\)/,
    'nothing is picked while an import is on its way': /\{ picking = true \}\.disabled\(desk\.sending\)/,
    'nothing is confirmed while a file is read': /desk\.confirm\(\)(?:(?!Button)[\s\S])*\.disabled\(desk\.sending \|\| desk\.reading\)/,
    'what the server found shows': /if !file\.findings\.isEmpty \{\s+Section \{\s+ForEach\(Array\(file\.findings\.enumerated\(\)\)[\s\S]*Quoted\(text: f\.text/,
    'the skills show, whole': /ForEach\(Array\(preview\.skills\.enumerated\(\)\)[\s\S]*coming\(s\)[\s\S]*if !a\.skills\.isEmpty \{ Said[\s\S]*Quoted\(text: s\.about[\s\S]*Quoted\(text: s\.body/,
    'what stays out shows': /if !preview\.left\.isEmpty \{\s+Section \{ ForEach\(preview\.left, id: \\\.self\) \{ Text\(verbatim: leftName/,
    'the file shared is taken out when that ends': /onDismiss: \{ if let out \{ Task \{ await ExportFile\.erase\(out, after: ExportFile\.grace\) \} \} \}\) \{ ShareSheet/,
    'nothing is saved but by a button, and in doubt only where asking again is safe': /^(?:(?!desk\.confirm\(\))[\s\S])*if desk\.repeats \{\s+Button\("Tentar de novo"\) \{ run \{ try await desk\.confirm\(\) \} \}(?:(?!desk\.confirm\(\))[\s\S])*Button \{ run \{ try await desk\.confirm\(\) \} \}(?:(?!desk\.confirm\(\))[\s\S])*$/,
    'a screen reader says the file ready, the limit, the doubt and every error':
      /struct AgentExport: View \{(?:(?!\n\}\n)[\s\S])*if let file = desk\.file \{ announce\(brings\(file\)\)[^\n]*\n[^\n]*== \.many \{ announce\(tooMany\)[^\n]*\n {8}\.announces\(error, first: true\)\n[\s\S]*struct AgentImport: View \{(?:(?!\n\}\n)[\s\S])*onChange\(of: desk\.unsure && !desk\.sending\) \{ if \$1 \{ announce\(\[inDoubt[^\n]*\n {8}\.announces\(error, first: true\)\n/,
    'the news of the team settles a doubt': /onChange\(of: store\.agents\) \{ desk\.look\(\) \}/,
    'a cut text says so, and opens whole': /if start\.more \{ Button\("Continua: abrir o texto inteiro"\) \{ open = true \}[\s\S]*Whole\(text: text/,
    'the words of the file are plain text': /^(?![\s\S]*(?:MarkdownView|AttributedString|\bLink\())[\s\S]*Text\(verbatim: oneLine\(text\)\)/,
  },
  Android: {
    'out of the right or signed out, both sheets go with what they held':
      /const out = !allowed \|\| phase === 'signedOut'[\s\S]*desk\.close\(\)\s+onDismiss\(\)[\s\S]*if \(useLeaving\(store\.exportsAgents, desk, onDismiss\)\) return null[\s\S]*if \(useLeaving\(store\.importsAgents, desk, onDismiss\)\) return null/,
    'nothing is picked while an import is on its way': /enabled=\{!sending\} onClick=\{pick\}/,
    'nothing is confirmed while a file is read': /enabled=\{!sending && !reading\}\s+busy=\{sending\}\s+onClick=\{\(\) => run\(desk\.confirm\(\)\)\}/,
    'what the server found shows': /file\.findings\.length > 0 \? \([\s\S]*file\.findings\.map\([\s\S]*<Quoted text=\{f\.text\}/,
    'the skills show, whole': /preview\.skills\.map\(\(s\) => <SkillComing[\s\S]*a\.skills\.length > 0 \? <Said[\s\S]*<Quoted text=\{s\.description\}[\s\S]*<Quoted text=\{s\.body\}/,
    'what stays out shows': /preview\.left\.length > 0 \? \([\s\S]*preview\.left\.map\(\(x\) => <Text/,
    'the file shared is taken out when that ends': /await shareExport\(file\.name, file\.text, \(out\) => shareFiles\(\[out\], /,
    'nothing is saved but by a button, and in doubt only where asking again is safe': /^(?:(?!desk\.confirm\(\))[\s\S])*\{repeats \? \(\s+<SoftButton title=\{t\('Tentar de novo'\)\} enabled=\{!reading\} onClick=\{\(\) => run\(desk\.confirm\(\)\)\}(?:(?!desk\.confirm\(\))[\s\S])*onClick=\{\(\) => run\(desk\.confirm\(\)\)\}(?:(?!desk\.confirm\(\))[\s\S])*$/,
    'a screen reader says the file ready, the limit, the doubt and every error':
      /accessibilityLiveRegion="assertive"><FormError text=\{text\}(?![\s\S]*<FormError)[\s\S]*<Wrong[\s\S]*footerSpoken>[\s\S]*<Text accessibilityLiveRegion="polite"[^>]*>\{t\('O arquivo tem[\s\S]*<Wrong[\s\S]*\{unsure && !sending \? \(\s+<View[^>]*>\s+<View accessibilityLiveRegion="polite"/,
    'the news of the team settles a doubt': /useEffect\(\(\) => desk\.look\(\), \[desk, agents\]\)/,
    'a cut text says so, and opens whole': /start\.more \? <SmallButton title=\{t\('Continua: abrir o texto inteiro'\)\}[\s\S]*<Whole text=\{text\}/,
    'the words of the file are plain text': /^(?![\s\S]*(?:MarkdownView|TalkText|Linking|dataDetectorType))[\s\S]*\{oneLine\(text\)\}/,
  },
}

// The routines and the channels that go with them. Android's are drawn (screens/__tests__/AgentTransfer.test.ts).
it('the iPhone shows all of each routine and each channel, before the file goes out and before it comes in', () => {
  const [screen, team] = ['AgentTransfer.swift', 'AgentTransferTeam.swift'].map((name) => readFileSync(join(mobile, 'ios/Tucano', name), 'utf8'))
  expect(screen).toMatch(/TakeAlong\(desk: desk\)\s+Section \{\s+Button\(desk\.preparing/)
  expect(screen).toMatch(/if let team = file\.team \{ FileTeamSections\(team: team, way: \.out, zone: store\.serverZone \?\? "UTC"\) \}\s+Section \{ Quoted\(text: file\.text[\s\S]*Button\("Compartilhar"/)
  expect(screen).toMatch(/if let preview = desk\.preview \{(?:(?!desk\.confirm\(\))[\s\S])*ComingIn\(preview: preview, zone: store\.serverZone \?\? "UTC"\)[\s\S]*desk\.confirm\(\)/)
  expect(screen).toMatch(/struct ComingIn: View \{(?:(?!\n\}\n)[\s\S])*if let team = preview\.team \{ FileTeamSections\(team: team, way: \.in, zone: zone\) \}\s+if !preview\.left\.isEmpty/)
  expect(screen).toMatch(/file\.asked \? all \+ " " \+ tookAlong\(file\.team\) : all/)
  expect(screen).toMatch(/store\.notice = cameIn\(done\.count, desk\.brought\)/)
  for (const box of [/box\(\.routines, "As rotinas/, /box\(\.channels, "Os canais/, /get: \{ desk\.takes\(what\) \}, set: \{ if \$0 != desk\.takes\(what\) \{ desk\.take\(what\) \} \}/]) expect(team).toMatch(box)
  // None is left for "and 3 more".
  expect(team).toMatch(/ForEach\(Array\(team\.channels\.enumerated\(\)\), id: \\\.offset\) \{ i, c in\s+Section \{ FileChannelRows\(c: c, way: way\) \}/)
  expect(team).toMatch(/ForEach\(Array\(team\.routines\.enumerated\(\)\), id: \\\.offset\) \{ i, r in\s+Section \{ FileRoutineRows\(r: r, zone: zone\) \}/)
  expect(team).toMatch(/if !team\.stays\.isEmpty \{\s+Section \{ ForEach\(Array\(team\.stays\.enumerated\(\)\), id: \\\.offset\) \{ FileStaying\(s: \$1\) \} \}/)
  // `Quoted` says when it is cut, and opens whole.
  for (const text of [/Quoted\(text: r\.prompt, title: r\.name\)/, /Quoted\(text: c\.topic, title: /, /Quoted\(text: s\.names\.map\(oneLine\)\.joined/]) expect(team).toMatch(text)
  expect(team).not.toMatch(/MarkdownView|AttributedString|\bLink\(|lineLimit|prefix\(/)
})

it('both apps say the same of the routines and the channels in a file, and the same reason for each that stays', () => {
  const [android, iphone] = ['android/src/screens/AgentTransferTeam.tsx', 'ios/Tucano/AgentTransferTeam.swift'].map((path) => readFileSync(join(mobile, path), 'utf8'))
  const reasons = (code: string, how: RegExp) => Object.fromEntries([...code.matchAll(how)].map(([, why, says]) => [why, says]))
  const said = reasons(android, /case '([^']+)': return t\('([^']+)'\)/g)
  expect(reasons(iphone, /case "([^"]+)": String\(localized: "([^"]+)"\)/g)).toEqual(said)
  const server = /AGENT_FILE_STAYS = \[([\s\S]*?)\]/.exec(readFileSync(join(mobile, '../src/shared/agent-transfer.ts'), 'utf8'))?.[1] ?? ''
  expect(Object.keys(said).sort()).toEqual([...server.matchAll(/"([^"]+)"/g)].map(([, why]) => why).sort())
  // What goes in the middle of a text is a `%` in both.
  const texts = [...android.matchAll(/\btp?\('([^']+)'/g)].map(([, text]) => text.replace(/%(?:@|lld)/g, '%'))
  const words = iphone.replace(/\\\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '%').replace(/\\"/g, '\u0000')
  expect(texts.length).toBeGreaterThan(30)
  expect(texts.filter((text) => !words.includes(`"${text.replace(/"/g, '\u0000')}"`))).toEqual([])
})

it('only who may sees the ways to export and to import agents', () => {
  const [team, screens] = ['android/src/screens/Team.tsx', 'ios/Tucano/Screens.swift'].map((path) => readFileSync(join(mobile, path), 'utf8'))
  expect(team).toMatch(/\{store\.importsAgents \? <MenuChoice title=\{t\('Importar de um arquivo'\)\}/)
  expect(team).toMatch(/\{store\.exportsAgents && !a\.archived && !a\.deleted \? <HeroAction icon=\{Icons\.IosShare\}/)
  expect(screens).toMatch(/if store\.importsAgents \{ Button\("Importar de um arquivo"/)
  expect(screens).toMatch(/if store\.exportsAgents && !a\.archived && !a\.deleted \{\s+ToolbarItem\(placement: \.primaryAction\) \{ Button \{ exporting = true \}/)
  for (const opens of [/setImporting\(true\)/g, /setExporting\(true\)/g]) expect(team.match(opens)).toHaveLength(1)
  for (const opens of [/importing = true/g, /exporting = true/g]) expect(screens.match(opens)).toHaveLength(1)
})

// Android's are drawn (screens/__tests__/ReadyTeam.test.ts).
it.each([
  ['ReadyTeam', 'all of it is above what brings it in', /ComingIn\(preview: preview, zone: store\.serverZone \?\? "UTC"\)[\s\S]*choices\(team\)\.disabled\(desk\.busy \|\| desk\.reading\)/],
  ['ReadyTeam', 'what comes in is the one drawn, and never by a tap as it shows up',
    /^(?:(?!desk\.bring\()[\s\S])*Button \{ bring\(team\.id\) \}(?:(?!desk\.bring\()[\s\S])*func bring\(_ id: String\) \{[^}]*guard standing\.takes\(at: now\), InSight\.shared\.takes\(at: now\) else \{[^}]*return\s+\}\s+run \{ try await desk\.bring\(id\) \}(?:(?!desk\.bring\()[\s\S])*$/],
  ['ReadyTeam', 'it is turned down only by the answer to the question about it',
    /^(?:(?!desk\.refuse\()[\s\S])*\.confirmationDialog\("Deixar este time de fora\?", isPresented: asks, titleVisibility: \.visible, presenting: asking\) \{ id in\s+Button\("Deixar de fora", role: \.destructive\) \{ run \{ try await desk\.refuse\(id\) \} \}(?:(?!desk\.refuse\()[\s\S])*$/],
  ['ReadyTeam', 'signed out or no longer the owner, the step and the sheet go with what they held',
    /\.leaves\(store, allowed: store\.choosesReadyTeam\) \{\s+desk\.close\(\)\s+gone\(\)[\s\S]*\.leaves\(store, allowed: store\.choosesReadyTeam\) \{\s+desk\.close\(\)\s+dismiss\(\)/],
  ['ReadyTeam', 'something over it for a moment leaves it as it was', /^(?![\s\S]*onDisappear)/],
  ['ReadyTeam', 'a choice made on another device is read again', /\.onChange\(of: store\.readyTeam, initial: true\) \{ read\(\) \}/],
  ['Store', 'only the owner sees it, and only where the server has all of it', /var choosesReadyTeam: Bool \{ phase != \.signedOut && isOwner && serves\("readyTeam", "bringReadyTeam", "refuseReadyTeam"\) \}\s+[^\n]*\n\s+var readyTeam: Bool \{ teamWaits && choosesReadyTeam \}/],
  ['Store', 'whoever signs in next hears nothing of it', /firstSetup = nil\s+teamWaits = false/],
  ['Store', 'whether one waits comes with the whole state', /firstSetup = snap\.firstSetup\s+teamWaits = snap\.readyTeam/],
  ['Store', 'chosen on another device, who came in is read while the first agent is still to be known', /case \.readyTeam:\s+teamWaits = false\s+(?:\/\/[^\n]*\s+)?if let setup = firstSetup, setup\.agentId == nil \{ Task \{ await reload\(\) \} \}/],
  ['Store', 'chosen here, its first agent is known at once, and then all there is', /func readyTeamChosen\(_ made: String\?\) async \{\s+guard !stopped, phase != \.signedOut else \{ return \}\s+teamWaits = false\s+if let made, let setup = firstSetup, setup\.agentId == nil \{ firstSetup = FirstSetup\(agentId: made, later: false\) \}\s+await reload\(\)/],
  ['Onboarding', 'left for later, it takes with it what would come in its place', /if later, step == \.readyTeam \{ lacks = \.init\(\) \}[\s\S]*Step\.goes\(steps, from: at, by: 1, lacks: lacks\)/],
  ['ReadyTeam', 'the wait for an answer shows in the button, whatever was chosen', /(?:if desk\.busy \{ ProgressView\(\)\.tint\(\.white\) \}[\s\S]*){2}/],
  ['Today', 'the card has its place at the top', /AgentsPaused\(\)\s+teamThatCame/],
  ['Today', 'the card is there while one waits, and the sheet until its own answer', /if showingTeam \|\| \(store\.readyTeam && store\.phase == \.live\) \{ ReadyTeamNotice\(open: \$showingTeam\) \}/],
  ['StartAi', 'an AI connected goes on, but never under the sheet nor once signed out', /var over: Bool \{ !store\.lacksAi && !covered && store\.phase != \.signedOut \}[\s\S]*\.onChange\(of: over, initial: true\) \{ if \$1 \{ done\(\) \} \}/],
] as const)('the team that came with the installation, on the iPhone: %s, %s', (file, _, how) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', `${file}.swift`), 'utf8')).toMatch(how)
})

it.each([
  ['iPhone', ['ios/Tucano/ReadyTeam.swift', 'ios/Core/Sources/TucanoCore/ReadyTeam.swift'], /\b(?:print|debugPrint|dump|NSLog|os_log|Logger)\s*\(|UserDefaults|AppStorage|SceneStorage/],
  ['Android', ['android/src/screens/ReadyTeam.tsx', 'android/src/core/ReadyTeam.ts'], /\bconsole\s*\.|AsyncStorage|SecureStore/],
] as const)('the team that came with the installation, in the %s app, goes to no log and stays nowhere on the phone', (_, paths, kept) => {
  expect(paths.filter((path) => kept.test(readFileSync(join(mobile, path), 'utf8')))).toEqual([])
})

it('the iPhone takes out a file of agents when the app opens, when it closes and when a server is forgotten', () => {
  const [app, offline, push] = ['TucanoApp.swift', 'Offline.swift', 'Push.swift'].map((name) => readFileSync(join(mobile, 'ios/Tucano', name), 'utf8'))
  expect(app).toMatch(/servers: Servers = \{\s+(?:\/\/.*\s+)*ExportFile\.erase\(\)/)
  expect(offline).toMatch(/static func erase\(_ id: UUID, scope: OfflineVisit\.Erasure = \.forget\) \{\s+if scope == \.forget \{ OfflineVisit\.forget\(id\) \}[^}]*if scope == \.previous \{ return \}\s+ExportFile\.erase\(\)/)
  expect(push).toMatch(/func applicationWillTerminate\(_ application: UIApplication\) \{ ExportFile\.erase\(\) \}/)
})

describe.each([
  ['iPhone', 'ios/Tucano/AgentTransfer.swift', 'ios/Tucano/AgentTransferTeam.swift', 'ios/Core/Sources/TucanoCore/AgentTransfer.swift', /\b(?:print|debugPrint|dump|NSLog|os_log|Logger)\s*\(/],
  ['Android', 'android/src/screens/AgentTransfer.tsx', 'android/src/screens/AgentTransferTeam.tsx', 'android/src/core/AgentTransfer.ts', /\bconsole\s*\./],
] as const)('agents in a file, in the %s app', (app, screen, team, core, log) => {
  const [drawn, along, ruled] = [screen, team, core].map((path) => readFileSync(join(mobile, path), 'utf8'))

  it('asks about each method it leads to', () => {
    expect(FILING.filter((name) => !apps[app].gates.has(name))).toEqual([])
  })

  it('writes to no log', () => {
    expect([drawn, along, ruled].map((code) => log.test(code))).toEqual([false, false, false])
  })

  it('does what the core decides', () => {
    expect(Object.keys(FILED[app]).filter((what) => !FILED[app][what].test(drawn))).toEqual([])
  })
})

it('no app asks for what only a program on the server could give', () => {
  const gone = ['exportTeam', 'harnessMcps', 'importAgents', 'importHarnessMcp', 'importTeam', 'localPath']
  for (const { called, gates } of Object.values(apps)) expect(gone.filter((name) => called.has(name) || gates.has(name))).toEqual([])
})

it('the iPhone hears that the invites or the people changed', () => {
  const store = readFileSync(join(mobile, 'ios/Tucano/Store.swift'), 'utf8')
  expect(store).toMatch(/case \.invites\(let floor\):(?:(?!\n\s+case )[^])*invitesRevision \+= 1/)
  expect(store).toMatch(/case \.people\(let list, let gone\):\s+people = list\s+peopleRevision \+= 1/)
})

// Android's are run (Store.test.ts and Asked.test.ts).
it.each([
  ['Store.swift', 'neither how it ended nor its refusal reaches the next session',
    /func dismiss\(_ q: Question\) async throws -> Bool \{\s+guard try await inSession\(\{ visit \}, \{ try await request\(\.cancelQuestion\(q\)\) \}\) else \{ return false \}\s+inboxBook\.dismissed\(q\.id\)/],
  ['Today.swift', 'signed out, no card waits for it', /\.onChange\(of: store\.phase\) \{ if \$1 == \.signedOut \{ busy = nil \} \}/],
  ['Today.swift', 'and its end lets go of no card of the next session', /guard try await store\.dismiss\(q\) else \{ return \} \} catch \{ store\.problem = error\.localizedDescription \}\s+busy = nil/],
  ['People.swift', 'nor closes its sheet', /if try await store\.dismiss\(question\) \{ dismiss\(\) \}/],
  // The rule itself is the Core's (InSessionTests.swift).
  ['Store.swift', 'an answer the same', /func answer\([^\n]*-> Bool \{\s+try await inSession\(\{ visit \}\) \{ try await request\(\.answerQuestion\(q, text\)\) \}/],
  ['Store.swift', 'an option the same', /func answerDecision\([^\n]*-> Bool \{\s+try await inSession\(\{ visit \}\) \{ try await request\(\.answerDecision\(messageId, index, answer\)\) \}/],
  ['Store.swift', 'and the options sent', /func submitDecisions\([^\n]*-> Bool \{\s+try await inSession\(\{ visit \}\) \{ try await request\(\.submitDecisions\(messageId\)\) \}/],
  ['Today.swift', 'an answer lets go of no card, and is felt by no one', /guard try await store\.answer\(q, text\) else \{ return \}\s+UINotificationFeedbackGenerator\(\)[^\n]*\n\s+\} catch \{ store\.problem = error\.localizedDescription \}\s+busy = nil/],
  ['Today.swift', 'an option that was kept isn’t sent', /guard try await store\.answerDecision\(q\.id, 0, Answer\(chosen: \[option\]\)\) else \{ return \}\s+guard try await store\.submitDecisions\(q\.id\) else \{ return \}\s+UINotificationFeedbackGenerator/],
  ['People.swift', 'an answer closes no sheet', /if try await store\.answer\(question, [^\n]*\) \{\s+UINotificationFeedbackGenerator[^\n]*\n\s+dismiss\(\)\s+\}/],
  ['Decisions.swift', 'the options go in order, and the ones behind stay', /let call = calls\.run \{ try await store\.answerDecision\(messageId, index, answer\) \}\n[\s\S]*let call = calls\.run \{ try await store\.submitDecisions\(messageId\) \}\s+Task \{\s+do \{\s+guard try await call\.value else \{ return \}\s+UINotificationFeedbackGenerator[^\n]*\n\s+onSent\(\)/],
])('a question dismissed or answered before signing out, on the iPhone (%s): %s', (file, _what, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// Android's are drawn (RoutineSources.test.ts and RoutineEditor.test.ts), and the rule itself is the Core's.
it.each([
  ['RoutineEditor.swift', 'the form says what is picked in it, once it is filled', /private var choice: RoutineChoice\? \{ start == nil \? nil : form\.chosen\(fields, isChannel: isChannel\) \}/],
  ['RoutineEditor.swift', 'to the part', /RoutineSourcesSection\(shelf: sources, choice: choice\)/],
  ['RoutineEditor.swift', 'and to VoiceOver', /\.routineSources\(\$sources, of: existing, choice: choice\)/],
  ['RoutineSources.swift', 'with another one picked, the part stays, under its title, and says only to save', /Section\("Fontes"\) \{\s+switch shelf\.shown\(choice\) \{\s+case \.unsaved:\s+Text\(unsavedWords\)[^\n]*\n\s+case \.failed:/],
  ['RoutineSources.swift', 'the screen closes, and the shelf goes with it', /\.onDisappear \{\s+if let shelf \{ store\.hides\(shelf\) \}\s+shelf = nil/],
  ['Store.swift', 'which then asks nothing more, nor hears the news', /func hides\(_ shelf: SourcesShelf\) \{\s+sources\.remove\(shelf\)\s+shelf\.stop\(\)\s+\}/],
  ['Store.swift', 'a read goes again only with the line open', /var isLive: Bool \{ phase == \.live \}/],
  ['RoutineSources.swift', 'and so does VoiceOver', /return switch shelf\.shown\(choice\) \{\s+case \.unsaved: News\(text: unsavedWords, failed: false\)/],
])('what a routine can look up, on the iPhone (%s): %s', (file, _what, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// The rule is the Core's (RoutineForm.nextRun), and Android's screen is drawn (RoutineEditor.test.ts).
it("on the iPhone, an advanced schedule's next run is the one the core says, and no other", () => {
  const editor = readFileSync(join(mobile, 'ios/Tucano/RoutineEditor.swift'), 'utf8')
  expect(editor).toMatch(/if form\.keepsSchedule \{\s+Section\("Quando"\) \{\s+Text\("Este agendamento avançado[^\n]*\n\s+if let at = form\.nextRun\(fields\) \{ Text\(Date\(timeIntervalSince1970: at \/ 1000\)\.said\(\)\) \}\n/)
  expect(editor).not.toContain('nextAt')
})

// While a routine is saved nothing in its form moves: what isn't sent would be lost when it closes. Android's form is run (RoutineEditor.test.ts).
it.each([
  ['RoutineEditor.swift', 'what is written, picked or turned goes in by one place, that takes nothing meanwhile', /func field<V>\(_ path: WritableKeyPath<RoutineFields, V>\) -> Binding<V> \{ Binding\(get: \{ fields\[keyPath: path\] \}, set: \{ if !busy \{ fields\[keyPath: path\] = \$0 \} \}\) \}/],
  ['RoutineEditor.swift', 'and by no other', /^(?:(?!\$fields)[^])*$/],
  ['RoutineEditor.swift', 'nor the time, with its picker already open', /\} set: \{\n\s+guard !busy else \{ return \}\n[^\n]*\n\s+fields\.time = /],
  ['RoutineEditor.swift', 'nor a day', /\.onTapGesture \{\n\s+guard !busy else \{ return \}\n[^\n]*\n\s+if on \{ fields\.days\.remove\(d\) \} else \{ fields\.days\.insert\(d\) \}/],
  ['RoutineEditor.swift', 'nor the deleting, already asked for', /Button\("Apagar", role: \.destructive\) \{\n\s+guard !busy else \{ return \}\n/],
  ['RoutineEditor.swift', 'who does it, what is asked and when look and are held', /\n( *)Group \{\n(?:(?!\n\1\}\n)[^])*"Quem faz"(?:(?!\n\1\}\n)[^])*"O que pedir"(?:(?!\n\1\}\n)[^])*\n\s+when\n\1\}\n\1\.disabled\(busy\)/],
  ['RoutineEditor.swift', 'and so are what turns it on and what deletes it', /\n( *)Group \{\n\s+Section \{ Toggle\("Ligada"(?:(?!\n\1\}\n)[^])*DangerButton\("Apagar rotina"\)(?:(?!\n\1\}\n)[^])*\n\1\}\n\1\.disabled\(busy\)/],
  ['RoutineEditor.swift', 'its webhook reads the current hold', /\n {16}RoutineWebhookSection\(shelf: webhook, held: \$busy\)\n/],
  ['RoutineWebhook.swift', 'and holds what changes it', /var still: Bool \{ shelf\.busy \|\| held\.wrappedValue \}/],
  ['RoutineWebhook.swift', 'its repository', /TextField\("Repositório \(dono\/nome\)", text: repositoryInput\)(?:\n\s+\.(?!disabled)[^\n]*)*\n\s+\.disabled\(still\)/],
  ['RoutineWebhook.swift', 'a new address, also with its question already open', /\.disabled\(still \|\| emptyRepository\)\n\s+\.confirmationDialog\("Trocar endereço e segredo"[^]*func configure\([^\n]*\{\n\s+edit \{ await shelf\.configure\(/],
  ['RoutineWebhook.swift', 'the first one', /Button\("Configurar webhook"\) \{\n[^\n]*\n\s+\}\n\s+\.disabled\(still \|\| emptyRepository\)/],
  ['RoutineWebhook.swift', 'and turning it off, the same', /\.disabled\(still\)\n\s+\.confirmationDialog\("Desativar webhook"[^\n]*\n\s+Button\("Desativar webhook", role: \.destructive\) \{\n\s+edit \{ await shelf\.remove\(/],
  ['RoutineWebhook.swift', 'but not the copying of a secret that is shown only once', /Button\("Copiar segredo"\) \{(?:(?!\n {16}\}\n)[^])*\n {16}\}\n {16}if !shelf\.uncopied/],
])('a routine being saved, on the iPhone (%s): %s', (file, _what, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// The webhook's secret is shown once: no way out of the sheet loses it, or a change still on its way, without a word. What counts as copied
// and as on its way is the Core's (RoutineWebhookTests.swift), and Android's sheets are run (RoutineSecret.test.ts).
it.each([
  ['Forms.swift', 'the sheet waits for the change', /var held: Bool \{ busy \|\| webhook\?\.waiting == true \}/],
  ['Forms.swift', 'and knows of the secret', /var uncopied: Bool \{ webhook\?\.uncopied == true \}/],
  ['Forms.swift', 'Cancel waits, then asks', /Button\(cancel\) \{\n\s+if held \{ return \}\n\s+if dirty \|\| uncopied \{ asking = true \} else \{ dismiss\(\) \}\n\s+\}\n\s+\.disabled\(held\)/],
  ['Forms.swift', 'and the pull down goes nowhere', /\.interactiveDismissDisabled\(dirty \|\| uncopied \|\| held\)/],
  ['Forms.swift', 'one question, by what is lost', /var question: LocalizedStringKey \{ dirty \? "Descartar as mudanças\?" : "Fechar sem copiar o segredo\?" \}/],
  ['Forms.swift', 'that says the secret goes too', /confirmationDialog\(question, isPresented: \$asking, titleVisibility: \.visible\) \{\n\s+Button\(dirty \? "Descartar" : "Fechar mesmo assim", role: \.destructive\) \{ discarded\(\); dismiss\(\) \}\n\s+Button\(dirty \? "Continuar editando" : "Voltar", role: \.cancel\) \{\}\n\s+\} message: \{\n\s+if uncopied \{ Text\.lostSecret \}\n/],
  ['Forms.swift', 'and leaves with what it asked about', /\.onChange\(of: dirty \|\| uncopied\) \{ if !\$1 \{ asking = false \} \}/],
  ['RoutineEditor.swift', 'the form has both guards', /\n\s+\.discardGuard\(dirty: \(start != nil && fields != start\) \|\| desk\?\.session\.pending == true, busy: busy, webhook: webhook\) \{ desk\?\.session\.discard\(\) \}\n\s+\.savesRoutine\(webhook, busy: busy, disabled: !form\.canSave\(fields\) \|\| [^\n]*,\n\s+keepsDraft: desk\?\.session\.pending == true, action: save\)\n/],
  // A routine still being made is looked for, or sent again, by itself or from the strip at the top: it has no webhook yet.
  ['RoutineEditor.swift', 'and no other way to save or to leave with the draft', /^(?:(?!SavingButton|Fechar e manter rascunho|(?<!intent = (?:choice|\.check))\n\s+save\(\)|\{ save\(\))[^])*$/],
  ['FormRecovery.swift', 'whose strip sends only while it is being made', /if session\.creating \{(?:(?!\n {16}\} else if session\.action == \.edit \{)[^])*send\(\.check\)(?:(?!\n {16}\} else if session\.action == \.edit \{)[^])*send\(\.retry\)(?:(?!send\()[^])*\n {16}\} else if session\.action == \.edit \{(?:(?!send\()[^])*\.confirmationDialog\("Criar outro item\?"/],
  ['RoutineSources.swift', 'whoever only sees the routine has the first', /\n\s+\.discardGuard\("Fechar", dirty: false, webhook: webhook\)\n/],
  ['RoutineSources.swift', 'and no other way out', /^(?:(?!dismiss\(\))[^])*$/],
  ['RoutineWebhook.swift', 'saving waits, then asks', /SavingButton\("Salvar", busy: held, disabled: disabled\) \{\n\s+if held \{ return \}\n\s+if uncopied \{ asking = true \} else \{ save\(\) \}\n/],
  ['RoutineWebhook.swift', 'for the same two', /struct SavesRoutine: ViewModifier \{[^]*var held: Bool \{ busy \|\| webhook\?\.waiting == true \}\n\s+private var uncopied: Bool \{ webhook\?\.uncopied == true \}/],
  ['RoutineWebhook.swift', 'and only yes saves', /\.asksOverSecret\("Salvar sem copiar o segredo\?", "Salvar mesmo assim", isPresented: \$asking, action: save\)\n/],
  ['RoutineWebhook.swift', 'leaving with the draft kept waits, then asks', /if keepsDraft \{\n\s+ToolbarItem\(placement: \.secondaryAction\) \{\n\s+Button\("Fechar e manter rascunho"\) \{\n\s+if held \{ return \}\n\s+if uncopied \{ closing = true \} else \{ dismiss\(\) \}\n\s+\}\n\s+\.disabled\(held\)/],
  ['RoutineWebhook.swift', 'and only yes leaves', /\.asksOverSecret\("Fechar sem copiar o segredo\?", "Fechar mesmo assim", isPresented: \$closing\) \{ dismiss\(\) \}\n\s+\.onChange\(of: uncopied\) \{ if !\$1 \{ asking = false; closing = false \} \}/],
  ['RoutineWebhook.swift', 'the question says why', /confirmationDialog\(question, isPresented: isPresented, titleVisibility: \.visible\) \{\n\s+Button\(anyway, role: \.destructive, action: action\)\n\s+Button\("Voltar", role: \.cancel\) \{\}\n\s+\} message: \{\n\s+Text\.lostSecret\n/],
  ['RoutineWebhook.swift', 'the button that copies says so to the shelf', /Button\("Copiar segredo"\) \{\n\s+guard shelf\.secret == secret else \{ return \}\n\s+UIPasteboard\.general\.setItems\((?:(?!\n {16}\}\n)[^])*\n\s+shelf\.copied\(secret\)\n/],
  ['RoutineWebhook.swift', 'and hiding the secret asks the same', /Button\("Fechar"\) \{ if shelf\.uncopied \{ hiding = true \} else \{ shelf\.dismissSecret\(\) \} \}\n\s+\.asksOverSecret\("Fechar sem copiar o segredo\?", "Fechar mesmo assim", isPresented: \$hiding\) \{ shelf\.dismissSecret\(\) \}/],
])('a secret nobody copied, on the iPhone (%s): %s', (file, _what, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// The Android Store is run against a server that keeps what it is sent (Store.test.ts, and the root's
// test/postgres-mobile-preferences.test.ts). The iPhone's isn't, so what it writes in the call is read here.
const PREFERENCES = {
  setMyTheme: 'theme', setMyLanguage: 'language', pauseAgents: 'paused', setMyPicture: 'picture', putOffFirstSetup: 'later', endArrival: undefined,
}

describe.each([['iPhone', 'ios/Tucano/Store.swift'], ['Android', 'android/src/app/Store.ts']])('the preferences in the %s Store', (_, store) => {
  it.each(Object.entries(PREFERENCES))('%s says what the server reads: %s', (method, param) => {
    const code = readFileSync(join(mobile, store), 'utf8')
    const sent = [...code.matchAll(new RegExp(`["']${method}["'], [[{]:?\\s*["']?(\\w+)?`, 'g'))].map((call) => call[1])
    expect(sent).toEqual([param])
  })
})

// No test draws the screens, so what decides these two is read in them.
it('only an admin sees the button that pauses everything, and each step of the opening is told as it is left', () => {
  const screens = join(mobile, 'android/src/screens')
  expect(readFileSync(join(screens, 'More.tsx'), 'utf8')).toMatch(/\n( *)\{store\.isAdmin \? \((?:(?!\n\1\) : null\})[\s\S])*Pausar tudo/)
  expect(readFileSync(join(screens, 'Onboarding.tsx'), 'utf8')).toMatch(/store\.leftStep\(step, later\)/)
  const iphone = (file: string): string => readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')
  expect(iphone('Root.swift')).toMatch(/\n( *)if store\.isAdmin \{(?:(?!\n\1\}\n)[\s\S])*Pausar tudo/)
  // The Android's is drawn in Paused.test.ts.
  expect(iphone('Paused.swift')).toMatch(/if store\.isAdmin, store\.serves\("pauseAgents"\) \{\s+Button \{ Task \{ await store\.setPaused\(false\)/)
  expect(iphone('Onboarding.swift')).toMatch(/store\.leftStep\(step, later: later\)/)
})

// The same: Store.test.ts and Nav.test.ts say when each area is there, and here is that every way in asks.
it('the ways into the wiki, the memory, the skills and the routines go with them', () => {
  const [more, team, root, screens] = ['android/src/screens/More.tsx', 'android/src/screens/Team.tsx', 'ios/Tucano/Root.swift', 'ios/Tucano/Screens.swift']
    .map((path) => readFileSync(join(mobile, path), 'utf8'))
  for (const [area, route] of [['routines', 'Routines'], ['memory', 'Memory'], ['skills', 'Skills'], ['wiki', 'WikiChanges']]) {
    expect(more).toMatch(new RegExp(`\\{store\\.has\\('${area}'\\) \\? \\(\\s+<Link(?:(?! : null)[\\s\\S])*nav\\.open\\(Route\\.${route}\\)`))
    expect(root).toMatch(new RegExp(`if store\\.has\\(\\.${area}\\) \\{ link\\(\\.${route[0].toLowerCase()}${route.slice(1)},`))
  }
  expect(team).toMatch(/\.\.\.\(store\.has\('wiki'\) \? \[t\('Wiki'\)\] : \[\]\)/)
  expect(screens).toMatch(/\(store\.has\(\.wiki\) \? \[String\(localized: "Wiki"\)\] : \[\]\)/)
  expect(readFileSync(join(mobile, 'android/src/app/Root.tsx'), 'utf8')).toMatch(/if \(area !== null && !store\.has\(area\)\) return <NotServed /)
  expect(root).toMatch(/if let area = route\.area, !store\.has\(area\) \{\s+NotServed\(\)\.lineNotice\(at: \.bottom\)\s+\}/)
})

// What the Core decides has its tests there (PreferencesTests.swift). That the app asks it, and when, is read here.
const KEPT: Record<string, [string, RegExp][]> = {
  'signed out, the preferences and the look of who was here go': [
    ['Store.swift', /if phase == \.signedOut \{\s+eraseOffline\(\)(?:(?!\n {12}\}\n)[\s\S])*\n {16}preferences\.left\(\)\n/],
    ['Offline.swift', /static func erase\((?:(?!\n {4}\}\n)[\s\S])*\n {8}UserDefaults\.standard\.removeObject\(forKey: Spoken\.key\(id\)\)/],
    ['Offline.swift', /static func erase\((?:(?!\n {4}\}\n)[\s\S])*\n {8}UserDefaults\.standard\.set\(Look\.system\.rawValue, forKey: "appearance"\)/],
  ],
  // The Android's is in app/__tests__/Brand.test.ts, and what the name itself does in BrandTests.swift.
  'the words say the name of the server that is open, and nothing waits for it': [
    ['Root.swift', /\.onAppear \{\s+Spoken\.shared\.remember\(server\.id\)\s+BrandNames\.shared\.opened\(server\.id\)\s+\}/],
    ['Root.swift', /\.onChange\(of: store\.phase == \.live, initial: true\) \{ _, live in\s+if live \{ Task \{ await BrandNames\.shared\.renew\(server\) \} \}\s+\}/],
    ['Root.swift', /\.onDisappear \{\s+store\.stop\(\)\s+Spoken\.shared\.leave\(server\.id\)\s+BrandNames\.shared\.left\(server\.id\)\s+\}/],
    ['Offline.swift', /static func erase\((?:(?!\n {4}\}\n)[\s\S])*\n {8}BrandNames\.shared\.erase\(id\)\n/],
    ['Root.swift', /GroupLabel\(text: BrandNames\.shared\.name\)/],
    ['FirstAgent.swift', /"Oi! \\\(BrandNames\.shared\.name\) está no ar/],
    ['Invites.swift', /"Entre no nosso time em \\\(BrandNames\.shared\.name\) por este link \(vale por 7 dias\)"/],
  ],
  'before a server, the words say the name of the product': [
    ['Home.swift', /Button\("Ainda não tenho \\\(BrandNames\.shared\.product\)"\)/],
    ['Home.swift', /"Ainda não tem \\\(BrandNames\.shared\.product\)\?"/],
    ['Home.swift', /"Instale \\\(BrandNames\.shared\.product\) e abra /],
    ['Brand.swift', /forResource: "product", withExtension: "json"\)/],
    ['../project.yml', /- path: \.\.\/\.\.\/config\/product\.json\n\s+buildPhase: resources\n/],
  ],
  'the preferences hear the whole state and each piece of news': [
    ['Store.swift', /link\.call\("snapshot"[^\n]*\n[^\n]*\n\s+guard offlineVisit\.confirm\(\) else \{ return false \}\s+preferences\.opened\(snap\.settings\)/],
    ['Store.swift', /case \.settings\(let s\):\s+preferences\.heard\(s\)/],
  ],
  'a step left of the opening is told as a change that may be lost': [
    ['Store.swift', /func putOffFirstSetup\(\) async \{ await tell\(\.putOffFirstSetup\)/],
    ['Store.swift', /func endArrival\(\) async \{ await tell\(\.endArrival\)/],
    ['Store.swift', /let hadAgent = firstSetup\?\.agentId != nil\s+switch await change\(write, has: \{ told\.kept\(setup: self\.firstSetup, arrival: self\.arrival, hadAgent: hadAgent\) \}\)/],
    ['Store.swift', /case \.saved, \.left: return\s+case \.refused\(let why\): problem = "[^\n]*\\\(why\)"\s+case \.unsure: problem = unsureOfSetting\n/],
    ['Store.swift', /var unsureOfSetting: String \{ String\(localized: "Não deu para saber se a configuração foi salva\. Confira antes de tentar de novo\."/],
  ],
  'a change nobody can tell the end of blames no connection': [
    ['Store.swift', /case \.unsure: throw Refusal\(String\(localized: "Não deu para saber se o perfil foi salvo\. Confira antes de tentar de novo\."\), offline: true\)/],
    ['Store.swift', /let doubt = String\(localized: "Não deu para saber se deu certo\. Veja como está o conector antes de tentar de novo\."\)/],
    ['AiAccountScreens.swift', /if desk\.unanswered \{ over\(String\(localized: "Ainda não deu para saber se o código foi aceito, /],
    ['AiAccountScreens.swift', /if desk\.notArrived \{ Text\(notArrived\)[^\n]*UIAccessibility\.post\(notification: \.announcement, argument: notArrived\)/],
    ['SkillScreens.swift', /case \.lost: String\(localized: "A skill ainda não aparece salva\. Tente de novo: [^\n]*\n\s+case \.unsure: String\(localized: "Não deu para saber se a skill foi salva\. Salve de novo: /],
  ],
  'a state asked for again waits for the one on its way': [
    ['Store.swift', /func reload\(\) async -> Bool \{\s+let owner = reader\s+await reread\(\)\s+guard !stopped, owner == reader else \{ return false \}\s+return await catchUp\(\)\s+\}/],
    ['Store.swift', /func reread\(\) async \{ _ = await reloading\?\.value \}/],
  ],
  // What the way back opens, and when, is the Core's to say (LineWaitTests.swift); the Store of Android has these in ComingBack.test.ts.
  'back in the app, the Core is told for how long it was out of sight, and says whether there is a line to ask on': [
    ['Root.swift', /\n {12}case \.active:\n {16}PushCenter\.shared\.start\(\)\n {16}store\.registerPush\(\)\n {16}store\.resume\(\)\n {12}case \.background: store\.pause\(\)\n {12}default: break\n/],
    ['Store.swift', /func resume\(\) \{\n {8}let away = pausedAt\.map \{ Date\(\)\.timeIntervalSince\(\$0\) \}\n {8}pausedAt = nil\n {8}watchNetwork\(\)\n {8}if away != nil, phase != \.signedOut \{ lostPictures\.back\(\) \}\n {8}if phase != \.live \|\| forms\.storageProblem \|\| Link\.stale\(away: away \?\? 0, quiet: 0\) \{ return comeBack\(away\) \}\n {8}Task \{\n {12}if Link\.stale\(away: away \?\? 0, quiet: await link\.quiet\(\)\) \{ return comeBack\(away\) \}\n/],
    ['Store.swift', /func comeBack\(_ away: TimeInterval\?\) \{\n {8}if phase == \.live \{ phase = \.connecting \}\n {8}Task \{ if await link\.comeBack\(away: away\) \{ await catchUp\(\) \} \}\n {4}\}\n/],
  ],
  // What a network that comes back does is the Core's to say (LineWaitTests.swift); the Store of Android has these in ComingBack.test.ts.
  'the Core hears which network the phone is on, only with the app in sight and the store at work': [
    ['Store.swift', /func watchNetwork\(\) \{\n {8}guard network == nil, task != nil, pausedAt == nil else \{ return \}\n {8}network = Task \{ \[link\] in\n {12}for await path in NWPathMonitor\(\) \{\n {16}await link\.network\(path\.status == \.satisfied \? path\.availableInterfaces\.first\?\.name \?\? "" : nil\)\n/],
    ['Store.swift', /func leaveNetwork\(\) \{\n {8}network\?\.cancel\(\)\n {8}network = nil\n {4}\}\n/],
    ['Store.swift', /await link\.incoming\(\) \{\s+guard owner == reader else \{ return \}\s+await self\.handle\(incoming, owner: owner\)\s+\}\n {8}\}\n {8}watchNetwork\(\)\n {4}\}\n/],
    ['Store.swift', /func pause\(\) \{\n {8}pausedAt = Date\(\)\n {8}copying\.now\(\)\n {8}leaveNetwork\(\)\n/],
    ['Store.swift', /func stop\(\) \{(?:(?!\n {4}\}\n)[\s\S])*\n {8}task = nil\n {8}reloading = nil\n {8}leaveNetwork\(\)\n {8}let owner = reader\n {8}Task \{ if owner == reader \{ await link\.stop\(\) \} \}\n {4}\}\n/],
  ],
  // How it waits, and for how long, is the Core's to say (LostPicturesTests.swift); the Store of Android has these in LostPictures.test.ts.
  'a picture that the network lost waits with the app out of sight, and is asked for as it or the line comes back': [
    ['Store.swift', /func pause\(\) \{\n(?:(?!\n {4}\}\n)[\s\S])*\n {8}lostPictures\.pause\(\)\n/],
    ['Store.swift', /func stop\(\) \{\n(?:(?!\n {4}\}\n)[\s\S])*\n {8}lostPictures\.pause\(\)\n/],
    ['Store.swift', /if phase == \.signedOut \{\n(?:(?!\n {12}\}\n)[\s\S])*\n {16}lostPictures\.pause\(\)\n/],
    ['Store.swift', /\n {12}let back = phase != \.live\n {12}loaded = true\n {12}phase = \.live\n {12}forms\.open\(server: server\.id, person: you, served: served, saved: try offline\.formDrafts\(\)\)\n {12}skillBook\.listed = \{ \[weak self\] in self\?\.formAccess\(\.skill, listed: true\) \}\n {12}formAccess\(\.skill, listed: true\)\n {12}formAccess\(\.routine, listed: !withdrawn\.contains\(\.routines\)\)\n {12}if back, pausedAt == nil \{ lostPictures\.back\(\) \}\n/],
  ],
  'one asked for again that doesn’t come is said to who asked, and one that is no picture isn’t kept': [
    ['Artifacts.swift', /struct NoPicture: View \{(?:(?!\n\}\n)[\s\S])*\n {8}\.announces\(missing && asked \? String\(localized: "Não consegui abrir este arquivo\."\) : nil\)\n/],
    ['Artifacts.swift', /private func again\(\) \{\n {8}asked = true\n {8}missing = false\n {8}onNow\?\(nil\)\n {8}picture\?\.ask\(\)\n/],
    ['Artifacts.swift', /guard let came = UIImage\(data: try await store\.fetch\(path\)\) else \{\n {20}store\.spoiled\(path\)\n/],
  ],
  // Another server may have a picture at the same path: neither the one that is there nor the one on its way is shown for it.
  'a picture is of its server, and one that leaves the screen is asked for no more': [
    ['Artifacts.swift', /struct RemoteImage: View \{(?:(?!\n\}\n)[\s\S])*\n {4}private var key: String \{ "\\\(store\.server\.id\)\|\\\(path\)" \}\n/],
    ['Artifacts.swift', /if let image, image\.of == key \{\n {16}drawn\(image\.drawn\)/],
    ['Artifacts.swift', /\n {8}\.task\(id: key\) \{ await watch\(\) \}\n/],
    ['Artifacts.swift', /private func watch\(\) async \{\n {8}let mine = key\n(?:(?!\n {4}\}\n)[\s\S])*\n {16}image = \(of: mine, drawn: came\)\n/],
    ['Artifacts.swift', /for await news in watched\.news \{\n(?:(?!\n {8}\}\n)[\s\S])*\n {8}\}\n {8}watched\.forget\(\)\n {4}\}\n/],
  ],
  // The words are the Core's to say (OpenFileTests.swift); the screen of Android has these in ImageViewer.test.ts.
  'a picture in full is shared as it is there, and with none there the button says why': [
    ['Artifacts.swift', /\n {12}\} catch \{\n[^\n]*\n {16}if !Task\.isCancelled \{ onNow\?\(\.failure\(NotSaved\(error\)\)\) \}\n {16}throw error\n/],
    ['Artifacts.swift', /case \.here\(let came\):\n(?: {16}[^\n]*\n){3} {16}onNow\?\(\.success\(came\)\)\n/],
    ['Artifacts.swift', /RemoteImage\(path: path, name: title, onNow: \{ now = \$0 \}\)/],
    ['Artifacts.swift', /ToolbarItem\(placement: \.primaryAction\) \{ shareButton \}/],
    ['Artifacts.swift', /Button\("Compartilhar", systemImage: "square\.and\.arrow\.up", action: share\)\n {12}\.disabled\(now == nil\)\n {12}\.opacity\(why == nil \? 1 : 0\.4\)\n {12}\.accessibilityHint\(why \?\? ""\)\n/],
    ['Artifacts.swift', /private func share\(\) \{\n {8}guard sharing == nil else \{ return \}\n {8}switch now \{\n {8}case \.success\(let picture\): sharing = \[picture\]\n {8}case \.failure\(let no\): store\.problem = no\.why\n/],
  ],
  'a picture of a conversation says its name, and that it is a button': [
    ['Artifacts.swift', /RemoteImage\(path: a\.path, name: a\.called, most: 280, side: side\) \{ viewing = a \}/],
    ['Artifacts.swift', /ImageViewer\(path: a\.path, title: a\.called\)/],
    ['Artifacts.swift', /\.onTapGesture\(perform: open\)\n {16}\.accessibilityLabel\(name\)\n {16}\.accessibilityAddTraits\(\.isButton\)\n {16}\.accessibilityAction\(\.default, open\)\n/],
    ['Artifacts.swift', /\n {8}\} else \{\n {12}Image\(uiImage: image\)\.resizable\(\)\.scaledToFit\(\)\.accessibilityLabel\(name\)\n/],
  ],
  'a pause, told or accepted, reaches the replies, and what is told the computers too': [
    ['Store.swift', /case \.agentsPaused\(let paused\):\s+preferences\.heard\(paused: paused\)\s+pauseReplies\(\)\s+computers\.doubt\(\)/],
    ['Store.swift', /"pauseAgents"[^\n]*\n\s+if end\.keep != nil \{ self\.pauseReplies\(\) \}/],
    ['Store.swift', /func pauseReplies\(\) \{\s+replyBook\.access\.paused = settings\.raw\["paused"\] == \.bool\(true\)/],
  ],
  'how dark it was picked shows while it is saved, and is kept': [
    ['Store.swift', /func look\(black: Bool\) -> Look \{ preferences\.look\(black: black\) \}/],
    ['Root.swift', /onChange\(of: store\.loaded \? store\.look\(black: black\) : nil, initial: true\)/],
    ['Root.swift', /store\.setLook\(look\) \{ black = \$0 \}/],
  ],
  // What becomes of a send is the Core's to say (AgentFilesTests.swift, OutgoingTests.swift); the Store of Android has these in SendFiles.test.ts.
  'a message whose answer says nothing sure is looked for, and stays in doubt with its own id': [
    ['Store.swift', /return \.refused\n {12}\}\n[^\n]*\n {12}var again: [^\n]*\n {12}if onPostgres \{ again = \{ await self\.wasSent\(message, queued: queued\) \} \}\n {12}let end = await outgoing\.lookedFor\(\n\s+isMine: \{ self\.isMine\(\$0\) \}, here: \{ Array\(self\.stored\.values\) \}, read: \{ await self\.readLast\(conversationId, thread: thread\) \},\n\s+again: again,\n\s+reload: \{ await self\.reload\(\) \}, left: left\)\n/],
    ['Store.swift', /\n {12}if end == \.unsure, !left\(\) \{ problem = String\(localized: "Envio sem confirmação\. Confira a conversa antes de repetir\."\) \}\n {12}return end\n/],
    ['Store.swift', /func wasSent\(_ message: ServerCall, queued: PendingSend\?\) async -> Bool \{\s+guard !stopped, offlineVisit\.canUseCopy, !PendingSend\.requiresReview\(message, server: server\.id\) else \{ return false \}\s+if let queued \{\s+guard let access = sendAccess else \{ return false \}\s+func current\(\) -> Bool \{\s+!stopped && offlineVisit\.canUseCopy && access === sendAccess && !access\.lost && phase == \.live &&\s+offline\.pending\.contains\(where: \{ \$0\.id == queued\.id && \$0\.state == \.sending \}\)/],
    ['Store.swift', /if phase == \.connecting \{ await catchUp\(\) \}\s+guard current\(\) else \{ return false \}\s+if sendStep\(queued, thread: nil, checkedComputers: false\) == \.checkThread \{\s+guard await threadForReply\(queued\) == \.here, current\(\) else \{ return false \}\s+\}\s+if sendStep\(queued, thread: \.here, checkedComputers: false\) == \.checkComputers \{\s+await computers\.read\(\)\s+\}\s+guard current\(\), sendStep\(queued, thread: \.here, checkedComputers: true\) == \.send else \{ return false \}\s+\}\s+do \{ try await link\.call\(message\) \} catch \{ return false \}\s+return true\s+\}/],
    // What it reads is only looked at: put in the conversation, it would leave a hole (OutgoingTests.swift).
    ['Store.swift', /func readLast\([^\n]*-> \[Message\] \{\s+\(try\? await readPage\(conversationId, before: 9_007_199_254_740_991, through: thread\)\.messages\) \?\? \[\]\s+\}/],
    ['Store.swift', /func readPage\([^\n]*\{\s+try await readHistory\(conversationId, \.older\(before: before, through: through\)\)\s+\}/],
    ['Store.swift', /func readHistory\([^\n]*\{\s+let asked = history\.asking\(\)\s+return try await query\.read\(in: id, served: served, current: \{\s+!stopped && phase != \.signedOut && !history\.gone\(id\) && history\.counts\(id, asked: asked\)\s+\}\) \{ try await link\.call\(\$0\) \}\s+\}/],
    ['Store.swift', /let rows = try\? await readHistory\(id, \.thread\(root\.id\)\)\.messages\s+guard current else \{ return \}/],
    ['Store.swift', /same: SameSend\) async -> Bool \{\n[^\n]*\n[^\n]*id: same\.id\(conversationId, text\)\)[^\n]*\n {8}guard visit == self\.visit, end == \.sent else \{ return false \}\n {8}same\.went\(conversationId, text\)/],
    ['Today.swift', /store\.send\(text, to: id, same: store\.todaySends\)/],
    ['Today.swift', /\.onChange\(of: empty\) \{ if \$1 \{ store\.todaySends\.clear\(\) \} \}/],
    ['Chat.swift', /guard sending == nil else \{ return \}[^}]*store\.send\(e, to: conversationId, same: store\.suggestedSends\)/],
    ['Offline.swift', /pending = PendingSend\.recover\(files, server: id\)/],
    ['Offline.swift', /item\.state = \.sending\s+guard try offline\.put\(item\)\.state == \.sending else \{ continue \}\s+let access = SendAccess\(item\.conversation\)\s+sendAccess = access\s+let end = await send\(item\)\s+sendAccess = nil[\s\S]*?item\.ended\(end, lost: access\.lost \|\| lost\(item\.conversation\)/],
    ['../Core/Sources/TucanoCore/PendingSend.swift', /item\.reopened\(\)\s+if review\.contains\(id\.uuidString\) \{ item\.state = \.failed \}\s+pending\.append\(item\)/],
  ],
  'regaining access cannot revive an earlier send': [
    ['Store.swift', /private func clearPhone\(_ id: String, _ messages: Set<String>\) \{\s+if sendAccess\?\.conversation == id \{ sendAccess\?\.lost = true \}/],
  ],
  'signed out, a send says nothing to the next session': [
    ['Store.swift', /private func deliver\([^\n]*\n {8}let visit = visit\n {8}let access = queued == nil \? nil : sendAccess\n {8}let left = \{ @MainActor in visit != self\.visit \|\| access\?\.lost == true \}[\s\S]*?\} catch \{\n {12}guard !left\(\) else \{ return \.unsure \}[^\n]*\n/],
    ['Store.swift', /todaySends\.clear\(\)\n\s+suggestedSends\.clear\(\)\n\s+visit \+= 1/],
    ['Offline.swift', /guard !stopped, offline\.pending\.contains\(where: \{ \$0\.id == item\.id \}\) else \{ return \}/],
  ],
  'a message in doubt says so, and warns before it goes back to the field': [
    ['Offline.swift', /Text\(item\.doubt \? "Sem confirmação" : "Não enviado"\)/],
    ['Offline.swift', /Button\("Editar"\) \{ if item\.doubt \{ editing = item \} else \{ edit\(item\) \} \}/],
    ['Offline.swift', /confirmationDialog\("Esta mensagem pode já estar na conversa"[^\n]*presenting: editing\) \{ item in\s+Button\("Editar"\) \{ edit\(item\) \}\s+\} message: \{ _ in Text\("Confira a conversa antes\. Editada, ela vai como outra mensagem\."\) \}/],
  ],
  // When it may be there twice is the Core's to say (AgentFilesTests.swift).
  'a message the server may know no more goes again only when the person says so, once told': [
    ['../Core/Sources/TucanoCore/PendingSend.swift', /guard !held else \{ return \.duplicate \}/],
    ['Offline.swift', /case \.duplicate: problem = [^\n]*Envio sem confirmação[^\n]*[\s\S]*?item\.state = \.failed\s+try offline\.put\(item\)\s+continue queue/],
    ['Offline.swift', /Button\("Tentar novamente"\) \{ if item\.mayRepeat \{ repeating = item \} else \{ retry\(item, sure: false\) \} \}/],
    ['Offline.swift', /presenting: repeating\) \{ item in\s+Button\("Tentar novamente"\) \{ retry\(item, sure: true\) \}\s+\} message: \{ _ in Text\("Confira a conversa antes\. Enviada de novo agora, ela pode aparecer duas vezes\."\) \}/],
    ['Offline.swift', /guard var item = store\.offline\.pending\.first\(where: \{ \$0\.id == item\.id && \$0\.state == \.failed \}\) else \{ return \}\n\s+item\.retry\(sure: sure\)\n\s+do \{ try store\.offline\.put\(item, manualRetry: true\); store\.flushQueue\(\)/],
  ],
  // What a save says it read, and what it asks, is the Core's to say (AgentFormTests.swift); the Store of Android has these in Agents.test.ts.
  'an agent is saved only over what the person knows of it, and what someone else changed is asked about': [
    ['Store.swift', /try await now\.save\(over: was, known: known, current: \{ agent\(a\.id\) \?\? a \}, send: \{ try await request\("updateAgent", \$0\) \},\s+reread: \{ await reload\(\) && visit == self\.visit \}, mayBeSaved: mayBeSaved\)\n/],
    ['Store.swift', /try await sendAgent\(a, from: was, to: now, known: known, mayBeSaved: mayBeSaved\)\n/],
    ['Store.swift', /let since = lost\.known\(with: known\)\s+try await sendAgent\(made, from: was, to: f, known: since\) \{ if visit == self\.visit \{ lostCreation\?\.mayHave\(\$0, after: since\) \} \}\n/],
    ['Store.swift', /try await makeAgent\(f, handleTyped: handleTyped, first: first, known: known\), visit == self\.visit/],
    ['AgentEditor.swift', /try await store\.updateAgent\(a, from: was, to: now, known: known\) \{ known\.append\(\$0\) \}/],
    ['AgentEditor.swift', /try await store\.createAgent\(now, handleTyped: handleTyped, first: first, known: known\)/],
    ['AgentEditor.swift', /\} catch let e as Overwrite \{\s+replacing = e\n/],
    ['AgentEditor.swift', /Button\("Salvar o meu", role: \.destructive\) \{ Task \{ known\.append\(\.init\(other\.theirs, only: other\.fields\)\); await save\(\) \} \}/],
  ],
  // What tells it is the Core's to say (AiAccountsTests.swift); the Store of Android has these in Store.test.ts.
  'a key put in the place of another goes up whole, and only how it ends and when the one before it was checked stay to tell it': [
    ['Store.swift', /func connectAiKey\([^\n]*\n[^\n]*\n {8}let typed = key\.trimmingCharacters\(in: \.whitespacesAndNewlines\)\n {8}let since = ai\?\.keys\.first \{ \$0\.provider == provider \}\?\.checkedAt\n/],
    ['Store.swift', /changeAi\(provider, \.connectKey\(provider, had: ai\?\.hasTypedKey\(provider\), last4: String\(typed\.suffix\(4\)\), since: since\), late: late\) \{\n {12}try await request\("connectAiProvider", \["provider": \.string\(provider\), "key": \.string\(typed\)\], late: late\)\n/],
  ],
  // When one waits for another is the Core's to say (RepliesTests.swift); the Store of Android has these in Store.test.ts.
  'the replies of a conversation are read once for all the news that comes together, and at once for who acted': [
    ['Store.swift', / func refreshReplies\(_ conversationId: String\) async \{\n {8}guard let since = replyBook\.ask\(conversationId\) else \{ return \}\n {8}await loadReplies\(conversationId, since: since\)\n {8}if replyBook\.landed\(conversationId, since: since\) \{ await refreshReplies\(conversationId\) \}\n {4}\}\n/],
    ['Store.swift', /private func loadReplies\([^\n]*\n {8}let since = asked \?\? replyBook\.reading\(\)\n {8}guard !stopped, phase == \.live, serves\("agentReplies"\), !lost\(conversationId\) else \{ return \.failed \}\n[^\n]*\n[^\n]*as: \[AgentReply\]\.self\), !stopped else \{ return \.failed \}\n {8}guard replyBook\.read\(conversationId, since: since, list\) else \{ return \.overtaken \}\n/],
    ['Store.swift', /func opened\((?:(?!\n {4}\}\n)[\s\S])*Task \{ await refreshReplies\(conversationId\) \}/],
    ['Store.swift', /if replyBook\.answered\(m\) \{(?:(?!\n {12}\}\n)[\s\S])*Task \{ await refreshReplies\(m\.conversationId\) \}/],
    ['Store.swift', /answersLike\(c\) != true, onScreen\.contains\(c\.id\), !moved\.contains\(c\.id\) \{ Task \{ await refreshReplies\(c\.id\) \} \}/],
    ['Store.swift', /func loadOpenReplies\([^\n]*\n {8}for id in Set\(onScreen \+ others \+ replyBook\.doubtful\) \{ Task \{ await refreshReplies\(id\) \} \}/],
    ['Store.swift', /func attempt\(_ reply: AgentReply, [^\n]*\n {8}defer \{ Task \{ await refreshReplies\(reply\.conversationId\) \} \}/],
    ['Store.swift', /func stop\(_ reply: AgentReply\) async \{\n[^\n]*\n {12}guard await self\.loadReplies\(reply\.conversationId\) != \.failed else \{ return false \}\n[^\n]*\n {8}\}\n {8}await loadReplies\(reply\.conversationId\)\n/],
    ['Store.swift', /await readBack\(accepted: failed == nil\) \{\n {16}visit == self\.visit \? await loadReplies\(reply\.conversationId\) : \.failed/],
  ],
  // Which failure is a no is the Core's to say (InviteDeskTests.swift); the Store of Android has these in Store.test.ts.
  'a server that failed is a doubt, as an answer that never came, and only its no takes away what was here': [
    ['Store.swift', /do \{ try await request\("decideApproval", decision\) \} catch \{ failed = error \}(?:(?!\n {4}\}\n)[\s\S])*\n {12}let lost = \(failed as\? Refusal\)\.map \{ !refused\(\$0\) \} \?\? false\n/],
    ['Store.swift', /let id = try await agentDesk\.make\(sent, first: first\)\n[^\n]*\n[^\n]*\n {8}\} catch let r as Refusal where !refused\(r\) \{\n {12}if visit == self\.visit \{ lostCreation = /],
    ['Store.swift', /as: Connections\.self\) \}\n[^\n]*\n {8}catch \{ no = refused\(error\) \}\n[^\n]*\n {8}connectionsUnread = now == nil\n {8}if now != nil \|\| no \{ connections = now \}\n {8}return \(now, no\)\n/],
    ['Store.swift', /catch let lost as Refusal where !refused\(lost\) && session == connectionWork\.session \{(?:(?!\n {8}\} catch)[\s\S])*?\n {12}let has = await askConnections\(\)\n {12}guard connectionWork\.changed\(key, in: session\), !has\.refused else \{ return nil \}/],
    ['Store.swift', /link\.call\("myAiAccounts"\)[^\n]*\n {8}\} catch \{ no = refused\(error\) \}\n(?:[^\n]*\n){2} {8}aiUnread = read == nil\n {8}if read != nil \|\| no \{ ai = read \}\n/],
    ['Store.swift', /catch let lost as Refusal where !refused\(lost\) && session == aiWork\.session \{\n {12}let has = await askAi\(\)\n {12}guard aiWork\.changed\(id, in: session\), !has\.refused else \{ return false \}\n {12}if has\.here\?\.shows\(what\) == true \{ return true \}\n {12}throw Refusal\(lost\.why == late \?/],
    // An answer too late, empty or that can't be read is no refusal, and still says its own words.
    ['Store.swift', /catch Link\.Failure\.timeout where late != nil \{ throw Refusal\(late \?\? "", code: "failed"\) \}/],
    ['Store.swift', /throw Refusal\(String\(localized: "Resposta vazia do servidor\."\), code: "failed"\) \}\n {8}do \{ return try json\.decode\(T\.self\) \} catch is DecodingError \{ throw Refusal\(String\(localized: "Resposta inesperada do servidor\."\), code: "failed"\) \}\n/],
    // A button with no answer looks at the state, and never sends again.
    ['Store.swift', /do \{ try await link\.call\(method, params\) \} catch \{\n[^\n]*\n {12}guard visit == self\.visit, current\(\) else \{ return \}\n {12}if refused\(error\), case Link\.Failure\.refused\(let why, _\) = error \{ return problem = [^\n]*\n {12}let done = await went\(\)\n {12}guard visit == self\.visit, current\(\), !done else \{ return \}\n {12}problem = String\(localized: "Não deu para saber/],
    ['Store.swift', /guard let asked, await self\.reload\(\) else \{ return false \}\n {12}return asked\.shown\(routines: self\.routines, memories: self\.memories\)\n/],
    ['Store.swift', /asked: \.routine\(r\.id, on: on\)\)\n[\s\S]*asked: \.watch\(r\.id, by: you, on: on\)\) \}\n[\s\S]*asked: \.forget\(m\.id\)\) \}\n/],
    ['MemoryUsage.swift', /asked: \.confirm\(m\.id, since: m\.confirmedAt\)\)[\s\S]*asked: \.purge\(m\.id\)\)/],
    ['WikiScreens.swift', /if end == \.unsure \{\n[^\n]*se a página foi apagada[^\n]*\n {16}return\n/],
    ['WikiMore.swift', /if end == \.unsure \{\n[^\n]*se a versão voltou[^\n]*\n {16}return changed\(\)\n/],
    // What the server says goes on whole to the Core, with its code.
    ['Store.swift', /catch Link\.Failure\.refused\(let why, let code\) \{ throw Refusal\(why, code: code\) \}/],
  ],
  'an agent made with the Tuca stays on screen as it was sent': [
    ['FirstAgent.swift', /card\.disabled\(busy\)/],
    ['FirstAgent.swift', /TestFirst\([^\n]*set: \{ if !busy \{ testing = \$0 \} \}\)\)\.disabled\(busy\)/],
    ['FirstAgent.swift', /set: \{ if !busy \{ plan\.name = /],
    ['FirstAgent.swift', /guard !busy else \{ return \}\s+UISelectionFeedbackGenerator\(\)\.selectionChanged\(\)\s+withAnimation\([^\n]*plan\.color = /],
    ['FirstAgent.swift', /Button\("Escolher outro"\) \{ if !busy \{ back\(\) \} \}[^\n]*\.disabled\(busy\)/],
    // The sheet it is in doesn't close under a finger: the last thing said of the whole screen.
    ['FirstAgent.swift', /\n {8}\.interactiveDismissDisabled\(busy\)\n {4}\}\n\n {4}private var card: /],
  ],
  'an agent made with the Tuca is sent once, and one refused lets everything move again': [
    ['FirstAgent.swift', /guard !busy else \{ return \}\s+busy = true\s+defer \{ busy = false \}\s+do \{\s+_ = try await store\.createAgent\(/],
  ],
  'why no agent answers is said over the routines, and by VoiceOver as it begins': [
    ['Store.swift', /var agentsOff: AgentAccess\.Off\? \{ agentAccess\.off\(paused: paused\) \}/],
    ['Screens.swift', /struct RoutinesScreen: View \{(?:(?!\n\}\n)[\s\S])*\n {8}List \{\n\s+if let off = store\.agentsOff \{ PausedNow\(off: off\)/],
    ['Screens.swift', /struct RoutinesScreen: View \{(?:(?!\n\}\n)[\s\S])*\n {8}\.announces\(store\.agentsOff\?\.words\)/],
    ['Paused.swift', /case \.paused: String\(localized: "Os agentes estão pausados agora\."\)\s+case \.service: String\(localized: "Agentes não respondem neste servidor agora\."\)/],
    ['Paused.swift', /struct PausedNow: View \{(?:(?!\n\}\n)[\s\S])*Text\(off\.words\)/],
  ],
  // The iPhone keeps every tab it opened on screen, seen or not. What changed under another tab is read in its place later.
  'what changes on screen is heard only in the tab that is shown, and changing tabs says nothing old': [
    ['Paused.swift', /struct Announces: ViewModifier \{\n    let words: String\?\n    @Environment\(\\\.tabShown\) private var tabShown\b/],
    ['Paused.swift', /func body\(content: Content\) -> some View \{\n\s+content\n\s+\.onAppear \{ shown = true \}\n\s+\.onDisappear \{ shown = false \}\n\s+\.onChange\(of: words\) \{ if shown, tabShown, let words \{ UIAccessibility\.post\(notification: \.announcement, argument: first \? Self\.uncut\(words\) : words\) \} \}\n {4}\}/],
    ['Root.swift', /\.environment\(\\\.tabShown, tab == i\)/],
    ['Chat.swift', /@Entry var tabShown = true/],
    ['Chat.swift', /^(?![\s\S]*(?:UIAccessibility\.post|AccessibilityNotification))[\s\S]*\.announces\(draft\.leaveCleared \? Self\.leaveCleared : nil\)/],
  ],
  // When its card tells is the Core's (ProposalsTests.swift). The answer can come once the person is in another tab.
  'how a proposal ended is heard from its card on screen, or else from the notice over every tab': [
    ['Proposals.swift', /staysToTell: \{ store\.staysToTell\(reply\.id, conversationId, thread: thread\) \}/],
    ['Proposals.swift', /if staysToTell\(\) \{ say\(ending\.words\) \} else \{ store\.tell\(ending\.words, well: ending\.well\) \}/],
    ['Store.swift', /func staysToTell\([^\n]*\{\n\s+showsProposals && replyBook\.staysToTell\(replyId, conversationId, thread: thread, onScreen: onScreen\)\n/],
    ['Chat.swift', /\.onChange\(of: tabShown\) \{ if tabShown \{ store\.opened\(conversationId\) \} else \{ ReplyReader\.shared\.stop\(\); store\.closed\(conversationId\) \} \}/],
  ],
  'a routine runs now only while an agent would do it, and a tap that comes too late says why it did not': [
    ['Store.swift', /func runs\(_ r: Routine\) -> Bool \{ canEdit\(r\) && agentsOff == nil \}/],
    ['Store.swift', /func run\(_ r: Routine\) async \{\s+await asking\.run\(r\.id\) \{ await perform\(\.runRoutine\(r\.id\), failed: String\(localized: "Não consegui rodar a rotina\."\)\) \}\s+\}/],
    ['Screens.swift', /\n( *)if store\.runs\(r\) \{\n\s+Button\("Rodar agora"[^\n]*store\.run\(r\)[^\n]*\n\1\}/],
  ],
  // What it keeps is the Core's to say (RoutineFormTests.swift).
  'a routine is asked for at set times only, and one that something else starts shows none and keeps what starts it': [
    ['RoutineEditor.swift', /if form\.keepsSchedule \{\s+Section\("Quando"\) \{\s+Text\("Este agendamento avançado será mantido\.[^\n]*\n[^\n]*\n\s+\}\n\s+\} else \{\s+Section\("Quando"\) \{\s+DatePicker\("Hora", selection: time, /],
    ['RoutineEditor.swift', /^(?:(?!\.segmented)[\s\S])*$/],
  ],
  // How it is saved, and asked for again once an answer is lost, is the Core's (RoutineDeskTests.swift).
  'a routine asked for again after a lost answer goes through the same desk, kept while the form is open': [
    ['RoutineEditor.swift', /@State private var desk: RoutineDesk\?/],
    // With the fields as they opened, for it to know what was changed: a schedule nobody touched goes as it came.
    ['RoutineEditor.swift', /private var form: RoutineForm \{ RoutineForm\(existing, start: start\) \}/],
    ['RoutineEditor.swift', /let base = form\.opened\([^\n]*\n\s+start = base\s+fields = sending\.rebased\(over: base\)\n/],
    ['RoutineEditor.swift', /guard desk == nil else \{ return \}\s+let sending = RoutineDesk\(store, drafts: store\.forms, existing: original, routines: store\.routines\)\s+desk = sending\n/],
    ['RoutineEditor.swift', /guard !busy, let sending = desk, sending\.session\.current else \{ return \}/],
    ['RoutineEditor.swift', /let done = try await sending\.save\(form, f, in: conversation, store\.routines, intent: choice\)\s+guard sending\.session\.current else \{ return \}/],
    ['RoutineEditor.swift', /^(?:(?!\.saveRoutine\()[\s\S])*$/],
    ['RoutineEditor.swift', /catch \{\s+guard sending\.session\.current else \{ return \}\s+if error is RoutineDesk\.MissingRoutine/],
    ['RoutineEditor.swift', /else if sending\.saved \{ self\.error = String\(localized: "Rotina salva\. Falta ajustar o horário\./],
    ['RoutineEditor.swift', /else if let refusal = error as\? Refusal \{ self\.error = refusal\.localizedDescription \}/],
  ],
  // How each is sent again with its id is the Core's (WikiSourceDeskTests.swift); on Android the Store has these in Leaving.test.ts.
  'a note, a link, a file or a message for the wiki, sent again after a lost answer, goes through the same desk, emptied as the person leaves': [
    ['Store.swift', /lazy var wikiSourceDesk = WikiSourceDesk\(self\)\n/],
    ['Store.swift', /if phase == \.signedOut \{(?:(?!\n {12}\}\n)[\s\S])*\n {16}wikiSourceDesk\.left\(\)\n/],
    ['WikiMore.swift', /try await store\.wikiSourceDesk\.add\(kind == \.note \? \.wikiAddNote\(text, title: title\) : \.wikiAddLink\(text\)\)\n/],
    ['WikiScreens.swift', /try await store\.wikiSourceDesk\.add\(\.wikiAddFile\(url\.lastPathComponent, data\)\)\n/],
    ['Store.swift', /try await keeping\.run\(m\.id\) \{\n[^\n]*\n {12}try await wikiSourceDesk\.keep\(m\.id, text: m\.text\)\n/],
    ['WikiMore.swift', /^(?:(?!request\(\.wikiAdd)[\s\S])*$/],
    ['WikiScreens.swift', /^(?:(?!request\(\.wikiAdd)[\s\S])*$/],
  ],
  // What makes it one is the Core's (AgentDeskTests.swift); the Store of Android has these in Agents.test.ts.
  'an agent asked for again is the one already made, found here or by the server': [
    ['Store.swift', /lazy var agentDesk = AgentDesk \{ \[unowned self\] in try await request\("createAgent", \$0, as: Agent\.self\)\.id \}\n/],
    ['Store.swift', /if phase == \.signedOut \{(?:(?!\n {12}\}\n)[\s\S])*\n {16}lostCreation = nil\n {16}agentDesk\.left\(\)\n/],
    ['Store.swift', /lostCreation = nil\n {16}agentDesk\.found\(lost\.sent\)\n {16}return made\.id\n/],
    ['Store.swift', /let sent = f\.creation\(handleTyped: handleTyped\)\n[^\n]*\n {8}func settled\(\) \{ if visit == self\.visit, lostCreation\?\.isOf\(f\.name\) == true \{ lostCreation = nil \} \}\n/],
    ['Store.swift', /agentDesk\.make\(sent, first: first\)\n {12}settled\(\)\n {12}return id\n/],
    ['Store.swift', /lostCreation = LostCreation\(asked: f, sent: sent, before: before\)/],
    ['Store.swift', /where refusedAs\(r, "not-found"\) \{\n {12}settled\(\)\n {12}throw r\n/],
  ],
  // How it is sent again with its id is the Core's (OwnMemoryDeskTests.swift); on Android the Store has it in Leaving.test.ts.
  'a memory written by hand, sent again after a lost answer, goes through the same desk, emptied as the person leaves': [
    ['Store.swift', /lazy var memoryDesk = OwnMemoryDesk\(self\)\n/],
    ['Store.swift', /if phase == \.signedOut \{(?:(?!\n {12}\}\n)[\s\S])*\n {16}memoryDesk\.left\(\)\n/],
    // What was typed stays: the form closes only after the answer.
    ['MemoryUsage.swift', /else \{ try await store\.memoryDesk\.add\(text\) \}\n[^\n]*\n {12}dismiss\(\)\n {8}\} catch \{ self\.error = error\.localizedDescription \}\n/],
  ],
  // Android's is drawn in Store.test.ts.
  'routine recovery checks editable routines on PostgreSQL and waits for a fresh snapshot elsewhere': [
    ['Store.swift', /func routinesNow\(\) async throws -> \[Routine\] \{\s+if onPostgres \{ return try await request\(\.listRoutines, as: \[Routine\]\.self\)\.filter\(canEdit\) \}\s+guard await reload\(\) else \{ throw CancellationError\(\) \}\s+return routines\s+\}/],
  ],
  // What is kept and which message opens are the Core's to say (ReadingPlacesTests.swift, ReturnPlaceTests.swift); on Android the
  // Store has these in Leaving.test.ts, the notice in Notices.test.ts and the list in ReadingPlace.test.ts.
  'where the person stopped reading goes with who signed out, and with a conversation they lost': [
    ['Store.swift', /if phase == \.signedOut \{\s+eraseOffline\(\)\n/],
    ['Store.swift', /func eraseOffline\(\) \{\s+offlineVisit\.signOut\(stopped: stopped\) \{ scope in\s+Offline\.erase\(server\.id, scope: scope\)\s+offline\.reset\(\)\s+places\.left\(\)\n/],
    ['Offline.swift', /static func erase\((?:(?!\n {4}\}\n)[\s\S])*\n {8}ReadingPlaces\.erase\(id\.uuidString\)\n/],
    ['Offline.swift', /func savePlaces\(_ kept: Data\?\) \{\n {8}if let kept, \(try\? write\(kept, "places"\)\) != nil \{ return \}\n {8}try\? FileManager\.default\.removeItem\(at: folder\.appending\(path: "places"\)\)\n/],
    ['Store.swift', /\n {8}places = ReadingPlaces\(server: server\.id\.uuidString, kept: local\.places\(\), person: recent\?\.you\) \{ local\.savePlaces\(\$0\) \}\n/],
    ['Store.swift', /\n {12}offline\.draftFiles\.keep\(of: here\)\n {12}places\.opened\(snap\.you, here\)\n/],
    ['Store.swift', /\n {8}offline\.leave\(id, left\)\n {8}places\.forget\(id\)\n/],
  ],
  'where the person stopped reading is kept as they leave the list, its tab or the app, and only by the visit that read it': [
    ['Chat.swift', /\.onAppear \{ if reading\.visit == nil \{ reading\.visit = store\.places\.visit\(name\) \} \}\n/],
    ['Chat.swift', /\.onDisappear \{ if tabShown \{ remember\(\) \} \}\n/],
    ['Chat.swift', /\.onChange\(of: tabShown\) \{ if !tabShown \{ remember\(\) \} \}\n/],
    ['Chat.swift', /\.onChange\(of: scene\) \{ if scene == \.background, tabShown \{ remember\(\) \} \}\n/],
    ['Chat.swift', /func remember\(\) \{\n {8}guard reading\.back\.there, let visit = reading\.visit else \{ return \}\n(?:(?!\n {4}\}\n)[\s\S])*ReadingSpot\(rows, in: reading\.view, atEnd: atBottom\) \{ store\.places\.keep\(visit, spot\) \}/],
  ],
  'the messages back to where the person stopped are asked for again only when nothing was said of them': [
    ['Store.swift', /func loadBackTo\([^\n]*\n {8}var end = await askOlder\(conversationId, through: through\)\n[^\n]*\n {8}for _ in 0\.\.<2 where end == \.stale \{ end = await askOlder\(conversationId, through: through\) \}\n {8}return end == \.came \|\| end == \.nothing\n/],
    ['Store.swift', /var gone: Older \{ stopped \|\| phase == \.signedOut \|\| history\.gone\(conversationId\) \? \.lost : \.stale \}/],
    ['Store.swift', /problem = String\(localized: "Não consegui trazer as mensagens anteriores\."\)\n {12}return \.lost\n/],
    ['Chat.swift', /if await store\.loadBackTo\(conversationId, through: through\) \{ reading\.back\.answered\(through\) \}/],
    ['Chat.swift', /\.onChange\(of: Ask\(through: reading\.back\.through, live: store\.phase == \.live\), initial: true\) \{ _, ask in lookBack\(ask\) \}/],
  ],
  'a notice, a search, a finger and the way to the end all come before where the person stopped': [
    ['Root.swift', /store\.openForNotice\(c, thread: o\.thread\)\n {12}paths\[1\] = \[\.chat\(c\)\]\n/],
    ['Root.swift', /paths\[1\]\.append\(\.thread\(c, thread\)\) \}\n {16}else \{ store\.openForNotice\(c, thread: nil\) \}\n/],
    ['Store.swift', /func openForNotice\([^\n]*\n {8}places\.notice\(conversationId, thread: thread\)\n {8}latest = Latest\([^\n]*times: \(latest\?\.times \?\? 0\) \+ 1\)\n/],
    ['Chat.swift', /\.onChange\(of: store\.latest\) \{ _, latest in\n {16}guard latest\?\.name == name else \{ return \}\n {16}reading\.visit = store\.places\.visit\(name\)\n {16}goToEnd\(proxy, animated: false\)\n/],
    ['Chat.swift', /let saved = focused \? nil : store\.places\.of\(/],
    ['Chat.swift', /let id = sought, let i = [^\n]*\n {16}reading\.back\.stop\(\)\n/],
    ['Chat.swift', /\.modifier\(HandScroll \{\n {16}reading\.back\.stop\(\)\n {16}reading\.focus = nil\n {12}\}\)/],
    ['Chat.swift', /onScrollPhaseChange \{ _, phase in if phase == \.interacting \{ heard\(\) \} \}/],
    ['Chat.swift', /func goToEnd\([^\n]*\n {8}reading\.back\.stop\(\)\n {8}reading\.focus = nil\n {8}atBottom = true\n/],
  ],
  // The rows a search brings grow the list under it: taken for someone at the end, the person was pulled there.
  'the message a search found stays in the middle while the rows around it are laid out': [
    ['Chat.swift', /if m\.id == reading\.focus \{ DispatchQueue\.main\.async \{ center\(proxy\) \} \}/],
    ['Chat.swift', /atBottom = false\n {16}highlight = id\n {16}reading\.focus = id\n/],
    ['Chat.swift', /let end = view\.atEnd && !reading\.back\.looking && reading\.focus == nil\n/],
    ['Chat.swift', /func center\([^\n]*\n {8}if let id = reading\.focus \{ proxy\.scrollTo\(id, anchor: \.center\) \}\n/],
  ],
  'a new message takes only who is at the end there, and a button leads the others to it': [
    ['Chat.swift', /if Returning\.newTakesToEnd\(atEnd: atBottom, live: was\.live, mine: store\.isMine\(last\.author\)\) \{ goToEnd\(proxy, animated: true\) \}/],
    ['Chat.swift', /Returning\.rows\(all, asked: shown, backTo: \[goal\?\.id, atBottom \? nil : reading\.drawn\.first\?\.id\]\)/],
    ['Chat.swift', /let away = view\.far && !atBottom\n/],
    ['Chat.swift', /if far && placed \{ endButton\(proxy\) \}/],
    ['Chat.swift', /Button \{ goToEnd\(proxy, animated: true\) \} label: \{(?:(?!\n {4}\}\n)[\s\S])*\.accessibilityLabel\("Ir para o fim da conversa"\)/],
  ],
  // One at a time for each is the Core's to say (Turns, ProposalsTests.swift).
  'a connector edit reads its own receipt and ignores an answer after leaving the session': [
    ['Store.swift', /if case \.edit\(let c\) = target \{\s+let clientId = UUID\(\)\.uuidString\n[^\n]*\n\s+return try await changeConnection\(c\.id, what, went: \.connected, doubt: unconfirmed, receipt: clientId\) \{\s+try await request\("editConnection", p\.merging\(\["clientId": \.string\(clientId\)\]/],
    ['Store.swift', /catch let lost as Refusal where !refused\(lost\) && session == connectionWork\.session \{\s+if let receipt \{\s+let done = try\? await request\("connectionEditDone", \["clientId": \.string\(receipt\)\], as: Bool\.self\)\s+if done == true \{ return connectionWork\.changed\(key, in: session\) \? went : nil \}\s+guard session == connectionWork\.session else \{ return nil \}\s+\}\s+let has = await askConnections\(\)/],
  ],
  'a routine asked to run is off until the answer comes, and only that one': [
    ['Store.swift', /func isAsking\(_ r: Routine\) -> Bool \{ asking\.has\(r\.id\) \}/],
    ['Store.swift', /\n {16}asking = Turns\(\)\n {16}todaySends\.clear\(\)\n/],
    ['Screens.swift', /Button\("Rodar agora"[^\n]*\.disabled\(store\.isAsking\(r\)\)\n/],
    ['Screens.swift', /\.onTapGesture \{\s+guard !store\.isAsking\(r\) else \{ return \}[^\n]*\n\s+if store\.opens\(r\) \{ editing = r \}/],
  ],
  'who answers whom an invite brought is read again when that changes, and an older read is left': [
    ['Store.swift', /case \.agent\(let a\):(?:(?!\n {8}case )[\s\S])*readArrival\(\)/],
    ['Store.swift', /case \.people\(let list, let gone\):(?:(?!\n {8}case )[\s\S])*readArrival\(\)/],
    ['Store.swift', /case \.ai:(?:(?!\n {8}case )[\s\S])*readArrival\(\)/],
    ['Store.swift', /arrival = snap\.arrival\s+arrivalReads\.told\(\)/],
    ['Store.swift', /if newsMeanwhile \{(?:(?!\n {12}\}\n)[\s\S])*readArrival\(\)/],
    ['Store.swift', /newsMeanwhile = true\n\s+guard arrival != nil, phase == \.live, serves\("arrival"\), arrivalReads\.ask\(\) else \{ return \}/],
    ['Store.swift', /guard !stopped, phase == \.live, let was = arrival else \{ return \}\s+if keep, case \.success\(let answer\) = came \{ arrival = Arrival\.after\(answer, was: was\) \}\s+if again \{ await readArrival\(\) \}/],
  ],
  'the arrival follows the pause and the AI service': [
    ['Onboarding.swift', /var team: \[Agent\] \{ arrival\?\.team\(among: store\.agents, off: store\.agentsOff\) \?\? \[\] \}/],
    ['Onboarding.swift', /switch Arrival\.Team\(agents: team\.count, paused: store\.agentsOff == \.paused\) \{/],
    ['Onboarding.swift', /case \.paused: said\.append\(AgentAccess\.Off\.paused\.words\)\n/],
    ['Onboarding.swift', /case \.nobody:\s+said\.append\(String\(localized: "Ainda não há agente que responda a você\."\)\)/],
    ['Onboarding.swift', /struct TeamStep: View \{(?:(?!\n\}\n)[\s\S])*\n\s+Text\(words\)\n(?:(?!\n\}\n)[\s\S])*\n {8}\.announces\(words\)/],
  ],
  'what to ask an agent first waits for one to answer, and the notice over the field is said': [
    ['Store.swift', /return agentAccess\.offOver\(alone: alone, paused: replyBook\.pausedOver\(conversationId, thread: thread, alone: alone\)\)/],
    ['Paused.swift', /case \.paused: String\(localized: "Os agentes estão pausados\. Suas mensagens para [^\n]*\n\s+case \.service: String\(localized: "Agentes não respondem neste servidor agora\. Suas mensagens para /],
    ['Paused.swift', /struct PausedMention: View \{(?:(?!\n\}\n)[\s\S])*if let off = store\.agentsOff, store\.offOver\(conversationId, thread: thread\) == nil \{\s+Text\(off\.words\)/],
    ['Chat.swift', /struct Hello: View \{(?:(?!\n\}\n)[\s\S])*let examples = [^\n]*\|\| store\.offOver\(conversationId, thread: nil\) != nil \? \[\] : /],
    ['Paused.swift', /struct PausedOver: View \{(?:(?!\n\}\n)[\s\S])*\n {8}\.announces\(said\)/],
  ],
  'a memory deleted while it is changed is said, on the screen and by VoiceOver, with what was typed left there and no way to save it': [
    ['AgentMemories.swift', /\.sheet\(item: Binding\(get: \{ desk\.shelf\?\.editing \}/],
    ['AgentMemories.swift', /if shelf\.gone \{ Section \{ Text\(Self\.gone\)/],
    ['AgentMemories.swift', /if !shelf\.gone \{\s+ToolbarItem\(placement: \.confirmationAction\) \{\s+SavingButton\("Salvar"/],
    ['AgentMemories.swift', /if !memory\.used, !shelf\.gone \{ Text\("Para usar de novo/],
    ['AgentMemories.swift', /static var gone: String \{ String\(localized: "Esta memória foi apagada [^"]*"\) \}/],
    ['AgentMemories.swift', /TextField\("Texto da memória", text: \$text[^\n]*\.disabled\(busy\)\n/],
    ['AgentMemories.swift', /var heard: String\? \{ shelf\.gone \? Self\.gone : /],
    ['AgentMemories.swift', /\.onChange\(of: heard\) \{ if let heard \{ UIAccessibility\.post\(notification: \.announcement, argument: heard\) \} \}/],
    // Its question scrolls by itself: the system's own, as the Android app's does in Dialog.test.ts.
    ['AgentMemories.swift', /\.confirmationDialog\("Apagar esta memória\?"/],
  ],
  'a text saved longer than its field stays whole': [
    ['Join.swift', /onChange\(of: name\) \{ before, now in name = limited\(before, now, max: 60, saved: store\.me\?\.name \?\? ""\) \}/],
    ['Join.swift', /onChange\(of: about\) \{ before, now in about = limited\(before, now, max: 200, saved: was \?\? ""\) \}/],
    ['Onboarding.swift', /onChange\(of: name\) \{ before, now in name = limited\(before, now, max: 60, saved: store\.me\?\.name \?\? ""\) \}/],
  ],
}

it.each(Object.entries(KEPT))('on the iPhone, %s', (_, asks) => {
  for (const [file, how] of asks) expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(how)
})

// `announces` asks whether its tab is the one shown. These speak without asking, and none can be under another tab.
const SPEAKS: Record<string, [number, string]> = {
  'AgentMemories.swift': [1, 'a change to what a sheet shows'],
  'AgentTransfer.swift': [3, 'a change to what a sheet shows'],
  'AiAccountScreens.swift': [1, 'words that come up in a sheet'],
  'AiLimits.swift': [2, 'words that come up in a sheet'],
  'Invites.swift': [1, 'a tap in a sheet'],
  'Overlay.swift': [1, 'the banner over every tab'],
  'Paused.swift': [1, '`announces` itself'],
  'Proposals.swift': [1, 'the card of a conversation on screen'],
  'Replies.swift': [1, 'a change to what a sheet shows'],
  'RoutineSources.swift': [2, 'a change to what a sheet shows, and `announce` itself'],
  'RoutineWebhook.swift': [2, 'copy buttons in a routine sheet'],
  'Store.swift': [1, 'the notice over every tab'],
  'WebView.swift': [1, 'words that come up in a sheet or a cover'],
}

it('on the iPhone, nothing else speaks without asking whether its tab is shown', () => {
  const dir = join(mobile, 'ios/Tucano')
  const posts = readdirSync(dir).filter((file) => file.endsWith('.swift')).map((file) => {
    const code = readFileSync(join(dir, file), 'utf8')
    return [file, code.match(/UIAccessibility\.post\(|AccessibilityNotification\.|(?<!func )\bannounce\(/g)?.length ?? 0] as const
  })
  expect(Object.fromEntries(posts.filter(([, n]) => n > 0))).toEqual(Object.fromEntries(Object.entries(SPEAKS).map(([file, [n]]) => [file, n])))
})

// What goes with a conversation this person lost is the Core's to say (HistoryTests, NoticeTests). That the iPhone asks it, and with what,
// is read here: its Store has no tests of its own. Android's are run (Leaving.test.ts).
const LOST: Record<string, [string, RegExp][]> = {
  'a notice looks again at whether its conversation went': [
    ['Store.swift', /await Notice\.give\(lost: \{ phase == \.signedOut \|\| history\.gone\(conversationId\) \}\) \{\s+try\? await center\.add\(UNNotificationRequest\(identifier: id, /],
    ['Store.swift', /\} take: \{\s+center\.removePendingNotificationRequests\(withIdentifiers: \[id\]\)\s+center\.removeDeliveredNotifications\(withIdentifiers: \[id\]\)\s+\}/],
  ],
  'the files of a message taken back, or taken away to make room, leave every list, but for the ones it still brings': [
    ['Store.swift', /case \.messageChanged\(let m\):(?:(?!\n {8}case |if history\.changed)[\s\S])*if m\.deleted \|\| m\.filesRemoved != nil \{\s+let left = artifacts\.filter \{ file in file\.messageId != m\.id \|\| m\.attachments\.contains \{ \$0\.id == file\.id \} \}\s+if left\.count < artifacts\.count \{ artifacts = left \}/],
  ],
  'nor does the list of an older server keep the ones it says went for good, and it keeps the ones it doesn’t say': [
    ['Store.swift', /case \.messagesRemoved\(let ids, let files\):(?:(?!\n {8}case |artifacts)[\s\S])*if !files\.isEmpty \{ artifacts\.removeAll \{ files\.contains\(\$0\.id\) \} \}\n {8}case /],
  ],
  'a message taken back leaves the copy on the phone soon, or as the app goes': [
    ['Store.swift', /case \.messageChanged\(let m\):(?:(?!\n {8}case )[\s\S])*let before = messageById\(m\.id\)\s+let archiveChanged = before\?\.threadArchivedAt != m\.threadArchivedAt\s+let filesTaken = before\?\.filesRemoved != m\.filesRemoved\s+if history\.changed\(m\) \{\s+bump\(\)\s+if m\.deleted \|\| archiveChanged \|\| filesTaken \{ copying\.soon\(\) \}\s+\}/],
    ['Store.swift', /case \.messagesRemoved\(let ids, let files\):\s+history\.removed\(ids\)\s+threadRoots\.removed\(ids\)\s+bump\(\)\s+copying\.soon\(\)/],
    ['Store.swift', /lazy var copying = OneWrite \{ \[weak self\] in\s+guard let self, offline\.hasCopy else \{ return \}\s+keepCopy\(\)\s+\}/],
    ['Store.swift', /func keepCopy\(\) \{\s+copying\.drop\(\)\s+guard offlineVisit\.canFlushCopy else \{ return \}\s+offline\.cache\(/],
    ['Store.swift', /if phase == \.signedOut \{(?:(?!\n {12}\}\n)[\s\S])*\n {16}copying\.drop\(\)\n/],
    ['Store.swift', /func pause\(\) \{\s+pausedAt = Date\(\)\s+copying\.now\(\)/],
    ['Store.swift', /func stop\(\) \{\s+stopped = true\s+copying\.now\(\)/],
  ],
  'the pages from before a whole state are read again': [
    ['Store.swift', /history\.open\(snap, asked: asked, keep: loaded, openInTabs: openInTabs\)\n/],
    // Of every screen in every tab: one under another, or in a tab not shown, is alive too.
    ['Root.swift', /\n {8}\.onChange\(of: paths, initial: true\) \{ store\.openInTabs = paths\.conversations\(\\\.conversation\) \}\n/],
    ['Screens.swift', /var conversation: String\? \{\s+switch self \{\s+case \.chat\(let id\), \.thread\(let id, _\): id\s+default: nil\s+\}/],
    ['Store.swift', /loaded = true\n {12}phase = \.live\n(?:(?! {12}return true\n)[\s\S])*\n {12}Task \{ await renewPages\(\); await settleDraftFiles\(\) \}\n/],
    ['Store.swift', /for id in history\.stale\.sorted\(by: \{ a, b in a == open && b != open \}\) \{\s+while let page = history\.again\(id\) \{\s+let now = try\? await readPage\(id, before: page\.before, through: page\.through\)\s+if over \{ return \}\s+guard history\.counts\(page\) else \{ break \}\s+if now\.flatMap\(\{ try\? history\.renew\(page, \$0\.messages, since: \$0\.since\) \}\) == nil \{ history\.putOff\(page\) \}\s+revision \+= 1\s+copying\.soon\(\)\s+\}/],
    // Each thread on its own once the one before it ended; and nothing more once the line goes, or another whole state comes.
    ['Store.swift', /\n {12}for root in history\.alone\(id\) where history\.alone\(id\)\.contains\(root\) \{[^\n]*\n\s+await lookForThread\(id, root\)\s+if over \{ return \}\s+copying\.soon\(\)\s+\}/],
    ['Store.swift', /var over: Bool \{ stopped \|\| mine != renewals \|\| phase != \.live \}/],
  ],
  'a draft file with the name of before has an end': [
    ['Store.swift', /known = Array\(drafts\.keys\) \+ openDrafts\.keys \+ conversations\.map \{ \$0\.id \+ "\|" \} \+ stored\.values\.map \{ \$0\.conversationId \+ "\|" \+ \$0\.id \}\n/],
    ['Store.swift', /draftFiles\.settle\(known: known, here: \{ !stopped && phase != \.signedOut \? Set\(conversations\.map\(\\\.id\)\) : nil \}\) \{ id, before in\s+try await readPage\(id, before: before, through: nil\)/],
    ['Offline.swift', /guard let data = draftFiles\.read\(key\), let media/],
    ['Offline.swift', /if !empty \{ try write\([^\n]*, DraftFiles\.name\(key\)\) \}\n {8}try draftFiles\.saved\(key, empty: empty\)\n/],
  ],
  'what was being written in a lost conversation goes': [
    // A whole state, with what is left of the ones it doesn't have; and one lost, with the messages that went.
    ['Store.swift', /let here = Set\(conversations\.map\(\\\.id\)\)\n {12}for id in Leaving\.lost\(having: here, before: before\.conversations, drafts: Array\(drafts\.keys\) \+ openDrafts\.keys, waiting: offline\.pending\) \{\s+history\.leave\(id\)\s+clearPhone\(id, Leaving\.messages\(of: id, in: before\.messages\.values\)\)\s+\}\n {12}offline\.draftFiles\.keep\(of: here\)\n/],
    ['Store.swift', /func lose\(_ id: String\) \{\n {8}let messages = history\.leave\(id\)\n {8}conversations\.removeAll \{ \$0\.id == id \}\n {8}artifacts = Access\.files\(artifacts, without: id, messages\)\n {8}clearPhone\(id, messages\)\n/],
    ['Store.swift', /let left = Leaving\(id, messages: messages, typed: drafts\.keys, open: openDrafts\.keys, waiting: offline\.pending\)\n {8}for key in left\.open \{\n {12}openDrafts\[key\]\?\.discard\(\)\n {12}openDrafts\[key\] = nil\n {8}\}\n {8}for key in left\.typed \{ drafts\[key\] = nil \}\n {8}if !left\.typed\.isEmpty \{ UserDefaults\.standard\.set\(drafts, forKey: draftsKey\) \}\n {8}offline\.leave\(id, left\)\n {8}places\.forget\(id\)\n/],
    ['Offline.swift', /func leave\(_ conversation: String, _ left: Leaving\) \{\n {8}draftFiles\.leave\(conversation, keys: left\.files\)\n {8}for item in left\.sends \{ try\? discard\(item\) \}\n/],
  ],
  'an open search shows nothing of it': [
    ['Store.swift', /func found\(_ hits: \[MessageHit\]\) -> \[MessageHit\] \{\s+_ = revision [^\n]*\n\s+return Access\.found\(hits, without: history\.gone\)/],
    ['Find.swift', /let shown = store\.found\(hits\)\n[\s\S]*ForEach\(shown\) \{ hit in result\(hit\.location/],
    ['Find.swift', /^(?:(?!ForEach\(hits\))[\s\S])*$/],
  ],
  'the bytes of files are only of the ones there now, however they went': [
    ['Store.swift', /\n {4}var artifacts: \[Artifact\] = \[\] \{ didSet \{ listFiles\(\) \} \} \/\/[^\n]*\n/],
    // The history isn't observed: whatever changes it says so by one of these, and a burst that waits has looked already.
    ['Store.swift', /\n {4}private\(set\) var revision = 0 \{ didSet \{ listFiles\(\) \} \} \/\/[^\n]*\n/],
    ['Store.swift', /\n {4}private func bump\(\) \{\n {8}listFiles\(\) \/\/[^\n]*\n {8}if !bumping /],
    ['Store.swift', /history\.restore\(cached\.messages\)\n {12}listFiles\(\)\n/],
    ['Store.swift', /\n {4}private func listFiles\(\) \{\n {8}guard shelf\.put\(artifacts, index\) else \{ return \}\n {8}allFiles = shelf\.files\n {8}files\.only\(allFiles\.map\(\\\.path\)\)\n {4}\}\n/],
    ['Store.swift', /history\.clear\(\)(?:(?!\n {12}\}\n)[\s\S])*\n {16}revision \+= 1\n/],
    ['Store.swift', /files = KeptFiles\(most: 48 \* 1024 \* 1024\)/],
    ['Store.swift', /if let d = files\.use\(path\) \{ return d \}\s+let d = try await link\.fetch\(path\)\s+if d\.count < 8_000_000 \{ files\.put\(path, d\) \}\s+return d/],
  ],
}

describe.each(Object.entries(LOST))('a conversation lost, on the iPhone: %s', (_, reads) => {
  it.each(reads)('%s', (file, code) => expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code))
})

// Which files a conversation has, and what a message says in one line, is the Core's (ConversationFilesTests.swift). That every
// screen asks it of all the files, and not of the list that only an older server sends, is read here. Android's are run.
it.each([
  ['the search', 'Find.swift', /\n {8}let files = store\.allFiles\.filter \{/],
  ['the files of a conversation', 'Chat.swift', /struct GalleryPanel: View \{(?:(?!\n\}\n)[^])*\n {8}ConversationFiles\.of\(chat, store\.allFiles\) \{ store\.messageById\(\$0\) \}\n(?:(?!\n\}\n)[^])*ForEach\(items\) \{ file in ArtifactStrip\(artifacts: \[file\]\) \}/],
  ['the line of a thread', 'Chat.swift', /: \\\(ConversationFiles\.inALine\(last, store\.artifacts\(of: last\.id\)\)\)"\)/],
  ['the line of a conversation', 'Screens.swift', /\n {8}let line = ConversationFiles\.inALine\(m, store\.artifacts\(of: m\.id\)\)\n {8}let shown = line\.isEmpty \? "…" : line\n/],
])('the files of every message, on the iPhone: %s', (_, file, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

it('on the iPhone, only the Store reads the list that an older server sends', () => {
  const screens = readdirSync(join(mobile, 'ios/Tucano')).filter((file) => file.endsWith('.swift'))
  expect(screens.filter((file) => /\bstore\.artifacts\b(?!\()/.test(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')))).toEqual([])
})

// On the iPhone, what the Store and the screens do with a thread whose first message isn't there. What it means is the
// Core's (ThreadRootsTests.swift), and the Android app's Store and screens have tests of their own.
const THREADS: Record<string, [string, RegExp][]> = {
  'the screen shows the thread or nothing, never the channel': [
    ['Store.swift', /func rows\(_ conversationId: String, thread rootId: String\?\) -> \[Message\] \{\s+_ = revision\s+return index\.rows\(conversationId, thread: rootId, flat: conversation\(conversationId\)\?\.isChannel == false\)\s+\}/],
    ['Chat.swift', /private var standing: ThreadStanding \{ threadRootId\.map \{ store\.threadStanding\(conversationId, \$0\) \} \?\? \.here \}/],
    ['Chat.swift', /let standing = standing, here = standing == \.here\n/],
    ['Chat.swift', /\n {8}let all = store\.rows\(conversationId, thread: threadRootId\)\n {8}ZStack \{\s+if let threadRootId, !here \{\s+NoThread\(standing: standing, live: store\.phase == \.live\) \{ Task \{ await store\.lookForThread\(conversationId, threadRootId\) \} \}\s+\} else \{\s+MessageList\(/],
    ['Chat.swift', /^(?:(?!store\.timeline\()[\s\S])*$/],
  ],
  'it says that the message is gone only when the server did': [
    ['Chat.swift', /Text\(standing == \.gone \? "Essa mensagem não está mais aqui\." : "Não consegui abrir esta thread\."\)/],
    ['Chat.swift', /if standing == \.looking \{\s+ProgressView\(\)/],
    ['Chat.swift', /if standing == \.unsure, live \{\s+Button\("Tentar novamente", action: retry\)/],
    ['Store.swift', /threadRoots\.standing\(rootId, in: conversationId, root: messageById\(rootId\), online: phase != \.offline\)/],
  ],
  'the server is asked for it, and again with each whole state': [
    ['Chat.swift', /let looks = standing == \.looking && store\.phase == \.live \? store\.threadRound : nil\n/],
    ['Chat.swift', /\.task\(id: looks\) \{ if looks != nil, let threadRootId \{ await store\.lookForThread\(conversationId, threadRootId\) \} \}/],
    ['Store.swift', /var threadRound: Int \{ threadRoots\.round \}\n/],
    ['Store.swift', /await threadRoots\.look\(rootId\) \{ \[self\] in\s+let asked = history\.asking\(\)\s+var counts: Bool \{ history\.counts\(conversationId, asked: asked\) \}\s+do \{\s+let thread = try await readHistory\(conversationId, \.thread\(rootId\)\)\.messages\s+if counts \{ return history\.joinThread\(conversationId, rootId, asked: asked, thread\) \? \.here : \.gone \}\s+\} catch \{\s+if counts \{ throw error \}\s+\}\s+return stopped \|\| phase == \.signedOut \|\| history\.gone\(conversationId\) \? \.unsure : \.stale\s+\}\s+revision \+= 1\s+return threadStanding\(conversationId, rootId\)/],
    ['Store.swift', /history\.open\(snap, asked: asked, keep: loaded, openInTabs: openInTabs\)\s+threadRoots\.opened\(\)\n/],
    ['Store.swift', /history\.clear\(\)\s+threadRoots\.opened\(\)\n/],
  ],
  'nothing of the channel stands for the thread’s': [
    ['Chat.swift', /if here \{\s+ChatProposal\([^\n]*\)\s+PausedOver\([^\n]*\)\s+ReplyAttempts\([^\n]*\)\s+\}\s+if let draft = store\.draft\(conversationId, thread: threadRootId\) \{\s+Composer\(conversationId: conversationId, thread: threadRootId, draft: draft, standing: standing\)\s+\.id\(ObjectIdentifier\(draft\)\)\n/],
    ['Chat.swift', /if let threadRootId, here, !store\.hidesSummary\(threadRootId\) \{/],
    ['Chat.swift', /if threadRootId == nil \|\| root != nil \{ SummarySheet\(conversationId: conversationId, threadRoot: root\) \}/],
    ['Chat.swift', /\.onChange\(of: here\) \{ if !here \{ summary = false \} \}/],
  ],
  'an empty cache allows composing until sign-out or a fresh list rules out access': [
    ['Store.swift', /func canCompose\(_ id: String\) -> Bool \{\s+guard offlineVisit\.canUseCopy, phase != \.signedOut, !history\.gone\(id\) else \{ return false \}\s+return loaded \? conversation\(id\) != nil : visit == 0\s+\}/],
    ['Store.swift', /func discardUnverifiedCache\(\) \{\s+guard !loaded else \{ return \}\s+visit \+= 1/],
  ],
  'sign-out and lost conversations cannot reopen the field or restart attachment work': [
    ['Store.swift', /func draft\(_ conversationId: String, thread: String\?\) -> ChatDraft\? \{\s+guard canCompose\(conversationId\) else \{ return nil \}/],
    ['Chat.swift', /private var canAttach: Bool \{\s+!draft\.discarded && !store\.stopped && store\.canCompose\(conversationId\)\s+\}/],
    ['Chat.swift', /private func load\(\) \{\s+guard canAttach else \{ return \}/],
    ['Chat.swift', /let jpeg = await Self\.jpeg\(data\) else \{ failed \+= 1; continue \}\s+guard canAttach else \{ continue \}\s+draft\.images\.append\(/],
    ['Chat.swift', /for url in files \{\s+guard canAttach else \{ return \}/],
    ['Chat.swift', /upload: \{\s+guard canAttach else \{ throw CancellationError\(\) \}\s+let path = try await store\.upload\(url\)/],
  ],
  'what was being written stays in view, and is not sent': [
    ['Chat.swift', /if !open, draft\.hasContent \{ unsent \}\n/],
    ['Chat.swift', /\n {12}if open \{ field \}\n/],
    ['Chat.swift', /OutboxRows\(conversation: conversationId, thread: thread, draft: draft, standing: standing\)\s+if open, let q = mentionQuery/],
    ['Chat.swift', /\.onChange\(of: open\) \{ if !open \{ dictation\.stop\(\); focused = false; draft\.leave = nil \} \}/],
    ['Chat.swift', /guard standing == \.here else \{ return \}\s+guard draft\.beginSend\(\) else \{ return \}/],
    ['Chat.swift', /isPresented: \$discarding, titleVisibility: \.visible\) \{\s+Button\("Descartar", role: \.destructive\) \{ draft\.clear\(\) \}/],
    ['Offline.swift', /if standing != \.gone \{ Button\("Tentar novamente"\)/],
    ['Offline.swift', /if standing != \.here \{\s+if !item\.text\.isEmpty \{ Button\("Copiar"\) \{ UIPasteboard\.general\.string = item\.text \} \}\s+\} else if !draft\.hasContent/],
  ],
  'a reply that waited goes only once the first message is there for sure': [
    ['Store.swift', /func threadForReply\(_ item: PendingSend\) async -> ThreadStanding \{\s+guard let thread = item\.thread else \{ return \.here \}\s+return await ThreadRoots\.forReply\(sure: \{ history\.sure\(thread\) \}, look: \{ await lookForThread\(item\.conversation, thread\) \}\)\n/],
    ['Offline.swift', /check: while true \{\s+guard !stopped else \{ return \}\s+guard phase == \.live, offline\.pending\.contains\(where: \{ \$0\.id == item\.id && \$0\.state == \.queued \}\) else \{ continue queue \}/],
    ['Offline.swift', /thread = threadStanding\(item\.conversation, root\)\s+if thread == \.here, !threadStands\(item\) \{ thread = \.looking \}/],
    ['Offline.swift', /case \.checkThread:\s+refreshed = checkedComputers\s+checkedComputers = false\s+thread = await threadForReply\(item\)\s+continue\s+case \.checkComputers:/],
    ['Offline.swift', /case \.deleted: problem = [^\n]*A thread não está mais aqui[^\n]*\s+case \.unknown: problem = [^\n]*Não consegui enviar a mensagem/],
  ],
}

describe.each(Object.entries(THREADS))('a thread without its first message, on the iPhone: %s', (_, reads) => {
  it.each(reads)('%s', (file, code) => expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code))
})

// Whether a tap came as the card moved is the Core's (StandingTests.swift). Android's is run (OverTheField.test.ts).
it.each([
  ['where it is, out of what scrolls in it', 'Proposals.swift', /struct ChatProposal: View \{(?:(?!\n\}\n)[^])*\n {12}ViewThatFits\(in: \.vertical\) \{ card; ScrollView \{ card \} \}\n(?: {16}\.[^\n]*\n)*? {16}\.ends\(\$place\)\n/],
  ['is its end on screen, heard as it is laid out', 'Standing.swift', /func ends\(_ place: Binding<Standing>\) -> some View \{\n {8}onGeometryChange\(for: CGFloat\.self\) \{ \$0\.frame\(in: \.global\)\.maxY\.rounded\(\) \} action: \{ place\.wrappedValue\.seen\("\\\(\$0\)", at: ProcessInfo\.processInfo\.systemUptime\) \}\n/],
  ['and the card has it', 'Proposals.swift', /struct ChatProposal: View \{(?:(?!\n\}\n)[^])*\n {16}ProposalView\(reply: reply, among: "", place: \$place, /],
  ['with what is around it', 'Proposals.swift', /struct ProposalView: View \{(?:(?!\n\}\n)[^])*\n {12}let around = "\\\(among\) \\\(held\?\.rawValue \?\? ""\)"\n(?:(?!\n\}\n)[^])*\n {12}\.stands\(\$standing, among: around\)\n/],
  ['to ask both of a tap that throws away the words of the person', 'Proposals.swift', /Button\("Desfazer minhas mudanças"\) \{ if standing\.takes\(store, place: place\?\.wrappedValue\) \{ store\.ownWords\[p\.id\] = nil \} \}/],
  ['and of one that decides', 'Proposals.swift', /\n {4}private func decide\([^\n]*\{\n {8}guard standing\.takes\(store, place: place\?\.wrappedValue\) else \{ return \}\n/],
])('the request over the field, on the iPhone: %s', (_, file, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// What holds it, and when to ask again, is the Core's (ApprovalsTests.swift). Android's is run (Proposals.test.ts, Store.test.ts).
it.each([
  ['the card asks, with what it was told and the pause', 'Proposals.swift', /\n {12}let held = reply\.held\(paused: store\.paused\)\n/],
  ['which says why above the buttons', 'Proposals.swift', /\n {8}if let held \{ Text\(held\.words\)[^\n]*\}\n {8}HStack\(spacing: 8\) \{\n {12}Button\("Recusar"\) \{ decide\(false, texts\) \}/],
  ['with no yes', 'Proposals.swift', /\n {12}if held == nil, approve \{\n {16}Button\("Aprovar"\) \{ decide\(true, texts\) \}[^\n]*\n {12}\} else if held == nil \{\n {16}Button\("Ver e aprovar", action: open\)[^\n]*\n {12}\}\n/],
  ['a long one still opens to be read', 'Proposals.swift', /\n {8}if held != nil, !approve \{ whole\(shown, open: open\) \}\n/],
  ['and no other words to give it', 'Proposals.swift', /\n {8}if held == nil, !p\.editableTexts\.isEmpty \{ Button\("Editar o texto"\)/],
  ['whoever was writing them keeps them, and is told', 'Proposals.swift', /\.sheet\(isPresented: \$editing\) \{ WordsEditor\(proposal: p, started: [^\n]*, held: held\) \}\n(?:(?!\nprivate struct)[^])*\.onChange\(of: p\.decidable\) \{ _, can in if !can \{ editing = false \} \}\n/],
  ['in the editor', 'Proposals.swift', /private struct WordsEditor: View \{(?:(?!\n\}\n)[^])*\n {16}if let held \{ Section \{ Text\(held\.words\)/],
  ['it is said as it comes, on screen, after what is being said', 'Proposals.swift', /\n {8}guard let held, tabShown, inSight, heldSaid\.first\(held, at: ProcessInfo\.processInfo\.systemUptime\) else \{ return \}\n {8}say\(held\.words, after: true\)[^\n]*\n(?:(?!\n\}\n)[^])*\n {8}\.onAppear \{ inSight = true \}\n {8}\.onDisappear \{ inSight = false \}\n {8}\.onChange\(of: held\) \{ sayHeld\(held\) \}\n/],
  ['the ones below it in Aprovações know that it moved them', 'Screens.swift', /struct ApprovalsScreen: View \{(?:(?!\n\}\n)[^])*let among = proposals\.map \{ \$0\.standsAs\(paused: store\.paused\) \}(?:(?!\n\}\n)[^])*ProposalView\(reply: r, among: among\)/],
  ['and so do those in the inbox', 'Today.swift', /struct InboxScreen: View \{(?:(?!\n\}\n)[^])*let proposals = store\.proposals\(\)\.map \{ \$0\.standsAs\(paused: store\.paused\) \}\n {8}return [^\n]* \+ proposals\)\.joined\(separator: ","\)/],
  ['the server is asked again wherever one waits, when what it takes may have changed', 'Store.swift', /\n {8}let moved = e\.movesApprovals\(agents, conversations\) \? replyBook\.waitingIn : \[\]\n {8}for id in moved \{ Task \{ await refreshReplies\(id\) \} \}\n {8}switch e \{\n/],
  ['and no yes goes up from a card of before', 'Store.swift', /\n {8}if approve, replyBook\.held\(reply, paused: paused\) != nil \{ return nil \}\n(?:(?!\n {4}\}\n)[^])*request\("decideApproval", decision\)/],
])('what can only be refused for now, on the iPhone: %s', (_, file, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

it('only one button on the iPhone approves what an agent proposed', () => {
  expect(readFileSync(join(mobile, 'ios/Tucano/Proposals.swift'), 'utf8').match(/decide\(true/g)).toHaveLength(1)
})

// The same, for the notice over it that its agent is in test.
it.each([
  ['the conversation has the one that asks', 'Chat.swift', /\n {16}if let c = store\.conversation\(conversationId\), !c\.isChannel, let a = store\.agent\(c\.name\), a\.shownInTest \{ AgentInTestOver\(agent: a\) \}\n/],
  ['which asks of a tap where it is and since when it is there', 'AgentTest.swift', /struct AgentInTestOver: View \{(?:(?!\n\}\n)[^])*\n {8}AgentInTest\(agent: agent\) \{ standing\.takes\(store, place: place\) \}\n {12}\.ends\(\$place\)\n {12}\.stands\(\$standing, among: agent\.id\)\n/],
  ['before it releases the agent', 'AgentTest.swift', /Button\("Liberar para a equipe"\) \{ if takes\(\) \{ Task \{ await release\(\) \} \} \}/],
  ['and no screen has one that does not ask', 'AgentTest.swift', /\nprivate struct AgentInTest: View \{(?:(?!\n\}\n)[^])*\n {4}let takes: \(\) -> Bool\n/],
])('an agent in test over the field, on the iPhone: %s', (_, file, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// And on its page, where only since when it is there counts. Android's is run (AgentPage.test.ts).
it.each([
  ['the page has the one that asks, made anew when the notice comes back', 'Screens.swift', /struct AgentScreen: View \{(?:(?!\n\}\n)[^])*\n {24}if a\.shownInTest \{ AgentInTestOnPage\(agent: a\) \}\n/],
  ['which asks of a tap since when the button is on screen, and not where', 'AgentTest.swift', /struct AgentInTestOnPage: View \{(?:(?!\n\}\n)[^])*\n {8}AgentInTest\(agent: agent\) \{ standing\.takes\(store\) \}\n {12}\.stands\(\$standing, among: "\\\(store\.releases\(agent\)\)"\)\n {4}\}\n/],
])('an agent in test on its page, on the iPhone: %s', (_, file, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// Whether a tap on ✕ was meant for the line is the Core's (PutAwayTests.swift). Android's is run (Replies.test.ts).
it.each([
  ['the lines over the field are the ones it says are left', /let lines = away\.left\(of: store\.replyAttempts\([^\n]*\) \+ \[over\]\.compactMap \{ \$0 \}\)\n[^]*?ForEach\(lines\) \{ reply in\n/],
  ['why a channel’s lead stays out is under them, when it is left too', /let out = away\.left\(out: store\.leadOut\(conversationId, thread: thread\)\)\n[^]*?\n {8}VStack\(spacing: 8\) \{\n {12}ForEach\(lines\) \{ reply in\n[^]*?\n {12}\}\n {12}if let out, let why \{ LeadOut\(why: why\) \{ dismiss \{ \$0\.put\(out: out\) \} \} \}\n/],
  ['VoiceOver says that one when it comes', /let why = out\.flatMap\(outText\)\n[^]*?\n {8}\.announces\(why\)\n/],
  ['it hears which ones are on screen', /let standsOn = lines\.map\(\\\.id\) \+ \(out\.map \{ \[\$0\.outAbout\] \} \?\? \[\]\)\n[^]*?\n {8}\.stands\(\$standing, among: standsOn\.joined\(separator: ","\)\)\n/],
  ['only it puts one away, and a tap that did nothing is said', /LineClose \{ dismiss \{ \$0\.put\(reply\.id\) \} \}[^]*func dismiss\(_ put: \(inout PutAway\) -> Void\) \{\s+guard standing\.takes\(store\) else \{ return \}\s+put\(&away\)\s+\}/],
])('a reply that failed, on the iPhone: %s', (_, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano/Replies.swift'), 'utf8')).toMatch(code)
})

// Which reason a reply has is the Core's (RepliesTests.swift). Android's words are run (Replies.test.ts), and these are the same.
it('why a channel’s lead stays out, on the iPhone: each reason has its words', () => {
  const swift = readFileSync(join(mobile, 'ios/Tucano/Replies.swift'), 'utf8')
  const reasons = /func outReason\([^\n]*\n {8}switch out \{\n([^]*?)\n {8}\}\n/.exec(swift)?.[1]?.split('\n').map((line) => line.trim())
  const says = (reason: string, words: string) => `case .${reason}: String(localized: "\\(name) ${words}")`
  expect(reasons).toEqual([
    says('noService', 'não conseguiu responder: este servidor não tem serviço de IA.'),
    says('rejected', 'não conseguiu responder: o serviço de IA recusou o pedido. Peça para quem cuida do servidor verificar.'),
    says('provider', 'não conseguiu responder: o provedor de IA não está conectado ou a chave precisa de atenção. Peça a um administrador para conferir.'),
    says('signedOut', 'não respondeu: a assinatura que usa precisa que alguém entre de novo.'),
    says('planLimit', 'não respondeu: a assinatura que usa chegou ao limite do plano.'),
    says('program', 'não respondeu: o programa da assinatura que usa não consegue rodar neste servidor.'),
    says('managed', 'não respondeu: o workspace da assinatura que usa impõe configurações próprias, e por isso ela não pode ser usada aqui.'),
    says('personal', 'não respondeu a alguém daqui: a assinatura que usa não atende todo mundo.'),
    says('model', 'não conseguiu responder: o modelo escolhido para esta rotina não está disponível agora.'),
    'case .limit(let spent): spentText(spent, name)',
  ])
})
it.each([
  ['it names the agent, or the AI that was choosing', 'Replies.swift', /\n {4}func who\(_ reply: AgentReply\) -> String \{ reply\.choosing \? String\(localized: "A IA que escolhe quem responde"\) : name\(of: reply\) \}\n/],
  ['and where who answers is chosen', 'Replies.swift', /reply\.out\.map \{ outReason\(\$0, store\.who\(reply\)\) \+ " " \+ String\(localized: "Ninguém é avisado quando isso acontece com uma mensagem sem @\. Quem responde a essas mensagens se escolhe nas configurações do canal, pelo navegador\."\) \}/],
  ['it is not said while the line to the server is down', 'Store.swift', /\n {4}func leadOut\([^\n]*\n {8}_ = replyNews\n {8}return phase == \.live \? replyBook\.leadOut\(conversationId, thread: thread\) : nil\n/],
])('why a channel’s lead stays out, on the iPhone: %s', (_, file, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano', file), 'utf8')).toMatch(code)
})

// Whether a tap on Stop was meant for the reply is the Core's (StandingTests.swift). Android's is run (Replies.test.ts).
it.each([
  ['its short row receives the replies visible in the conversation or thread', /let going = store\.goingReplies\(conversationId, thread: thread\)\n[^]*?ForEach\(going\) \{ reply in\n[^]*?line\(reply, going: going, inChannel: inChannel\)/],
  ['its short row passes those replies when asked to stop', /private func line\(_ reply: AgentReply, going: \[AgentReply\], inChannel: Bool\) -> some View \{\n[^]*?ReplyPill\(title: "Parar"[^\n]*\{ stop\(reply, of: going\) \}/],
  ['its work card passes the same visible replies when asked to stop', /WorkCard\(crew: store\.replyWork\(conversationId, requestId: reply\.requestId, batch: reply\.work\?\.batch, thread: thread\),\s+now: now, inChannel: inChannel, stopping: stopping,\s+stop: \{ stop\(\$0, of: going\) \}\)/],
  ['its work card stops the chosen reply only when allowed', /if reply\.going, let stop, store\.serves\("cancelAgentReply"\) \{\s+ReplyPill\(title: "Parar"[^\n]*\{ stop\(reply\) \}/],
  ['a tap meant for another stops nothing, and is said', /func stop\(_ reply: AgentReply, of going: \[AgentReply\]\) \{\n {8}guard stops\.takes\(reply\.id, among: going\.map\(\\\.id\), at: ProcessInfo\.processInfo\.systemUptime\) else \{ return store\.tellIgnoredTap\(\) \}\n/],
  ['and nowhere else is one stopped', /^(?:(?!store\.stop\()[^])*stopping\.insert\(reply\.id\)\n {8}Task \{\n {12}await store\.stop\(reply\)\n(?:(?!store\.stop\()[^])*$/],
])('a reply on its way, on the iPhone: %s', (_, code) => {
  expect(readFileSync(join(mobile, 'ios/Tucano/Replies.swift'), 'utf8')).toMatch(code)
})
