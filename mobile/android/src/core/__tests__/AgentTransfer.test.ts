import { inspect } from 'node:util'
import { describe, expect, test } from 'vitest'
import { AGENT_FILE, ExportDesk, type FileSource, ImportDesk, excerpt, exportName, oneLine, pieces } from '../AgentTransfer'
import { Agent, type JSON } from '../Models'
import { fileTimes } from '../ProposalTimes'

/** What the Store throws (Refusal): the server's no, or no answer at all. */
const no = (offline: boolean, code: string | null = null) => Object.assign(new Error('não'), { offline, code })
const agent = (id: string, name: string, archived = false) => new Agent({ id, name, handle: name.toLowerCase(), archived })

/** A server whose answers wait until the test gives them. */
class Server {
  agents: readonly Agent[] = [agent('a1', 'Ana'), agent('a2', 'Bento'), agent('a3', 'Caio', true)]
  /** What the team is once read again. */
  after: readonly Agent[] | null = null
  reloads = 0
  readonly asked: { method: string; params: Readonly<Record<string, JSON>>; ok: (v: JSON) => void; fail: (e: Error) => void }[] = []
  request(method: string, params: Record<string, JSON>): Promise<JSON | null> {
    return new Promise((ok, fail) => this.asked.push({ method, params, ok, fail }))
  }
  async reload(): Promise<void> {
    this.reloads += 1
    this.agents = this.after ?? this.agents
  }
  get last() {
    const found = this.asked.at(-1)
    if (!found) throw new Error('never asked')
    return found
  }
  get methods(): string[] {
    return this.asked.map((a) => a.method)
  }
}
const settled = () => new Promise((r) => setTimeout(r, 0))
const source = (text: string, size = text.length): FileSource => ({ size, bytes: async () => new TextEncoder().encode(text) })
const written = { agents: ['Ana'], findings: [{ kind: 'secret', text: 'senha: ••••', where: 'Ana' }], more: true, skills: ['contas'], text: '{"segredo":1}' }
const preview = (name: string, was?: string, once = false): JSON => ({
  ...(once && { once }),
  agents: [{ effort: 'low', handle: name.toLowerCase(), instructions: 'Responda.', look: { color: 'teal' }, name, role: 'Suporte', skills: ['contas'], ...(was !== undefined && { was }) }],
  left: ['models', 'skills'],
  skills: [{ body: '1. Some.', description: 'Quando pedirem.', name: 'contas' }],
})
async function previewed(server = new Server(), once = false) {
  const desk = new ImportDesk(server)
  const reading = desk.pick(source('{"a":1}'))
  await settled()
  server.last.ok(preview('Faro', 'Fado', once))
  await reading
  return { server, desk }
}

const prompt = 'Some os pedidos de ontem.\nNada além disso.'
const team: Record<'channels' | 'routines' | 'stays', Record<string, JSON>[]> = {
  channels: [
    { agents: ['Ana', 'Bento'], answers: 'lead', closed: true, label: 'Vendas', lead: 'Ana', name: 'vendas-2', threads: true, topic: 'Pedidos e preços', was: 'vendas' },
    { agents: [], answers: 'auto', label: '', name: 'geral', threads: false, topic: '' },
  ],
  routines: [
    { agent: 'Ana', channel: 'vendas-2', name: 'Relatório', prompt, schedule: { days: [1, 2, 3, 4, 5], time: '09:00' }, shared: true },
    { agent: 'Bento', name: 'Só uma', prompt: 'Avise.', schedule: { days: [1], time: '08:00', once: true }, shared: false },
  ],
  stays: [{ names: ['#caixa', 'Fechar o caixa'], why: 'no-channels' }],
}

async function withTeam(server: Server, more: Record<string, JSON> = {}) {
  const desk = new ImportDesk(server)
  const reading = desk.pick(source('{"a":1}'))
  await settled()
  server.last.ok({ ...(preview('Faro', undefined, true) as Record<string, JSON>), ...team, ...more })
  await reading
  return desk
}

