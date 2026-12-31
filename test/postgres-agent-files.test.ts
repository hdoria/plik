// A person's pictures and PDFs sent to an agent on PostgreSQL (src/shared/agent-files.ts, docs/postgres-agents.md):
// off unless the person asks on that message, then only to the agents it calls, only that message's pictures and PDFs,
// never an earlier message's or anyone else's, within the limits, and read again when the call starts, under the same
// checks as everything else it sends. In a channel, only while everyone who reads the answer can open them. The send's receipt tells it apart. The AI service is a transport of the test's own,
// through the server's own client: nothing reaches OpenAI. Files and people are made up. These tests start real
// PostgreSQL servers in Docker, so they run only with POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import type { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { agentChat } from '../src/core/postgres/agent-chat'
import { ADMINISTRATION_LOCK, PostgresAdministration } from '../src/core/postgres/administration'
import { PostgresAttachmentRoom } from '../src/core/postgres/attachment-release'
import { PostgresChannels } from '../src/core/postgres/channels'
import type { AiServices } from '../src/core/postgres/ai-services'
import { FILES_RULE } from '../src/core/postgres/files-note'
import { loadMigrations, migrate } from '../src/core/postgres/migrations'
import { type HttpAnswer, openAiService, type Transport } from '../src/core/postgres/openai-responses'
import { PostgresPeople } from '../src/core/postgres/people'
import { answerRpc } from '../src/core/postgres/server-messages'
import { MEMBER_DEFAULTS } from '../src/shared/administration'
import { FILES_OTHER_AGENTS } from '../src/shared/agent-files'
import { L } from '../src/shared/lang'
import type { AgentLimits } from '../src/shared/agents'
import { waitFor } from './helpers/postgres-page'
import { cleanProof, connection, defaultRevocations, discardRevocations, FIXTURE, loadProof, prepareProof, type ProofInstallation, revocationsOf, startInstallation } from './helpers/postgres-proof'

const PROOF = process.env['POSTGRES_PROOF'] === '1'
const KEY = 'sk-test-not-a-real-key-0000'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10, 0x20, 0x30])
const OLD_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99, 0x98, 0x97])
const PDF = Buffer.from('%PDF-1.4 made-up invoice 0001')
const b64 = (b: Buffer): string => b.toString('base64')
const image = (name: string, data = PNG) => ({ name, mime: 'image/png', data: b64(data) })
const file = (name: string, data: Buffer) => ({ name, data: b64(data) })

interface Body {
  instructions: string
  tools?: { name: string }[]
  input: { role: string; content: string | { type: string; text?: string; image_url?: string; filename?: string; file_data?: string }[] }[]
}

function fakeService(during: () => Promise<void> = async () => {}): { service: NonNullable<ReturnType<typeof openAiService>>; bodies: Body[]; raw: string[] } {
  const bodies: Body[] = []
  const raw: string[] = []
  const transport: Transport = async (_url, init) => {
    raw.push(init.body)
    bodies.push(JSON.parse(init.body) as Body)
    await during()
    return { status: 200, json: async () => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'seen' }] }] }) } satisfies HttpAnswer
  }
  return { service: openAiService({ TUCANO_OPENAI_API_KEY: KEY }, transport)!, bodies, raw }
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (error) {
    return (error as Error).message
  }
  return 'ok'
}

const otherAgents = (): { code: string; message: string } => ({ code: FILES_OTHER_AGENTS, message: L('core.postgresAgentFiles.otherAgents') })

