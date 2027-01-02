import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { type FileLeave, type FilesChoice, behind, calledBy, channelMention, FILES_OTHER_AGENTS, fileOffer, follow, goesFurther, leaveParams, mentionedHandles, notSent, sameAgents, takesTurns } from '../AgentFiles'
import { Agent, Conversation, type JSON, Person } from '../Models'

const agent = (id: string, more: Record<string, JSON> = {}): Agent => Agent.decode({ id, name: id.toUpperCase(), handle: id, ...more })
const lia = agent('lia')
const bob = agent('bob')
const agents = [lia, bob, agent('old', { archived: true }), agent('trial', { testing: true }), agent('tuca', { kind: 'tuca' })]
const channel = (more: Record<string, JSON> = {}): Conversation => Conversation.decode({ id: 'c', kind: 'channel', name: 'team', members: ['lia'], ...more })
const dm = (name: string): Conversation => Conversation.decode({ id: 'd', kind: 'dm', name })
const ids = (list: readonly Agent[]): string[] => list.map((a) => a.id)

const file = (bytes: string | number[], size = 10) => ({ data: Buffer.from(bytes as string).toString('base64'), size })
const PDF = file('%PDF-1.4 made up')
const PNG = file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const JPEG = file([0xff, 0xd8, 0xff, 0xe0, 1])
const GIF = file('GIF89a')
const WEBP = file('RIFF1234WEBPVP8 ')
const NOTES = file('plain notes, and no more')
const MB = 1024 * 1024
const none = (_: Agent): boolean => false
const every = (_: Agent): boolean => true

describe('the agents a message calls', () => {
  const says = (text: string, c: Conversation | null = channel(), shared = false) => ids(calledBy(text, c, agents, shared))

  test('offers one channel mention and only in a channel', () => {
    expect(new Person({ id: 'p', name: 'All Lima' }).handle).toBe('alllima')
    expect(channelMention('', channel())).toBe('everyone')
    expect(channelMention('ev', channel())).toBe('everyone')
    expect(channelMention('al', channel())).toBe('all')
    expect(channelMention('alex', channel())).toBeUndefined()
    for (const c of [null, dm('lia'), channel({ pair: true }), channel({ archived: true })]) {
      expect(channelMention('', c)).toBeUndefined()
    }
  })

  test('recognizes a long personal handle without calling the default agent', () => {
    const person = new Person({ id: 'p', name: `Everyone ${'a'.repeat(51)}` })
    const text = `@${person.handle}`
    expect(mentionedHandles(text)).toEqual([`everyone${'a'.repeat(51)}`])
    expect(says(text)).toEqual([])
  })

  test('a channel mention never sends files to an agent, even one with the same handle', () => {
    const team = [...agents, agent('all'), agent('everyone')]
    expect(calledBy('@ALL @everyone', channel(), team, false)).toEqual([])
    expect(calledBy('@everyone @lia', channel(), team, true)).toEqual([lia])
  })

  test('are the one of the direct conversation, whatever is written', () => {
    expect(says('hi @bob', dm('lia'))).toEqual(['lia'])
    expect(says('hi', dm('old'))).toEqual([])
    // One in test answers whoever talks to it there.
    expect(says('hi', dm('trial'))).toEqual(['trial'])
    expect(says('hi', dm('tuca'))).toEqual(['tuca'])
    expect(says('hi', dm('unknown'))).toEqual([])
  })

  test('are the ones named in a channel, once each and in order, with or without other people', () => {
    expect(says('@Bob and @lia, and @bob again', channel(), true)).toEqual(['bob', 'lia'])
    expect(says('@bob', channel({ members: [] }))).toEqual(['bob'])
    // Whoever the server calls is named, of the team or not.
    expect(says('@tuca and @lia')).toEqual(['tuca', 'lia'])
    expect(says('hi', channel({ members: ['tuca'] }))).toEqual(['tuca'])
    // One archived, one in test, one that isn't here: nobody else answers in their place.
    for (const name of ['old', 'trial', 'unknown']) expect(says(`@${name} hi`)).toEqual([])
  })

  test('are the only one of a channel where the person is alone, unless someone chose who answers', () => {
    expect(says('hi')).toEqual(['lia'])
    expect(says('hi', channel({ members: ['lia', 'old'] }))).toEqual(['lia'])
    expect(says('  ')).toEqual([])
    expect(says('hi', channel(), true)).toEqual([])
    expect(says('hi', channel({ answers: 'lead' }))).toEqual([])
    expect(says('hi', channel({ members: ['lia', 'bob'] }))).toEqual([])
    // One this person can't see may be there too: the server counts it.
    expect(says('hi', channel({ members: ['lia', 'hidden'] }))).toEqual([])
    expect(says('hi', channel({ members: [] }))).toEqual([])
  })

  test('are none between two people, in a conversation set aside or in one that isn’t here', () => {
    expect(says('@lia hi', channel({ pair: true }))).toEqual([])
    expect(says('@lia hi', channel({ archived: true }))).toEqual([])
    expect(says('@lia hi', null)).toEqual([])
  })

  test('are read as the server reads them', () => {
    expect(mentionedHandles('@lia, (@bob) é@ana x@no @@no a_@no @x `@code` @a-b- @LIA')).toEqual(['lia', 'bob', 'ana', 'a-b'])
    expect(mentionedHandles('```\n@lia\n``` @bob\n~~~ @open')).toEqual(['bob'])
  })
})