describe('AgentExportTests', () => {
  test('starts with the agent of the page, and two taps ask for the file once', async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    expect(desk.choices.map((a) => a.id)).toEqual(['a1', 'a2'])
    const first = desk.prepare()
    await desk.prepare()
    expect(server.asked.map((a) => [a.method, a.params])).toEqual([['exportAgents', { agentIds: ['a1'] }]])
    server.last.ok(written)
    await first
    expect([desk.file?.name, desk.file?.agents, desk.file?.skills, desk.file?.more, desk.file?.text]).toEqual(['agent-ana.json', ['Ana'], ['contas'], true, '{"segredo":1}'])
    expect(desk.file?.findings).toEqual([{ kind: 'secret', text: 'senha: ••••', where: 'Ana' }])
  })

  test('says why it is off: no one chosen, or too many', () => {
    const server = new Server()
    server.agents = Array.from({ length: AGENT_FILE.agents + 1 }, (_, i) => agent(`b${i}`, `B${i}`))
    const desk = new ExportDesk(server, 'b0')
    expect(desk.blocked).toBeNull()
    desk.toggle('b0')
    expect(desk.blocked).toBe('none')
    for (const a of server.agents) desk.toggle(a.id)
    expect(desk.blocked).toBe('many')
    void desk.prepare()
    expect(server.asked).toEqual([])
  })

  test('an agent archived meanwhile does not go', async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    desk.toggle('a2')
    server.agents = [agent('a1', 'Ana', true), agent('a2', 'Bento')]
    void desk.prepare()
    expect(server.last.params).toEqual({ agentIds: ['a2'] })
  })

  test('another choice drops the file, and the answer to the one before', async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    const old = desk.prepare()
    desk.toggle('a2')
    expect(desk.preparing).toBe(false)
    const both = desk.prepare()
    server.asked[1].ok({ ...written, agents: ['Ana', 'Bento'] })
    await both
    server.asked[0].ok(written)
    await old
    expect([desk.file?.name, desk.file?.agents]).toEqual(['agents.json', ['Ana', 'Bento']])
    desk.toggle('a2')
    expect(desk.file).toBeNull()
  })

  test("the server's no goes up and lets go; one after the desk closed goes nowhere", async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    const first = desk.prepare()
    server.last.fail(no(false))
    await expect(first).rejects.toThrow('não')
    expect(desk.preparing).toBe(false)
    const second = desk.prepare()
    desk.close()
    server.last.fail(no(true))
    await second
    const third = desk.prepare()
    expect(server.asked).toHaveLength(2)
    await third
    expect([desk.file, desk.preparing]).toEqual([null, false])
  })

  test('the routines and the channels go only when asked, each by its own box', async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    expect([desk.takes('routines'), desk.takes('channels')]).toEqual([false, false])
    const asked = async (...boxes: ('channels' | 'routines')[]) => {
      for (const box of boxes) desk.take(box)
      void desk.prepare()
      await settled()
      return server.last.params
    }
    expect(await asked()).toEqual({ agentIds: ['a1'] })
    expect(await asked('routines')).toEqual({ agentIds: ['a1'], routines: true })
    expect(await asked('channels')).toEqual({ agentIds: ['a1'], channels: true, routines: true })
    expect(await asked('routines')).toEqual({ agentIds: ['a1'], channels: true })
    expect([desk.takes('routines'), desk.takes('channels')]).toEqual([false, true])
  })

  test('another box drops the file, and the answer to the one before', async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    const old = desk.prepare()
    desk.take('routines')
    expect(desk.preparing).toBe(false)
    server.asked[0].ok(written)
    await old
    expect(desk.file).toBeNull()
    const made = desk.prepare()
    server.asked[1].ok({ ...written, ...team })
    await made
    expect([desk.file?.asked, desk.file?.team?.routines.length]).toEqual([true, 2])
    desk.take('routines')
    expect(desk.file).toBeNull()
  })

  test('a server from before them says nothing of the routines and the channels it was asked for', async () => {
    const server = new Server()
    const desk = new ExportDesk(server, 'a1')
    const plain = desk.prepare()
    server.last.ok(written)
    await plain
    expect([desk.file?.asked, desk.file?.team]).toEqual([false, null])
    desk.take('channels')
    const made = desk.prepare()
    server.last.ok(written)
    await made
    expect([desk.file?.asked, desk.file?.team, desk.file?.agents]).toEqual([true, null, ['Ana']])
  })

  test('the name follows the page, and never brings a path', () => {
    expect([exportName(['ana']), exportName(['ana', 'bento']), exportName(['../x']), exportName([''])]).toEqual(['agent-ana.json', 'agents.json', 'agents.json', 'agents.json'])
  })
})