describe.skipIf(!PROOF)('pictures and PDFs sent to an agent on PostgreSQL', () => {
  let root = ''
  let alpha: ProofInstallation
  let sql: Pool
  const pools: Pool[] = []
  const servers: { replies: { stop: () => Promise<void> } }[] = []

  const server = async (installation: ProofInstallation, more: { service?: ReturnType<typeof fakeService>['service'] | AiServices; limits?: Partial<AgentLimits>; start?: boolean } = {}) => {
    const pool = await startInstallation(installation)
    pools.push(pool)
    const wired = agentChat(pool, { revocations: revocationsOf(installation), ...(more.service ? { service: more.service } : {}), limits: { timeoutMs: 5_000, ...more.limits } })
    servers.push(wired)
    if (more.start !== false) await wired.replies.start()
    const settle = async (): Promise<void> => {
      await wired.replies.idle()
      await wired.chat.idle()
    }
    return { pool, people: new PostgresPeople(pool), admin: new PostgresAdministration(pool), channels: new PostgresChannels(pool, wired.chat), settle, ...wired }
  }
  type Server = Awaited<ReturnType<typeof server>>
  let n = 0
  const newcomer = async (s: Server): Promise<string> => {
    const { code } = await s.admin.createInvite(FIXTURE.owner, { role: 'member' })
    const out = await s.people.join(code, `Person ${++n}`)
    if ('error' in out) throw new Error(out.error)
    return out.person.id
  }
  const count = async (conversationId: string): Promise<number> => Number((await sql.query('SELECT count(*) AS n FROM messages WHERE conversation_id = $1', [conversationId])).rows[0].n)
  const replyOf = async (requestId: string): Promise<{ status: string; reason: string | null; shares_files: boolean } | undefined> =>
    (await sql.query('SELECT status, reason, shares_files FROM agent_replies WHERE request_id = $1', [requestId])).rows[0]
  const repliesIn = async (conversationId: string): Promise<{ status: string; reason: string | null; shares_files: boolean }[]> => {
    const { rows } = await sql.query<{ status: string; reason: string | null; shares_files: boolean }>('SELECT status, reason, shares_files FROM agent_replies WHERE conversation_id = $1', [conversationId])
    return rows
  }
  const stopLast = async (): Promise<void> => {
    await servers.pop()?.replies.stop()
  }
  const lastRequest = async (conversationId: string): Promise<string> =>
    (await sql.query("SELECT id FROM messages WHERE conversation_id = $1 AND author_kind = 'person' ORDER BY seq DESC LIMIT 1", [conversationId])).rows[0].id
  const send = (s: Server, who: string, params: Record<string, unknown>) => answerRpc(s.chat, { id: who }, 'sendMessage', params)

  beforeAll(async () => {
    process.env['TUCANO_LOCALE'] = 'en'
    root = join(mkdtempSync(join(tmpdir(), 'pg-agent-files-')), 'proof')
    mkdirSync(root)
    await prepareProof(root)
    ;[alpha] = loadProof(root) as [ProofInstallation, ProofInstallation]
    sql = new pg.Pool(connection(alpha, 'admin'))
    sql.on('error', () => undefined)
  }, 300_000)

  afterEach(async () => {
    for (const s of servers.splice(0)) await s.replies.stop()
  })

  afterAll(async () => {
    for (const s of servers.splice(0)) await s.replies.stop().catch(() => undefined)
    for (const pool of pools.splice(0)) await pool.end().catch(() => undefined)
    await sql?.end().catch(() => undefined)
    if (root && existsSync(join(root, 'proof.json'))) await cleanProof(root)
    if (root) discardRevocations(defaultRevocations(root))
  }, 120_000)

  it('sends no file unless the person asks, and then only this message’s pictures and PDFs', async () => {
    const fake = fakeService()
    const s = await server(alpha, { service: fake.service })
    const ana = await newcomer(s)
    const agent = await s.agents.create(FIXTURE.owner, { name: 'Reader', handle: 'reader' })
    const dm = await s.agents.openDm(ana, agent.id)

    // Off by default: the picture stays in the chat, and the agent gets the words and that there was one.
    await send(s, ana, { conversationId: dm.id, text: 'an old picture, just for the record', images: [image('old.png', OLD_PNG)] })
    await s.settle()
    expect(fake.bodies[0]!.input.at(-1)).toEqual({ role: 'user', content: "an old picture, just for the record\n[Came with this message, and you can't open: 1 picture]" })
    expect(fake.bodies[0]!.instructions).toContain(FILES_RULE)
    expect(fake.raw[0]).not.toContain(b64(OLD_PNG))
    expect((await replyOf(await lastRequest(dm.id)))?.shares_files).toBe(false)

    // Asked: the picture and the PDF go, on the calling turn; the text file stays; the earlier picture never goes.
    await send(s, ana, { conversationId: dm.id, text: 'what do these say?', images: [image('photo.png')], files: [file('invoice.pdf', PDF), file('notes.txt', Buffer.from('plain notes'))], shareFiles: true, clientId: 'send-1' })
    await s.settle()
    const asked = await lastRequest(dm.id)
    expect(await replyOf(asked)).toEqual({ status: 'done', reason: null, shares_files: true })
    const body = fake.bodies[1]!
    // What a file says is never offered to be kept in the agent's memory: only what a person wrote is.
    expect(fake.bodies.map((b) => b.tools?.some((t) => t.name === 'remember'))).toStrictEqual([true, false])
    const turn = body.input.at(-1)!
    expect(turn.role).toBe('user')
    expect(turn.content).toEqual([
      { type: 'input_text', text: "what do these say?\n[Came with this message, and you can't open: 1 text file]" },
      { type: 'input_image', image_url: `data:image/png;base64,${b64(PNG)}`, detail: 'auto' },
      { type: 'input_file', filename: 'document-2.pdf', file_data: `data:application/pdf;base64,${b64(PDF)}` }
    ])
    // Every earlier turn is text only.
    expect(body.input.slice(0, -1).every((t) => typeof t.content === 'string')).toBe(true)
    expect(fake.raw[1]).not.toContain(b64(OLD_PNG))
    expect(fake.raw[1]).not.toContain(b64(Buffer.from('plain notes')))

    // The same send asked again writes and asks nothing more; the same id without the choice is another send.
    await send(s, ana, { conversationId: dm.id, text: 'what do these say?', images: [image('photo.png')], files: [file('invoice.pdf', PDF), file('notes.txt', Buffer.from('plain notes'))], shareFiles: true, clientId: 'send-1' })
    await s.settle()
    expect(fake.bodies).toHaveLength(2)
    expect(await refusal(send(s, ana, { conversationId: dm.id, text: 'what do these say?', images: [image('photo.png')], files: [file('invoice.pdf', PDF), file('notes.txt', Buffer.from('plain notes'))], clientId: 'send-1' }))).toBe(L('core.postgresChat.sendConflict'))

    // The next message, without asking, sends none of them again. Those it read, it isn't told it can't open.
    await send(s, ana, { conversationId: dm.id, text: 'thanks' })
    await s.settle()
    expect(fake.bodies[2]!.input.map((t) => t.content)).toContain("what do these say?\n[Came with this message, and you can't open: 1 text file]")
    expect(fake.raw[2]).not.toContain(b64(PNG))
    expect(fake.raw[2]).not.toContain(b64(PDF))
  }, 60_000)

  it('tells an agent of the files it was to get when that call failed, and never of the ones it read, in another attempt', async () => {
    const fake = fakeService()
    const s = await server(alpha, { service: fake.service })
    const ana = await newcomer(s)
    const agent = await s.agents.create(FIXTURE.owner, { name: 'Again', handle: 'again' })
    const dm = await s.agents.openDm(ana, agent.id)
    await send(s, ana, { conversationId: dm.id, text: 'read this', files: [file('invoice.pdf', PDF)], shareFiles: true })
    await s.settle()
    const request = await lastRequest(dm.id)
    const { rows: [first] } = await sql.query<{ id: string }>('SELECT id FROM agent_replies WHERE request_id = $1', [request])

    // The answer was cut: it goes on from what it read.
    await sql.query('UPDATE agent_replies SET truncated = true WHERE id = $1', [first!.id])
    await s.replies.continue(ana, first!.id)
    await s.settle()
    expect(fake.raw).toHaveLength(2)
    expect(fake.raw[1]).toContain('read this')
    expect(fake.raw[1]).not.toContain("can't open")

    // No answer came of the call that had the file: the next attempt goes without it, and says so.
    await sql.query('DELETE FROM agent_replies WHERE parent_reply_id = $1', [first!.id])
    await sql.query("UPDATE agent_replies SET status = 'failed', reason = 'unavailable', truncated = false WHERE id = $1", [first!.id])
    await s.replies.retry(ana, first!.id)
    await s.settle()
    expect(fake.raw).toHaveLength(3)
    expect(fake.raw[2]).not.toContain(b64(PDF))
    expect(fake.bodies[2]!.input.map((t) => t.content)).toContain("read this\n[Came with this message, and you can't open: 1 PDF]")
  }, 60_000)

  it('tells the agent how many files of each kind came with a message in a channel, and never their names', async () => {
    const fake = fakeService()
    const s = await server(alpha, { service: fake.service })
    const ana = await newcomer(s)
    await s.agents.create(FIXTURE.owner, { name: 'Clerk', handle: 'clerk' })
    const conversationId = await s.channels.createChannel({ id: FIXTURE.owner }, { name: 'files-told', people: [ana] })
    const person = await s.people.person(ana)

    // Nothing to tell: neither the line nor the rule.
    await send(s, ana, { conversationId, text: '@clerk hello' })
    await s.settle()
    expect(fake.raw[0]).not.toContain("can't open")

    // Files on their own call no agent, and the next one that is called hears of them.
    await send(s, ana, { conversationId, text: '', images: [image('secret plan.png'), image('another.png')], files: [file('invoice.pdf', PDF), file('table.csv', Buffer.from('a,b\n1,2'))] })
    await s.settle()
    expect(fake.raw).toHaveLength(1)
    await send(s, ana, { conversationId, text: '@clerk what does it say?', files: [file('notes.txt', Buffer.from('plain notes'))] })
    await s.settle()
    expect(fake.bodies[1]!.instructions).toContain(FILES_RULE)
    expect(fake.bodies[1]!.input.slice(-2)).toStrictEqual([
      { role: 'user', content: `${person!.name}: [Came with this message, and you can't open: 2 pictures, 1 PDF, 1 CSV file]` },
      { role: 'user', content: `${person!.name}: @clerk what does it say?\n[Came with this message, and you can't open: 1 text file]` }
    ])
    for (const kept of ['secret plan', 'another.png', 'invoice', 'table.csv', 'notes.txt', 'plain notes', b64(PNG), b64(PDF)]) {
      expect(fake.raw[1]).not.toContain(kept)
    }
  }, 60_000)

  it('refuses the choice with no agent called, without words, with nothing to send, or over the limits, writing nothing', async () => {
    const fake = fakeService()
    const s = await server(alpha, { service: fake.service })
    const ana = await newcomer(s)
    const agent = await s.agents.create(FIXTURE.owner, { name: 'Strict', handle: 'strict' })
    const dm = await s.agents.openDm(ana, agent.id)
    const inGeneral = await count(FIXTURE.general)
    const inDm = await count(dm.id)
    const pair = await s.channels.openPair({ id: ana }, { personId: FIXTURE.owner })

    expect(await refusal(send(s, ana, { conversationId: FIXTURE.general, text: 'look, all', images: [image('a.png')], shareFiles: true }))).toBe(L('core.postgresAgentFiles.notCalled'))
    expect(await refusal(send(s, ana, { conversationId: FIXTURE.general, text: '', images: [image('a.png')], shareFiles: true }))).toBe(L('core.postgresAgentFiles.notCalled'))
    await expect(refusal(send(s, ana, { conversationId: FIXTURE.general, text: '@strict read this', files: [file('notes.txt', Buffer.from('x'))], shareFiles: true }))).resolves.toBe(L('core.postgresAgentFiles.nothing'))
    expect(await refusal(send(s, ana, { conversationId: dm.id, text: '', images: [image('a.png')], shareFiles: true }))).toBe(L('core.postgresAgentFiles.needsText'))
    expect(await refusal(send(s, ana, { conversationId: dm.id, text: 'read this', files: [file('notes.txt', Buffer.from('x'))], shareFiles: true }))).toBe(L('core.postgresAgentFiles.nothing'))
    expect(await refusal(send(s, ana, { conversationId: dm.id, text: 'read these', images: [image('1.png'), image('2.png'), image('3.png'), image('4.png')], shareFiles: true }))).toBe(L('core.postgresAgentFiles.tooMany', { max: 3 }))
    // Between two people, not even an agent's @ calls it.
    await expect(refusal(send(s, ana, { conversationId: pair, text: '@strict look', images: [image('a.png')], shareFiles: true }))).resolves.toBe(L('core.postgresAgentFiles.notCalled'))
    await s.settle()
    await expect(count(pair)).resolves.toBe(0)
    expect(await count(FIXTURE.general)).toBe(inGeneral)
    expect(await count(dm.id)).toBe(inDm)
    expect(fake.bodies).toHaveLength(0)
  }, 60_000)

  it('sends them in a channel to every agent the message calls, and never with a later call', async () => {
    const fake = fakeService()
    const s = await server(alpha, { service: fake.service })
    const ana = await newcomer(s)
    const bia = await newcomer(s)
    await s.agents.create(FIXTURE.owner, { name: 'One', handle: 'one' })
    await s.agents.create(FIXTURE.owner, { name: 'Two', handle: 'two' })
    await s.agents.create(FIXTURE.owner, { name: 'Three', handle: 'three' })
    const conversationId = await s.channels.createChannel({ id: FIXTURE.owner }, { name: 'files-shared', people: [ana, bia] })
    await send(s, ana, { conversationId, text: '@one @two what do these say?', images: [image('photo.png')], files: [file('invoice.pdf', PDF)], shareFiles: true })
    await s.settle()
    const answered = { status: 'done', reason: null, shares_files: true }
    await expect(repliesIn(conversationId)).resolves.toStrictEqual([answered, answered])
    expect(fake.bodies).toHaveLength(2)
    const person = await s.people.person(ana)
    for (const body of fake.bodies) {
      expect(body.input.at(-1)!.content).toStrictEqual([
        { type: 'input_text', text: `${person!.name}: @one @two what do these say?` },
        { type: 'input_image', image_url: `data:image/png;base64,${b64(PNG)}`, detail: 'auto' },
        { type: 'input_file', filename: 'document-2.pdf', file_data: `data:application/pdf;base64,${b64(PDF)}` }
      ])
    }

    // Someone else calls one that got them and one that didn't: neither gets them now, and only the second is told.
    await send(s, bia, { conversationId, text: '@one and you?' })
    await send(s, bia, { conversationId, text: '@three and you?' })
    await s.settle()
    expect(fake.raw).toHaveLength(4)
    for (const raw of fake.raw.slice(2)) {
      expect(raw).not.toContain(b64(PNG))
      expect(raw).not.toContain(b64(PDF))
    }
    expect(fake.raw.slice(2).filter((raw) => raw.includes("can't open: 1 picture, 1 PDF]"))).toHaveLength(1)
  }, 60_000)

  // Everything a send writes.
  const totals = async (): Promise<string[]> => {
    const { rows } = await sql.query<{ n: string }>(
      `SELECT count(*) AS n FROM messages UNION ALL SELECT count(*) FROM message_attachments
       UNION ALL SELECT count(*) FROM message_receipts UNION ALL SELECT count(*) FROM agent_replies`
    )
    return rows.map((r) => r.n)
  }

  // Two agents of its own, a channel and what the next sends carry.
  const place = async (name: string) => {
    const fake = fakeService()
    const s = await server(alpha, { service: fake.service })
    const ana = await newcomer(s)
    const one = await s.agents.create(FIXTURE.owner, { name: `${name} One`, handle: `${name}-one` })
    const two = await s.agents.create(FIXTURE.owner, { name: `${name} Two`, handle: `${name}-two` })
    const conversationId = await s.channels.createChannel({ id: FIXTURE.owner }, { name: `allowed-${name}`, people: [ana] })
    const share = async (text: string, more: Record<string, unknown>): Promise<void> => {
      await send(s, ana, { conversationId, files: [file('invoice.pdf', PDF)], images: [image('photo.png')], shareFiles: true, text, ...more })
    }
    return { ana, conversationId, fake, one, s, share, two }
  }

  describe('to the agents the person allowed', () => {
    it('writes nothing, not even the files, when the message calls any other', async () => {
      const { ana, fake, one, s, share, two } = await place('other')
      const dm = await s.agents.openDm(ana, two.id)
      const before = await totals()
      await expect(share('@other-one @other-two look', { clientId: 'o-1', shareFilesWith: [one.id] })).rejects.toMatchObject(otherAgents())
      await expect(share('@other-two look', { clientId: 'o-2', shareFilesWith: [one.id] })).rejects.toMatchObject(otherAgents())
      await expect(share('look', { clientId: 'o-3', conversationId: dm.id, shareFilesWith: [one.id] })).rejects.toMatchObject(otherAgents())
      // Nobody allowed isn't a client that says nothing.
      await expect(share('@other-one look', { clientId: 'o-4', shareFilesWith: [] })).rejects.toMatchObject(otherAgents())
      // Any file, for a computer, goes to no one else either.
      await expect(share('@other-two look', { clientId: 'o-5', shareAnyFile: true, shareFilesWith: [one.id] })).rejects.toMatchObject(otherAgents())
      await s.settle()
      await expect(totals()).resolves.toStrictEqual(before)
      expect(fake.bodies).toHaveLength(0)

      // The person chooses again: the same send, refused before, is written now.
      await share('@other-one @other-two look', { clientId: 'o-1', shareFilesWith: [one.id, two.id] })
      await s.settle()
      expect(fake.raw.filter((raw) => raw.includes(b64(PDF)))).toHaveLength(2)
    }, 60_000)

    it('goes when they are all there, in any order, and one it does not call changes nothing', async () => {
      const { conversationId, fake, one, s, share, two } = await place('right')
      await share('@right-one @right-two look', { shareFilesWith: [two.id, one.id] })
      await share('@right-one look', { shareFilesWith: ['gone', two.id, one.id] })
      await s.settle()
      const answered = { status: 'done', reason: null, shares_files: true }
      await expect(repliesIn(conversationId)).resolves.toStrictEqual([answered, answered, answered])
      expect(fake.raw.every((raw) => raw.includes(b64(PDF)))).toBeTruthy()
      // The list lets no file go by itself.
      await share('@right-one again', { shareFiles: false, shareFilesWith: [one.id] })
      await share('@right-two again', { shareFiles: false, shareFilesWith: [one.id] })
      await s.settle()
      expect(fake.raw).toHaveLength(5)
      expect(fake.raw.slice(3).some((raw) => raw.includes(b64(PDF)))).toBeFalsy()
    }, 60_000)

    it('refuses when another agent answers by that name by the time it arrives, and says no name', async () => {
      const { conversationId, fake, one, s, share, two } = await place('swap')
      await sql.query("UPDATE agents SET handle = 'swap-old' WHERE id = $1", [one.id])
      await sql.query("UPDATE agents SET handle = 'swap-one' WHERE id = $1", [two.id])
      const sent = refusal(share('@swap-one look', { shareFilesWith: [one.id] }))
      await expect(sent).resolves.toBe(L('core.postgresAgentFiles.otherAgents'))
      await expect(sent).resolves.not.toContain('swap')
      await s.settle()
      await expect(count(conversationId)).resolves.toBe(0)
      expect(fake.bodies).toHaveLength(0)
    }, 60_000)

    it('refuses when the name passes to another agent while the send waits for that change', async () => {
      const { conversationId, fake, one, s, share, two } = await place('wait')
      const change = await sql.connect()
      try {
        await change.query('BEGIN')
        await change.query('SELECT pg_advisory_xact_lock($1)', [ADMINISTRATION_LOCK])
        const sent = refusal(share('@wait-one look', { shareFilesWith: [one.id] }))
        await waitFor('the send waiting', async () => {
          const { rowCount } = await sql.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")
          return rowCount === 1
        })
        await change.query("UPDATE agents SET handle = 'wait-old' WHERE id = $1", [one.id])
        await change.query("UPDATE agents SET handle = 'wait-one' WHERE id = $1", [two.id])
        await change.query('COMMIT')
        await expect(sent).resolves.toBe(L('core.postgresAgentFiles.otherAgents'))
      } finally {
        await change.query('ROLLBACK')
        change.release()
      }
      await s.settle()
      await expect(count(conversationId)).resolves.toBe(0)
      expect(fake.bodies).toHaveLength(0)
    }, 60_000)

    // The name passes on inside the send itself, so only its own transaction can tell.
    it('checks the agents as the transaction that writes the message sees them', async () => {
      const { conversationId, fake, one, s, share, two } = await place('inside')
      await sql.query(`CREATE FUNCTION proof_swap() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        UPDATE public.agents SET handle = 'inside-old' WHERE id = '${one.id}';
        UPDATE public.agents SET handle = 'inside-one' WHERE id = '${two.id}';
        RETURN NEW; END $$`)
      await sql.query(`CREATE TRIGGER proof_swap AFTER INSERT ON messages FOR EACH ROW WHEN (NEW.text = '@inside-one look') EXECUTE FUNCTION proof_swap()`)
      try {
        await expect(refusal(share('@inside-one look', { shareFilesWith: [one.id] }))).resolves.toBe(L('core.postgresAgentFiles.otherAgents'))
      } finally {
        await sql.query('DROP TRIGGER proof_swap ON messages')
        await sql.query('DROP FUNCTION proof_swap()')
      }
      await s.settle()
      await expect(count(conversationId)).resolves.toBe(0)
      expect(fake.bodies).toHaveLength(0)
    }, 60_000)

    it('writes a send asked again once, whatever its list says by then', async () => {
      const { conversationId, fake, one, s, share, two } = await place('again')
      const text = '@again-one look'
      await share(text, { clientId: 'again', shareFilesWith: [one.id] })
      await s.settle()
      // The answer was lost, and meanwhile the name went to another agent.
      await sql.query("UPDATE agents SET handle = 'again-old' WHERE id = $1", [one.id])
      await sql.query("UPDATE agents SET handle = 'again-one' WHERE id = $1", [two.id])
      for (const more of [{ shareFilesWith: [one.id] }, { shareFilesWith: [two.id] }, {}]) {
        // oxlint-disable-next-line no-await-in-loop -- one try after the other
        await share(text, { clientId: 'again', ...more })
      }
      await s.settle()
      await expect(count(conversationId)).resolves.toBe(2)
      await expect(repliesIn(conversationId)).resolves.toHaveLength(1)
      expect(fake.bodies).toHaveLength(1)
      // The choice itself is still part of the send.
      await expect(refusal(share(text, { clientId: 'again', shareFiles: false }))).resolves.toBe(L('core.postgresChat.sendConflict'))
    }, 60_000)

    it('still takes the choice of a client that does not say whom it was for', async () => {
      const { fake, s, share } = await place('older')
      await share('@older-one @older-two look', {})
      await share('@older-one look', { shareFilesWith: null })
      await s.settle()
      expect(fake.raw.filter((raw) => raw.includes(b64(PDF)))).toHaveLength(3)
    }, 60_000)
  })

  it('refuses the message for all when one of the agents it calls does not take its files', async () => {
    const fake = fakeService()
    const textOnly = { ...fakeService().service, takes: { images: false, pdfs: false } }
    const services: AiServices = {
      offers: async () => true,
      resolve: async (_db, choice) => (choice === null ? fake.service : textOnly),
      spent: async () => {},
      state: () => 'available'
    }
    const s = await server(alpha, { service: services })
    const ana = await newcomer(s)
    await s.agents.create(FIXTURE.owner, { name: 'Sees', handle: 'sees' })
    const blind = await s.agents.create(FIXTURE.owner, { name: 'Text Only', handle: 'text-only' })
    await sql.query("UPDATE agents SET ai_provider = 'deepseek', ai_model = 'made-up' WHERE id = $1", [blind.id])
    const conversationId = await s.channels.createChannel({ id: FIXTURE.owner }, { name: 'files-one-cannot', people: [ana] })
    const share = async (text: string): Promise<string> => await refusal(send(s, ana, { conversationId, text, files: [file('invoice.pdf', PDF)], shareFiles: true }))
    await expect(share('@sees @text-only look')).resolves.toBe(L('core.ai.filesUnsupported', { name: 'Text Only' }))
    await expect(share('@text-only @sees look')).resolves.toBe(L('core.ai.filesUnsupported', { name: 'Text Only' }))
    await s.settle()
    await expect(count(conversationId)).resolves.toBe(0)
    expect(fake.bodies).toHaveLength(0)
    // Called alone, the one that takes them answers.
    await expect(share('@sees look')).resolves.toBe('ok')
    await s.settle()
    expect(fake.raw[0]).toContain(b64(PDF))
  }, 60_000)

  it('sends and publishes nothing in a closed channel once someone there cannot open the files', async () => {
    const fake = fakeService()
    const queue = await server(alpha, { service: fake.service, limits: { running: 0 } })
    const ana = await newcomer(queue)
    const bia = await newcomer(queue)
    const late = await newcomer(queue)
    await queue.agents.create(FIXTURE.owner, { name: 'Closed', handle: 'closed' })
    const conversationId = await queue.channels.createChannel({ id: FIXTURE.owner }, { name: 'files-closed', people: [ana, bia] })
    const share = async (s: Server, text: string): Promise<string> => {
      await send(s, ana, { conversationId, text: `@closed ${text}`, images: [image('a.png')], shareFiles: true })
      return await lastRequest(conversationId)
    }

    // Someone left before the call: whoever stayed reads the message, and it goes.
    const kept = await share(queue, 'someone leaves')
    await queue.chat.setChannelPeople({ id: FIXTURE.owner }, { id: conversationId, people: [FIXTURE.owner, ana] })
    const first = await server(alpha, { service: fake.service })
    await first.settle()
    await expect(replyOf(kept)).resolves.toStrictEqual({ status: 'done', reason: null, shares_files: true })
    expect(fake.bodies).toHaveLength(1)
    await stopLast()

    // Someone came in before the call: they would read the answer, and not the message. Nothing leaves.
    const before = await share(queue, 'someone comes in')
    await queue.chat.setChannelPeople({ id: FIXTURE.owner }, { id: conversationId, people: [FIXTURE.owner, ana, late] })
    const second = await server(alpha, { service: fake.service })
    await second.settle()
    await expect(replyOf(before)).resolves.toStrictEqual({ status: 'refused', reason: 'revoked', shares_files: true })
    expect(fake.bodies).toHaveLength(1)
    await stopLast()

    // Someone came in while the agent answered: the answer isn't published.
    const answering = fakeService(async () => {
      await queue.chat.setChannelPeople({ id: FIXTURE.owner }, { id: conversationId, people: [FIXTURE.owner, ana, late, bia] })
    })
    const third = await server(alpha, { service: answering.service })
    const during = await share(third, 'someone comes in now')
    await third.settle()
    expect(answering.bodies).toHaveLength(1)
    await expect(replyOf(during)).resolves.toStrictEqual({ status: 'refused', reason: 'revoked', shares_files: true })

    // From here on everyone there reads the next message, so its files go.
    const next = await server(alpha, { service: fake.service })
    const after = await share(next, 'all of us now')
    await next.settle()
    await expect(replyOf(after)).resolves.toStrictEqual({ status: 'done', reason: null, shares_files: true })
  }, 90_000)

  it('counts someone suspended among those who read the channel, and not someone removed', async () => {
    const fake = fakeService()
    const queue = await server(alpha, { service: fake.service, limits: { running: 0 } })
    const ana = await newcomer(queue)
    const away = await newcomer(queue)
    const gone = await newcomer(queue)
    await queue.agents.create(FIXTURE.owner, { name: 'Waiting', handle: 'waiting' })
    const conversationId = await queue.channels.createChannel({ id: FIXTURE.owner }, { name: 'files-suspended', people: [ana] })
    const share = async (): Promise<string> => {
      await send(queue, ana, { conversationId, text: '@waiting look', images: [image('a.png')], shareFiles: true })
      return await lastRequest(conversationId)
    }

    // Came in after the message and is only suspended: they come back to read the answer, and never see the file.
    const held = await share()
    await queue.chat.setChannelPeople({ id: FIXTURE.owner }, { id: conversationId, people: [FIXTURE.owner, ana, away] })
    await queue.admin.suspendPerson(FIXTURE.owner, away)
    const first = await server(alpha, { service: fake.service })
    await first.settle()
    await expect(replyOf(held)).resolves.toStrictEqual({ status: 'refused', reason: 'revoked', shares_files: true })
    expect(fake.bodies).toHaveLength(0)
    await stopLast()

    // Came in after the message too, and was removed: nobody is left to read the answer without the file.
    const sent = await share()
    await queue.chat.setChannelPeople({ id: FIXTURE.owner }, { id: conversationId, people: [FIXTURE.owner, ana, away, gone] })
    await queue.admin.removePerson(FIXTURE.owner, gone)
    const second = await server(alpha, { service: fake.service })
    await second.settle()
    await expect(replyOf(sent)).resolves.toStrictEqual({ status: 'done', reason: null, shares_files: true })
    expect(fake.bodies).toHaveLength(1)
  }, 90_000)

  it('reads the files again when the call starts, and sends nothing once access or the files changed', async () => {
    const fake = fakeService()
    const queue = await server(alpha, { service: fake.service, limits: { running: 0 } })
    const ana = await newcomer(queue)
    const agent = await queue.agents.create(FIXTURE.owner, { name: 'Later', handle: 'later' })
    const dm = await queue.agents.openDm(ana, agent.id)

    // Lost dm_agents before the call started: nothing leaves.
    await send(queue, ana, { conversationId: dm.id, text: 'first', images: [image('a.png')], shareFiles: true })
    const first = await lastRequest(dm.id)
    await queue.admin.setMemberPermissions(FIXTURE.owner, ['post', 'talk_to_agents'])
    try {
      const runner = await server(alpha, { service: fake.service })
      await runner.settle()
    } finally {
      await queue.admin.setMemberPermissions(FIXTURE.owner, [...MEMBER_DEFAULTS])
    }
    expect(await replyOf(first)).toEqual({ status: 'refused', reason: 'revoked', shares_files: true })
    expect(fake.bodies).toHaveLength(0)
    for (const s of servers.splice(1)) await s.replies.stop()

    // The message's files are no longer what was checked: nothing leaves either.
    await send(queue, ana, { conversationId: dm.id, text: 'second', images: [image('b.png')], shareFiles: true })
    const second = await lastRequest(dm.id)
    await sql.query('DELETE FROM message_attachments WHERE message_id = $1', [second])
    const runner = await server(alpha, { service: fake.service })
    await runner.settle()
    expect(await replyOf(second)).toEqual({ status: 'refused', reason: 'revoked', shares_files: true })
    expect(fake.bodies).toHaveLength(0)
  }, 60_000)

  it('says that the files of its message were taken away to make room, and tells of them in a later call', async () => {
    const fake = fakeService()
    const queue = await server(alpha, { service: fake.service, limits: { running: 0 } })
    const ana = await newcomer(queue)
    const agent = await queue.agents.create(FIXTURE.owner, { name: 'Roomy', handle: 'roomy' })
    const dm = await queue.agents.openDm(ana, agent.id)
    await send(queue, ana, { conversationId: dm.id, text: 'read it', images: [image('a.png')], shareFiles: true })
    const asked = await lastRequest(dm.id)
    // Files alone, which call nobody.
    await send(queue, ana, { conversationId: dm.id, text: '', files: [file('b.pdf', PDF), file('c.pdf', PDF)] })
    const room = new PostgresAttachmentRoom(queue.pool, queue.chat)
    const { people, until } = await room.report(FIXTURE.owner)
    const mark = people.find((p) => p.id === ana)?.part?.mark
    await expect(room.release(FIXTURE.owner, { mark, personId: ana, until })).resolves.toMatchObject({ files: 3 })

    const runner = await server(alpha, { service: fake.service })
    await runner.settle()
    await expect(replyOf(asked)).resolves.toStrictEqual({ status: 'failed', reason: 'files-removed', shares_files: true })
    expect(fake.bodies).toHaveLength(0)
    const { rows: [note] } = await sql.query<{ text: string }>("SELECT text FROM messages WHERE conversation_id = $1 AND author_kind = 'agent'", [dm.id])
    expect(note?.text).toBe(L('core.agentNotes.filesRemoved'))

    await send(runner, ana, { conversationId: dm.id, text: 'and now?' })
    await runner.settle()
    expect(fake.bodies[0]?.input.map((t) => t.content).slice(0, 2)).toStrictEqual([
      'read it\n[Came with this message, and was removed from the chat since: 1 file]',
      '[Came with this message, and was removed from the chat since: 2 files]'
    ])
  }, 60_000)

  it.each([1, 2])('answers a message sent while the file of the one before was still being read, with %i running replies', async (running) => {
    const turns: (() => void)[] = []
    const sent: string[] = []
    // As with a subscription: what waited for its turn is checked again before it goes.
    const service: ReturnType<typeof fakeService>['service'] = {
      model: 'fake',
      reply: async (request) => {
        await new Promise<void>((resolve) => {
          turns.push(resolve)
        })
        if (request.still && !(await request.still())) {
          return { ok: false, reason: 'unavailable' }
        }
        sent.push(JSON.stringify(request.input))
        return { cut: false, ok: true, text: 'Read' }
      }
    }
    const s = await server(alpha, { service, limits: { running, timeoutMs: 30_000 } })
    const ana = await newcomer(s)
    const agent = await s.agents.create(FIXTURE.owner, { name: `Parallel ${running}`, handle: `parallel-${running}` })
    const dm = await s.agents.openDm(ana, agent.id)
    await send(s, ana, { conversationId: dm.id, text: 'read this', files: [file('invoice.pdf', PDF)], shareFiles: true })
    const first = await lastRequest(dm.id)
    await waitFor('the first call', () => turns.length === 1)
    await send(s, ana, { conversationId: dm.id, text: 'and tell me the day' })
    const second = await lastRequest(dm.id)
    if (running === 2) {
      await waitFor('the second call', () => turns.length === 2)
    }

    // The file went with its answer by now, but the second one was told that it can't open it, and goes on as told.
    turns[0]?.()
    await waitFor('the first answer', async () => {
      const reply = await replyOf(first)
      return reply?.status === 'done'
    })
    if (running === 1) {
      await waitFor('the queued second call', () => turns.length === 2)
    }
    turns[1]?.()
    await s.settle()
    await expect(replyOf(second)).resolves.toStrictEqual({ status: 'done', reason: null, shares_files: false })
    expect(sent).toHaveLength(2)
    expect(sent[0]).toContain('"files"')
    expect(sent[1]).toContain(L('core.replyDirections.otherFiles'))
    expect(sent[1]).toContain("can't open: 1 PDF")
    expect(sent[1]).not.toMatch(/read this|invoice\.pdf/u)
    expect(sent[1]).not.toContain('"files"')
  }, 60_000)

  it('defaults to no sharing and can run migrations again', async () => {
    const migrations = loadMigrations()
    expect(migrations[9]).toMatchObject({ version: 10, name: 'agent_reply_files' })
    const { rows } = await sql.query("SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name = 'agent_replies' AND column_name = 'shares_files'")
    expect(rows).toEqual([{ column_default: 'false', is_nullable: 'NO' }])
    // Applying again changes nothing.
    await migrate(sql, migrations)
  }, 60_000)
})