describe('the option to send the files', () => {
  const offers = (files: { data: string; size: number }[], computes = none, text = 'read', called = [lia]) => fileOffer(text, files, called, computes)

  test('offers ZIP contents separately from other documents, within the same limits', () => {
    const zip = { ...NOTES, name: 'one.ZIP' }
    const leave = offers([zip, NOTES])?.leave
    expect(leaveParams(leave ?? null)).toEqual({ shareFiles: true, shareFilesWith: ['lia'], shareZip: true })
    expect(offers([zip, PDF, PDF, PDF], every)).toMatchObject({ over: 'count', leave: null })
    expect(offers([{ ...zip, size: 5 * MB + 1 }])).toMatchObject({ over: 'size', leave: null })
  })

  test('is there for a picture or a PDF, by what is in the file', () => {
    for (const f of [PDF, PNG, JPEG, GIF, WEBP]) expect(offers([f])?.leave).toEqual({ any: false, to: ['lia'] })
    expect(offers([NOTES, PDF], none, 'read', [bob, lia])).toMatchObject({ over: null, leave: { any: false, to: ['bob', 'lia'] } })
    expect(offers([NOTES])).toBeNull()
    expect(offers([file('RIFF1234WAVEfmt ')])).toBeNull()
  })

  test('is for any file when every agent has a computer to open it on', () => {
    expect(offers([NOTES], every)?.leave).toEqual({ any: true, to: ['lia'] })
    expect(offers([NOTES, PDF], (a) => a.id === 'lia', 'read', [lia, bob])?.leave).toEqual({ any: false, to: ['lia', 'bob'] })
    expect(offers([NOTES], (a) => a.id === 'lia', 'read', [lia, bob])).toBeNull()
  })

  describe('with documents, where the server reads them', () => {
    const named = (name: string, f = NOTES) => ({ ...f, name })
    const DOC = named('report.docx')
    const liaComputes = (a: Agent): boolean => a.id === 'lia'
    const reads = (files: { data: string; size: number; name?: string }[], computes = none, called = [lia]) => fileOffer('read', files, called, computes, true)

    test('is there for each kind it reads, by the end of the name, and says that any file they open goes', () => {
      for (const end of ['docx', 'xlsx', 'csv', 'txt', 'md', 'log', 'json', 'tsv', 'yml', 'yaml', 'DOCX']) {
        expect([end, reads([named(`a.b.${end}`)])]).toMatchObject([end, { reach: 'read', over: null, leave: { any: true, to: ['lia'], there: [] } }])
      }
      expect(leaveParams(reads([PNG, DOC])?.leave ?? null)).toEqual({ shareFiles: true, shareFilesWith: ['lia'], shareAnyFile: true, filesOnComputer: [] })
    })

    test('is not there for any other file, nor for one with no name', () => {
      for (const f of [NOTES, named(''), named('docx'), named('a.docx.exe'), named('a.pptx'), named('a.doc'), named('a.docx ')]) expect([f, reads([f])]).toEqual([f, null])
    })

    test('says only pictures and PDFs when that is what goes, whatever their names', () => {
      for (const files of [[PDF], [named('a.txt', PNG)], [named('a.pptx'), PDF]]) expect(reads(files)).toMatchObject({ reach: 'seen', leave: { any: false, to: ['lia'] } })
      expect(reads([PDF])?.leave).toEqual({ any: false, to: ['lia'] })
    })

    test('is what it was for a server that didn’t say so', () => {
      expect(offers([DOC])).toBeNull()
      expect(offers([DOC, PDF])).toMatchObject({ reach: 'seen', leave: { any: false } })
    })

    test('tells the agents with a computer, which get any file there, from the ones without', () => {
      const offer = reads([DOC, named('a.pptx')], liaComputes, [lia, bob])
      expect(offer).toMatchObject({ reach: 'mixed', leave: { any: true, to: ['lia', 'bob'], there: ['lia'] } })
      expect(takesTurns(offer!)).toBe(false)
      expect(takesTurns(reads([DOC], (a) => a.id !== 'eva', [lia, bob, agent('eva')])!)).toBe(true)
      // With every one of them on a computer the server reads none.
      expect(reads([DOC], every, [lia, bob])).toMatchObject({ reach: 'computers', leave: { any: true, to: ['lia', 'bob'] } })
      expect(reads([DOC], every)?.leave).toEqual({ any: true, to: ['lia'] })
      expect(reads([named('a.pptx')], liaComputes, [lia, bob])).toBeNull()
    })

    test('counts them in the limits, and not what stays in the chat', () => {
      expect(reads([DOC, DOC, PDF])).toMatchObject({ over: null })
      expect(reads([DOC, DOC, PDF, PNG])).toMatchObject({ reach: 'read', over: 'count', leave: null })
      expect(reads([{ ...DOC, size: 5 * MB }])).toMatchObject({ over: null })
      expect(reads([{ ...DOC, size: 5 * MB + 1 }])).toMatchObject({ over: 'size', leave: null })
      expect(reads([{ ...DOC, size: 4 * MB }, { ...PDF, size: 4 * MB }, { ...DOC, size: 1 }])).toMatchObject({ over: 'total', leave: null })
      expect(reads([DOC, NOTES, NOTES, { ...named('a.pptx'), size: 9 * MB }])).toMatchObject({ over: null })
      expect(reads([DOC, DOC, DOC, PDF], liaComputes, [lia, bob])).toMatchObject({ reach: 'mixed', over: 'count' })
    })

    test('with a ZIP asks for both, and a ZIP alone asks for nothing more', () => {
      const ZIP = named('one.zip')
      expect(leaveParams(reads([ZIP, DOC])?.leave ?? null)).toEqual({ shareFiles: true, shareFilesWith: ['lia'], shareAnyFile: true, filesOnComputer: [], shareZip: true })
      expect(reads([ZIP, DOC], liaComputes, [lia, bob])).toMatchObject({ reach: 'mixed', zip: true, leave: { zip: true, there: ['lia'] } })
      expect(reads([ZIP])?.leave).toEqual({ any: false, zip: true, to: ['lia'] })
      expect(reads([ZIP, DOC, DOC, DOC])).toMatchObject({ over: 'count', leave: null })
    })
  })

  test('says that only one of several runs code when it goes to their computer', () => {
    expect([offers([NOTES], every, 'read', [lia, bob]), offers([NOTES], every), offers([PDF], none, 'read', [lia, bob])].map((o) => takesTurns(o!))).toEqual([true, false, false])
  })

  test('is not there without an agent, a file or words', () => {
    expect(offers([PDF], every, 'read', [])).toBeNull()
    expect(offers([], every)).toBeNull()
    expect(offers([PDF], every, ' \n')).toBeNull()
  })

  test('says what is over the limits, and gives no leave, unless it goes to a computer', () => {
    const over = (sizes: number[]) => offers(sizes.map((size) => ({ ...PDF, size })))
    expect(over([MB, MB, MB])).toMatchObject({ over: null })
    expect(over([1, 1, 1, 1])).toMatchObject({ over: 'count', leave: null })
    expect(over([5 * MB])).toMatchObject({ over: null })
    expect(over([5 * MB + 1])).toMatchObject({ over: 'size', leave: null })
    expect(over([4 * MB, 4 * MB])).toMatchObject({ over: null })
    expect(over([4 * MB, 4 * MB, 1])).toMatchObject({ over: 'total', leave: null })
    // What stays in the chat doesn't count.
    expect(offers([PDF, NOTES, NOTES, NOTES])).toMatchObject({ over: null })
    expect(offers([PDF, PDF, PDF, PDF], every)).toMatchObject({ over: null, leave: { any: true } })
  })
})