describe('AgentImportTests', () => {
  test('shows all that comes and what stays out, and saves nothing by itself', async () => {
    const { server, desk } = await previewed()
    expect(server.asked.map((a) => [a.method, a.params])).toEqual([['previewAgentFile', { text: '{"a":1}', whole: true }]])
    const a = desk.preview!.agents[0]
    expect([a.name, a.handle, a.role, a.effort, a.instructions, a.skills, a.was, a.face.color]).toEqual(['Faro', 'faro', 'Suporte', 'low', 'Responda.', ['contas'], 'Fado', 'teal'])
    expect(desk.preview!.skills.map((s) => [s.name, s.description, s.body, s.was])).toEqual([['contas', 'Quando pedirem.', '1. Some.', null]])
    expect(desk.preview!.left).toEqual(['models', 'skills'])
  })

  test('shows every channel, every routine with its whole request, and why some stay out', async () => {
    const server = new Server()
    const { channels, routines, stays } = (await withTeam(server)).preview!.team!
    expect(channels.map((c) => [c.name, c.label, c.topic, c.agents, c.lead, c.auto, c.threads, c.closed, c.was])).toEqual([
      ['vendas-2', 'Vendas', 'Pedidos e preços', ['Ana', 'Bento'], 'Ana', false, true, true, 'vendas'],
      ['geral', '', '', [], null, true, false, false, null],
    ])
    expect(routines.map((r) => [r.name, r.agent, r.channel, r.prompt, r.times, r.shared])).toEqual([
      ['Relatório', 'Ana', 'vendas-2', prompt, { on: { kind: 'weekdays' }, at: ['09:00'] }, true],
      ['Só uma', 'Bento', null, 'Avise.', { on: { kind: 'next', days: [1] }, at: ['08:00'] }, false],
    ])
    expect(stays).toEqual([{ names: ['#caixa', 'Fechar o caixa'], why: 'no-channels' }])
  })

  test('as many as a file holds all show, and one that no one can read stops the preview', async () => {
    const server = new Server()
    const many = {
      channels: Array.from({ length: 100 }, (_, i) => ({ ...team.channels[1], name: `c${i}` })),
      routines: Array.from({ length: 200 }, (_, i) => ({ ...team.routines[0], name: `R${i}`, prompt: 'x'.repeat(3000) + i })),
      stays: [],
    }
    const shown = (await withTeam(server, many)).preview!.team!
    expect([shown.channels.length, shown.routines.length, shown.stays]).toEqual([100, 200, []])
    expect(shown.routines[199].prompt).toBe('x'.repeat(3000) + '199')
    const odd: Record<string, JSON>[] = [{ routines: [{ ...team.routines[0], prompt: 3 }] }, { channels: [{ ...team.channels[0], topic: 1 }] }, { stays: [{ names: 'x', why: 'unfit' }] }]
    for (const bad of odd) {
      const desk = new ImportDesk(server)
      const reading = desk.pick(source('{"a":1}'))
      await settled()
      server.last.ok({ ...(preview('Faro') as Record<string, JSON>), ...team, ...bad })
      await expect(reading).rejects.toThrow()
      expect(desk.preview).toBeNull()
    }
  })

  test('the import asks for the routines and the channels only when they were shown, and says how many came', async () => {
    const server = new Server()
    const desk = await withTeam(server)
    const sent = desk.confirm()
    expect(server.last.params).toEqual({ clientId: expect.any(String), text: '{"a":1}', whole: true })
    server.last.ok({ agents: [{ id: 'n1', name: 'Faro' }], channels: 2, routines: 1, skills: 0 })
    await sent
    expect([desk.done, desk.brought]).toEqual([[{ id: 'n1', name: 'Faro' }], { channels: 2, routines: 1 }])
    // Not shown, by a server that may have been updated since: they don't come in unseen.
    const before = await previewed()
    expect(before.desk.preview?.team).toBeNull()
    const plain = before.desk.confirm()
    expect(Object.keys(before.server.last.params).sort()).toEqual(['clientId', 'text'])
    before.server.last.ok({ agents: [{ id: 'n1', name: 'Faro' }], skills: 1 })
    await plain
    expect(before.desk.brought).toEqual({ channels: 0, routines: 0 })
  })

  test('asked again, the import is the same in all of it; shown with more than before, it is another', async () => {
    const server = new Server()
    const desk = await withTeam(server)
    const first = desk.confirm()
    const { params } = server.last
    server.last.fail(no(true))
    await first
    void desk.confirm()
    expect(server.last.params).toEqual(params)
    const old = await previewed(new Server(), true)
    const lost = old.desk.confirm()
    const { clientId } = old.server.last.params
    old.server.last.fail(no(true))
    await lost
    const again = old.desk.recheck()
    await settled()
    old.server.last.ok({ ...(preview('Faro', undefined, true) as Record<string, JSON>), ...team })
    await again
    void old.desk.confirm()
    expect(old.server.last.params).toMatchObject({ whole: true })
    expect(old.server.last.params.clientId).not.toBe(clientId)
  })

  test('two taps import the same text once, and it says who came', async () => {
    const { server, desk } = await previewed()
    const first = desk.confirm()
    await desk.confirm()
    expect(server.asked.slice(1).map((a) => [a.method, a.params])).toEqual([['importAgentFile', { clientId: expect.stringMatching(/^[\x21-\x7e]{1,100}$/), text: '{"a":1}' }]])
    server.last.ok({ agents: [{ id: 'n1', name: 'Faro' }], skills: 1 })
    await first
    expect(desk.done).toEqual([{ id: 'n1', name: 'Faro' }])
    // Done: whatever is tapped before it closes sends nothing.
    await desk.confirm()
    expect(server.asked).toHaveLength(2)
  })

  test('another file drops the preview at once, and the older answer comes to nothing', async () => {
    const { server, desk } = await previewed()
    const second = desk.pick(source('segundo'))
    expect([desk.preview, desk.reading]).toEqual([null, true])
    await desk.confirm()
    const third = desk.pick(source('terceiro'))
    await settled()
    // The second was dropped before it was even sent, or its answer is ignored: only the third counts.
    const sent = server.asked.findIndex((a) => a.params.text === 'terceiro')
    server.asked[sent].ok(preview('Terceiro'))
    await third
    for (const a of server.asked.slice(1)) if (a.params.text === 'segundo') a.fail(no(false))
    await second
    expect([desk.preview?.agents[0].name, desk.reading]).toEqual(['Terceiro', false])
    void desk.confirm()
    expect(server.last.params).toMatchObject({ text: 'terceiro' })
  })

  test('an older preview that comes well after the newer one changes nothing', async () => {
    const server = new Server()
    const desk = new ImportDesk(server)
    const [older, newer] = ['velho', 'novo'].map((text) => () => desk.pick(source(text)))
    const first = older()
    await settled()
    const second = newer()
    await settled()
    server.asked[0].ok(preview('Velho'))
    await first
    expect([desk.preview, desk.reading]).toEqual([null, true])
    server.asked[1].ok(preview('Novo'))
    await second
    const third = older()
    await settled()
    const last = newer()
    await settled()
    server.asked[3].ok(preview('Novo'))
    await last
    server.asked[2].ok(preview('Velho'))
    await third
    expect([desk.preview?.agents[0].name, desk.reading]).toEqual(['Novo', false])
    void desk.confirm()
    expect(server.last).toMatchObject({ method: 'importAgentFile', params: { text: 'novo' } })
  })

  test('nothing is imported while a preview is on its way, and no file is picked while an import is', async () => {
    const { server, desk } = await previewed()
    const again = desk.recheck()
    await settled()
    await desk.confirm()
    expect(server.methods).toEqual(['previewAgentFile', 'previewAgentFile'])
    server.last.ok(preview('Faro'))
    await again
    const sent = desk.confirm()
    await desk.pick(source('outro'))
    expect(server.methods.slice(2)).toEqual(['importAgentFile'])
    expect([desk.sending, desk.preview?.agents[0].name]).toEqual([true, 'Faro'])
    server.last.ok({ agents: [{ id: 'n1', name: 'Faro' }], skills: 1 })
    await sent
    expect(desk.done).toEqual([{ id: 'n1', name: 'Faro' }])
  })

  test('a file too big, or that no one knows how big, is not even read, nor one with too much text sent', async () => {
    const server = new Server()
    const desk = new ImportDesk(server)
    let read = false
    await expect(desk.pick({ size: AGENT_FILE.bytes + 1, bytes: async () => { read = true; return new Uint8Array() } })).rejects.toMatchObject({ problem: 'long' })
    await expect(desk.pick({ size: null, bytes: async () => { read = true; return new Uint8Array() } })).rejects.toMatchObject({ problem: 'unread' })
    await expect(desk.pick(source('a'.repeat(AGENT_FILE.text + 1)))).rejects.toMatchObject({ problem: 'long' })
    await expect(desk.pick({ size: 1, bytes: async () => { throw new Error('gone') } })).rejects.toMatchObject({ problem: 'unread' })
    expect([read, server.asked.length, desk.reading]).toEqual([false, 0, false])
  })

  test("the server's reason goes up, and another file can be picked", async () => {
    const server = new Server()
    const desk = new ImportDesk(server)
    const bad = desk.pick(source('\uFEFFcorrompido'))
    await settled()
    expect(server.last.params).toEqual({ text: 'corrompido', whole: true })
    server.last.fail(no(false))
    await expect(bad).rejects.toThrow('não')
    expect([desk.preview, desk.reading]).toEqual([null, false])
  })

  test("the server's no to the import leaves the preview, to try again", async () => {
    const { server, desk } = await previewed()
    const first = desk.confirm()
    server.last.fail(no(false))
    await expect(first).rejects.toThrow('não')
    expect([desk.sending, desk.unsure, desk.preview !== null]).toEqual([false, false, true])
    void desk.confirm()
    expect(server.methods.filter((m) => m === 'importAgentFile')).toHaveLength(2)
  })

  test('what would come in now is not what was seen: nothing does, and it shows first', async () => {
    const server = new Server()
    const desk = new ImportDesk(server)
    const planned = (name: string, plan: string): JSON => ({ ...(preview(name, undefined, true) as Record<string, JSON>), plan })
    const reading = desk.pick(source('{"a":1}'))
    await settled()
    server.last.ok(planned('Faro', 'seen'))
    await reading
    const first = desk.confirm()
    expect(server.last.params).toMatchObject({ plan: 'seen', text: '{"a":1}' })
    server.last.fail(no(false, 'plan-changed'))
    await settled()
    expect([server.last.method, server.last.params.text, desk.reading]).toEqual(['previewAgentFile', '{"a":1}', true])
    // Nothing goes on top of a preview that is on its way.
    await desk.confirm()
    server.last.ok(planned('Lia', 'now'))
    await expect(first).rejects.toThrow('não')
    expect([desk.preview?.agents[0].name, desk.sending, desk.unsure, desk.done]).toEqual(['Lia', false, false, null])
    void desk.confirm()
    expect(server.last.params).toMatchObject({ clientId: expect.any(String), plan: 'now', text: '{"a":1}' })
    expect(server.asked).toHaveLength(4)
  })

  test('a file picked while the changed one is read again hears nothing of it', async () => {
    const { server, desk } = await previewed()
    const first = desk.confirm()
    server.last.fail(no(false, 'plan-changed'))
    await settled()
    const other = desk.pick(source('outro'))
    await settled()
    server.last.ok(preview('Outro'))
    await other
    server.asked[2].ok(preview('Faro'))
    await first
    expect([desk.preview?.agents[0].name, desk.reading]).toEqual(['Outro', false])
  })

  test('an answer lost after it came in: the team says so', async () => {
    const { server, desk } = await previewed()
    server.after = [...server.agents, agent('n1', 'Faro')]
    const sent = desk.confirm()
    server.last.fail(no(true))
    await sent
    expect([server.reloads, desk.done, desk.unsure]).toEqual([1, [{ id: 'n1', name: 'Faro' }], false])
    expect(desk.brought).toEqual({ channels: 0, routines: 0 })
  })

  test('lost with routines and channels: they came with the agents, as the preview showed them', async () => {
    const server = new Server()
    const desk = await withTeam(server)
    server.after = [...server.agents, agent('n1', 'Faro')]
    const sent = desk.confirm()
    server.last.fail(no(true))
    await sent
    expect([desk.done, desk.brought]).toEqual([[{ id: 'n1', name: 'Faro' }], { channels: 2, routines: 2 }])
  })

  test.each<[JSON, unknown]>([
    [{ days: [0, 1, 2, 3, 4, 5, 6], time: '08:00' }, { on: { kind: 'everyDay' }, at: ['08:00'] }],
    [{ days: [1, 3], time: '09:00', times: ['09:00', '18:00'] }, { on: { kind: 'days', days: [1, 3] }, at: ['09:00', '18:00'] }],
    [{ days: [], monthDay: 5, time: '08:00' }, { on: { kind: 'monthDay', day: 5 }, at: ['08:00'] }],
    [{ date: '2026-12-31', days: [4], once: true, time: '08:00' }, { on: { kind: 'date', date: '2026-12-31' }, at: ['08:00'] }],
    [{ days: [3, 1, 3], once: true, time: '08:00' }, { on: { kind: 'next', days: [1, 3] }, at: ['08:00'] }],
    [{ days: [6, 5, 4, 3, 2, 1, 0], once: true, time: '08:00' }, { on: { kind: 'next', days: [0, 1, 2, 3, 4, 5, 6] }, at: ['08:00'] }],
    // Nothing it doesn't know.
    [null, null],
    [{}, null],
    [{ days: [], once: true, time: '08:00' }, null],
    [{ days: [1], once: true, time: '8' }, null],
    [{ days: [1], monthDay: 3, once: true, time: '08:00' }, null],
    [{ days: [1], once: true, time: '08:00', times: ['08:00', '09:00'] }, null],
    [{ days: [1], every: 2, time: '08:00' }, null],
  ])('says when a routine runs, also once: %j', (schedule, times) => {
    expect(fileTimes(schedule)).toEqual(times)
  })

  test('an answer that no one can read, and a team that does not say: nothing goes again until a new preview', async () => {
    const { server, desk } = await previewed()
    const sent = desk.confirm()
    server.last.ok('?')
    await sent
    expect([desk.unsure, desk.sending, desk.done]).toEqual([true, false, null])
    await desk.confirm()
    expect(server.asked).toHaveLength(2)
    // Asking again fails: the doubt stays.
    const lost = desk.recheck()
    await settled()
    server.last.fail(no(true))
    await expect(lost).rejects.toThrow()
    expect([desk.unsure, desk.preview !== null]).toEqual([true, true])
    const again = desk.recheck()
    await desk.recheck()
    await settled()
    expect(server.asked).toHaveLength(4)
    server.last.ok(preview('Faro 2', 'Faro'))
    await again
    expect([desk.unsure, desk.preview?.agents[0].was]).toEqual([false, 'Faro'])
  })

  test('an import asked again carries the same id, until it is answered', async () => {
    const { server, desk } = await previewed(new Server(), true)
    const first = desk.confirm()
    const { clientId } = server.last.params
    server.last.fail(no(true))
    await first
    expect([desk.unsure, desk.repeats, desk.done]).toEqual([true, true, null])
    const second = desk.confirm()
    await desk.confirm()
    expect([server.asked.length, desk.sending]).toEqual([3, true])
    expect(server.last.params).toEqual({ clientId, text: '{"a":1}' })
    server.last.ok({ agents: [{ id: 'n1', name: 'Faro' }], skills: 1 })
    await second
    expect([desk.unsure, desk.done]).toEqual([false, [{ id: 'n1', name: 'Faro' }]])
  })

  test('asked again and refused, it still may have come in the first time', async () => {
    const { server, desk } = await previewed(new Server(), true)
    const first = desk.confirm()
    server.last.fail(no(true))
    await first
    const second = desk.confirm()
    server.last.fail(no(false))
    await expect(second).rejects.toThrow('não')
    expect([desk.unsure, desk.sending, desk.done]).toEqual([true, false, null])
    // What the team shows settles it, and who was there before the first try still does not.
    server.agents = [...server.agents, agent('n1', 'Faro')]
    desk.look()
    expect(desk.done).toEqual([{ id: 'n1', name: 'Faro' }])
  })

  test('the team that came between two tries settles it too', async () => {
    const { server, desk } = await previewed(new Server(), true)
    const first = desk.confirm()
    server.last.fail(no(true))
    await first
    server.agents = [...server.agents, agent('n1', 'Faro')]
    const second = desk.confirm()
    server.last.fail(no(true))
    await second
    expect(desk.done).toEqual([{ id: 'n1', name: 'Faro' }])
  })

  test('a server that fails leaves it in doubt, and one that explains is a no', async () => {
    const { server, desk } = await previewed(new Server(), true)
    const failed = desk.confirm()
    server.last.fail(no(false, 'failed'))
    await failed
    expect([desk.unsure, desk.sending, server.reloads]).toEqual([true, false, 1])
    const other = await previewed()
    const explained = other.desk.confirm()
    other.server.last.fail(no(false, 'limit'))
    await expect(explained).rejects.toThrow('não')
    expect(other.desk.unsure).toBe(false)
  })

  test('the same file picked again in the doubt is the same import, unless its names are taken by now', async () => {
    for (const [text, name, same] of [['{"a":1}', 'Faro', true], ['{"a":1}', 'Faro 2', false], ['{"b":1}', 'Faro', false]] as const) {
      const { server, desk } = await previewed(new Server(), true)
      const first = desk.confirm()
      const { clientId } = server.last.params
      server.last.fail(no(true))
      await first
      const picking = desk.pick(source(text))
      await settled()
      server.last.ok(preview(name, undefined, true))
      await picking
      expect(desk.unsure).toBe(false)
      void desk.confirm()
      expect([text, name, server.last.params.clientId === clientId]).toEqual([text, name, same])
    }
  })

  test('a no after the same file was picked again does not let it in twice', async () => {
    const { server, desk } = await previewed(new Server(), true)
    const first = desk.confirm()
    const { clientId } = server.last.params
    server.last.fail(no(true))
    await first
    const picking = desk.pick(source('{"a":1}'))
    await settled()
    server.last.ok(preview('Faro', undefined, true))
    await picking
    // The server was too busy to even look at it.
    const second = desk.confirm()
    server.last.fail(no(false))
    await expect(second).rejects.toThrow('não')
    void desk.confirm()
    expect(server.last.params.clientId).toBe(clientId)
  })

  test('two imports have two ids', async () => {
    const [one, two] = [await previewed(), await previewed()]
    void one.desk.confirm()
    void two.desk.confirm()
    expect(one.server.last.params.clientId).not.toBe(two.server.last.params.clientId)
  })

  test('the team arrives later and settles the doubt; one who was there before does not', async () => {
    const server = new Server()
    server.agents = [agent('old', 'Faro')]
    const { desk } = await previewed(server)
    const sent = desk.confirm()
    server.last.fail(no(true))
    await sent
    desk.look()
    expect([desk.unsure, desk.done]).toEqual([true, null])
    server.agents = [...server.agents, agent('n1', 'Faro')]
    desk.look()
    expect([desk.unsure, desk.done]).toEqual([false, [{ id: 'n1', name: 'Faro' }]])
  })

  test('only some of them in the team is not an import done', async () => {
    const server = new Server()
    const desk = new ImportDesk(server)
    const reading = desk.pick(source('dois'))
    await settled()
    const [faro, gil] = ['Faro', 'Gil'].map((name) => preview(name) as { agents: JSON[] })
    server.last.ok({ ...faro, agents: [...faro.agents, ...gil.agents] })
    await reading
    server.after = [...server.agents, agent('n1', 'Faro')]
    const sent = desk.confirm()
    server.last.fail(no(true))
    await sent
    expect([desk.unsure, desk.done]).toEqual([true, null])
    server.agents = [...server.agents, agent('n2', 'Gil')]
    desk.look()
    expect(desk.done?.map((a) => a.id)).toEqual(['n1', 'n2'])
  })

  test('closed (signed out, or no longer allowed), nothing stays and nothing comes back', async () => {
    const { server, desk } = await previewed()
    const sent = desk.confirm()
    desk.close()
    expect([desk.preview, desk.sending, desk.unsure]).toEqual([null, false, false])
    server.last.ok({ agents: [{ id: 'n1', name: 'Faro' }], skills: 0 })
    await sent
    expect(desk.done).toBeNull()
    await desk.pick(source('x'))
    expect(server.asked).toHaveLength(2)
  })
})