describe('the leave the person gave', () => {
  const leave: FileLeave = { any: false, to: ['lia', 'bob'] }
  const files = [[1], [2]]
  const given: FilesChoice = { on: true, now: leave, text: 'read', files }

  test('stands only for the same files, the same agents and the same reach, whatever else is written', () => {
    expect(follow(given, 'read', { any: false, to: ['lia', 'bob'] }, [...files])).toBe(given)
    expect(follow(given, 'read it', leave, files)).toEqual({ ...given, text: 'read it' })
    for (const now of [{ any: true, to: ['lia', 'bob'] }, { any: false, to: ['lia'] }, { any: false, to: ['lia', 'eva'] }, null]) {
      const went = follow(given, 'read', now, files)
      expect(went).toEqual({ on: false, now, text: 'read', files })
      // It doesn't return with what it was given for, and goes on being said.
      expect(follow(went, 'read', leave, files)).toMatchObject({ on: false })
      expect(follow(went, 'read it', now, files)).toMatchObject({ on: false })
    }
  })

  test('is told apart by who has a computer, when documents go as text to the others', () => {
    const text: FileLeave = { any: true, to: ['lia', 'bob'], there: [] }
    const chosen = { ...given, now: text }
    expect(follow(chosen, 'read', { any: true, to: ['lia', 'bob'], there: [] }, files)).toBe(chosen)
    for (const there of [['lia'], undefined]) expect(follow(chosen, 'read', { any: true, to: ['lia', 'bob'], ...(there && { there }) }, files)).toMatchObject({ on: false })
    // Of the two, another one has it now.
    const mixed = { ...given, now: { ...text, there: ['lia'] } }
    for (const there of [['bob'], ['lia', 'bob'], []]) expect(follow(mixed, 'read', { ...text, there }, files)).toMatchObject({ on: false })
  })

  test('goes no further than it said: not to one that got a computer since', () => {
    const now = (...having: string[]) => (a: Agent): boolean => having.includes(a.id)
    const text: FileLeave = { any: true, to: ['lia', 'bob'], there: ['lia'] }
    expect(goesFurther(text, [lia, bob], now('lia', 'bob'))).toBe(true)
    expect(goesFurther({ ...text, there: [] }, [lia, bob], now('lia'))).toBe(true)
    // One less gets only what the server reads for it.
    for (const having of [['lia'], []]) expect(goesFurther(text, [lia, bob], now(...having))).toBe(false)
    // Said to go to a computer, or only as pictures and PDFs: nothing goes that wasn't said. So does one kept by the app of before.
    for (const other of [{ any: true, to: ['lia', 'bob'] }, leave]) expect(goesFurther(other, [lia, bob], now('lia', 'bob'))).toBe(false)
  })

  test('goes without a word when the person picked other files or wrote for other agents', () => {
    for (const last of [given, { ...given, on: false }]) {
      expect(follow(last, 'read', leave, [[1], files[1]])).toBeNull()
      expect(follow(last, 'read', { any: true, to: ['lia', 'bob'] }, [files[0], [2]])).toBeNull()
      expect(follow(last, '@lia read', { any: false, to: ['lia'] }, files)).toBeNull()
      expect(follow(last, '', null, files)).toBeNull()
    }
    expect(follow(null, 'read', leave, files)).toBeNull()
  })

  test('is said to have gone when what they reach changed as the person wrote to the same agents', () => {
    expect(follow(given, 'read it', { any: true, to: ['lia', 'bob'] }, files)).toMatchObject({ on: false })
  })

  test('goes to the agents it was given for, in any order, and to no one else', () => {
    expect(sameAgents(leave, [bob, lia])).toBe(true)
    expect(sameAgents(leave, [lia])).toBe(false)
    expect(sameAgents({ any: false, to: ['lia'] }, [lia, bob])).toBe(false)
    expect(sameAgents({ any: false, to: ['lia'] }, [bob])).toBe(false)
  })

  test('is said to the server only when there is one', () => {
    expect(leaveParams(null)).toEqual({})
    expect(leaveParams(leave)).toEqual({ shareFiles: true, shareFilesWith: ['lia', 'bob'] })
    // Said to go to a computer, by this app or the one of before: every one of them has it.
    expect(leaveParams({ any: true, to: ['lia', 'bob'] })).toEqual({ shareFiles: true, shareFilesWith: ['lia', 'bob'], shareAnyFile: true, filesOnComputer: ['lia', 'bob'] })
    expect(leaveParams({ any: true, to: ['lia', 'bob'], there: ['bob'] })).toMatchObject({ filesOnComputer: ['bob'] })
    // Nobody allowed is said too: a client that says nothing is another thing.
    expect(leaveParams({ any: false, to: [] })).toEqual({ shareFiles: true, shareFilesWith: [] })
  })

  test('is asked again when the server says that the message calls others, and for no other refusal', () => {
    expect(notSent('It calls others.', FILES_OTHER_AGENTS)).toBe('A mensagem agora chama outros agentes e não foi enviada. Edite-a para escolher de novo se eles recebem os arquivos.')
    for (const code of ['conflict', null]) expect(notSent('Too many.', code)).toBe('Não consegui enviar a mensagem. Too many.')
  })

  test('has the phone read who answers again after that refusal, and after no other', () => {
    expect(behind(FILES_OTHER_AGENTS)).toBe(true)
    for (const code of ['conflict', null]) expect(behind(code)).toBe(false)
  })

  test('has the server’s own name for that refusal', () => {
    expect(readFileSync(new URL('../../../../../src/shared/agent-files.ts', import.meta.url), 'utf8')).toContain(`FILES_OTHER_AGENTS = '${FILES_OTHER_AGENTS}'`)
    expect(readFileSync(new URL('../../../../ios/Core/Sources/TucanoCore/PendingSend.swift', import.meta.url), 'utf8')).toContain(`otherAgents = "${FILES_OTHER_AGENTS}"`)
  })
})

/** The iPhone's screens have no tests of their own: what they must not lose, read in their code. */
test.each([
  ['Chat.swift', 'other agents, or another computer, take the leave back', /let offer = store\.fileOffer\(draft, in: conversationId\)[\s\S]*\.onChange\(of: offer\?\.leave\) \{ draft\.offered\(offer\?\.leave\) \}/],
  ['Chat.swift', 'with files attached, who has a computer is asked until the server says it', /let attached = !draft\.images\.isEmpty \|\| !draft\.docs\.isEmpty[\s\S]*\.task\(id: attached\) \{ if attached \{ await store\.computers\.keepAsking\(\) \} \}/],
  ['Chat.swift', 'whose words changed them is told from what is written', /\.onChange\(of: draft\.text\) \{ draft\.offered\(offer\?\.leave\) \}/],
  ['Chat.swift', 'a screen reader hears that it went', /\.announces\(draft\.leaveCleared \? Self\.leaveCleared : nil\)/],
  ['Chat.swift', 'leaving the conversation takes it back', /\.onDisappear \{ dictation\.stop\(\); draft\.leave = nil \}/],
  ['Chat.swift', 'it is checked again as the message goes', /guard draft\.beginSend\(\)[^}]*\}[^}]*draft\.offered\(store\.fileOffer\(draft, in: conversationId\)\?\.leave\)[^}]*store\.queue\(draft/],
  ['Offline.swift', 'it is kept with the message', /offline\.put\(PendingSend\(draft, to: conversation, thread: thread\)\)/],
  ['Offline.swift', 'a message brought back to the field asks again', /func edit\(_ item: PendingSend\) \{\s+guard !draft\.hasContent, !draft\.busy, current\(item\) else \{ return \}\s+item\.edit\(draft\)\s+remove\(item\)/],
  ['Offline.swift', 'a message that waited goes to no one else', /guard item\.reaches\(called\(by: item\.text, in: item\.conversation\)\) else \{\s+item\.state = \.failed[\s\S]*?continue\s+\}\s+\}\s+item\.state = \.sending/],
  ['Offline.swift', 'nor whole to an agent that got a computer since, as the server says it now, with nothing left to wait for', /let standing = await threadForReply\(item\)[\s\S]*if let leave = item\.leave, leave\.there != nil \{\s+await computers\.read\(\)\s+guard !stopped else \{ return \}\s+guard phase == \.live, offline\.pending\.contains\(where: \{ \$0\.id == item\.id && \$0\.state == \.queued \}\), threadStands\(item\) else \{ continue \}\s+let known = computers\.known\s+guard known, !leave\.goesFurther\(called\(by: item\.text, in: item\.conversation\), computes: computers\.opens\) else \{\s+item\.state = \.failed\s+try offline\.put\(item\)[^\n]*\n[^\n]*\n\s+continue\s+\}\s+\}\s+item\.state = \.sending/],
  ['Offline.swift', 'and are checked again when that line went', /let end = await send\(item\)[\s\S]*switch item\.ended\(end, lost: lost\(item\.conversation\), checked: checked == item\.id\) \{\s+case \.over: try offline\.discard\(item\)\s+case \.again:\s+checked = item\.id\s+try offline\.put\(item\)\s+await reload\(\)\s+case \.failed:[^\n]*\n[^\n]*\n\s+try offline\.put\(item\)/],
  ['Store.swift', 'nor a reply whose thread went while that was asked', /func threadStands\(_ item: PendingSend\) -> Bool \{ item\.thread\.map \{ history\.sure\(\$0\) \} \?\? true \}/],
  ['Store.swift', 'it goes up as the core writes it', /func send\(_ item: PendingSend\) async -> SendEnd \{\s+await deliver\(\.sendMessage\(item\), /],
  ['Store.swift', 'a refusal says what the core says of it, reads the state again when the core says so, and the message stays', /if case Link\.Failure\.refused\(let why, let code\) = error, refused\(error\) \{\s+problem = PendingSend\.notSent\(why, code: code\)\s+if PendingSend\.behind\(code\) \{ Task \{ await reload\(\) \} \}\s+return \.refused/],
  ['Store.swift', 'a line that went isn’t a message that may have arrived', /if case Link\.Failure\.gone = error \{ return \.unsent \}/],
  ['Store.swift', 'back in the app, a new line waits for its state', /func resume\(\) \{(?:(?!link\.reconnect)[\s\S])*private func startOver\(\) \{\s+if phase == \.live \{ phase = \.connecting \}\s+Task \{ await link\.reconnect\(\) \}/],
  ['Store.swift', 'the option goes by what the server said', /return FileOffer\(draft, in: conversation\(conversationId\), agents: agents, people: people,\s+replies: loaded \? replyBook\.access : nil, reads: served\.readsDocuments, computers: computers\)/],
  ['Chat.swift', 'the option says that the text of the documents goes', /case \.read: String\(localized: "[^"]*o texto dos arquivos Word[^"]*"\)\s+case \.mixed: String\(localized: "[^"]*recebem lá todos os arquivos[^"]*o texto dos arquivos Word/],
  ['Chat.swift', 'beside a ZIP too', /let read = String\(localized: "[^"]*o texto dos arquivos Word[^"]*"\)[\s\S]*case \.read: zip \+ " " \+ read\s+case \.mixed: zip \+ " " \+ read \+ " "/],
  ['Chat.swift', 'a screen reader hears whether it is on', /accessibilityRepresentation \{\s+Toggle\(isOn: Binding\(get: \{ on \}/],
])('on the iPhone (%s), %s', (file, _what, code) => {
  expect(readFileSync(new URL(`../../../../ios/Tucano/${file}`, import.meta.url), 'utf8')).toMatch(code)
})