describe('AgentFileTextTests', () => {
  test('the text of a file is in no log', async () => {
    const { desk, server } = await previewed()
    expect(inspect(desk, { depth: 9 })).not.toContain('Responda.')
    const out = new ExportDesk(server, 'a1')
    const made = out.prepare()
    server.last.ok(written)
    await made
    for (const text of [JSON.stringify(out.file), inspect(out.file)]) expect(text).not.toMatch(/segredo|senha/)
  })

  test('what a routine asks and what a channel is about are in no log, coming in or going out', async () => {
    const server = new Server()
    const desk = await withTeam(server)
    const out = new ExportDesk(server, 'a1')
    out.take('routines')
    const made = out.prepare()
    server.last.ok({ ...written, ...team })
    await made
    for (const shown of [desk.preview!.team!, out.file!.team!]) expect([shown.routines[0].prompt, shown.channels[0].topic]).toEqual([prompt, 'Pedidos e preços'])
    for (const text of [desk, desk.preview, out, out.file].flatMap((x) => [JSON.stringify(x), inspect(x, { depth: 9 })])) {
      // The routine and the channel are there, by their names.
      for (const name of ['Relatório', 'vendas-2']) expect(text).toContain(name)
      expect(text).not.toMatch(/Some os pedidos|Nada além disso|Avise\.|Pedidos e preços/)
    }
  })

  test('a name can not pass for a line of the app', () => {
    expect(oneLine('  Faro\n\n Nada foi salvo\t ainda ')).toBe('Faro Nada foi salvo ainda')
  })

  test('what is cut says there is more, and the whole comes in pieces', () => {
    expect(excerpt('curto')).toEqual({ text: 'curto', more: false })
    expect(excerpt('1\n2\n3', 2)).toEqual({ text: '1\n2', more: true })
    expect(excerpt('ab😀cd', 9, 3)).toEqual({ text: 'ab', more: true })
    const text = `${'palavra '.repeat(400)}\n${'😀'.repeat(1500)}\nfim`
    const parts = pieces(text, 1000)
    expect(parts.join('')).toBe(text)
    expect(parts.every((p) => p.length <= 1000 && p.isWellFormed())).toBe(true)
    expect(pieces('')).toEqual([])
  })
})
