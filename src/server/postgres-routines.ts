import type { Pool } from 'pg'
import { aiServices } from '../core/postgres/ai-services'
import type { AiSource } from '../core/postgres/ai-services'
import { Refusal } from '../core/postgres/refusal'
import { routineRuns } from '../core/postgres/routine-history'
import { routineSources } from '../core/postgres/routine-sources'
import { routineSteps } from '../core/postgres/routine-steps'
import type { RoutineWebhooks } from '../core/postgres/routine-webhooks'
import { PostgresRoutines } from '../core/postgres/routines'
import { AgentRefusal } from '../shared/agents'
import { L } from '../shared/lang'
import type { Params } from '../shared/rpc'
import { limitError, paramsError } from '../shared/rpc-shapes'
import type { PostgresChatPages } from './postgres-chat'

type Pages = Pick<PostgresChatPages, 'tell'> & { chat: Pick<PostgresChatPages['chat'], 'runRoutine'> }
type Method = 'beginFormSave' | 'listRoutines' | 'routineMade' | 'routineSources' | 'routineRuns' | 'routineSteps' | 'saveRoutine' | 'watchRoutine' | 'removeRoutine' | 'runRoutine' | 'routineWebhook' | 'configureRoutineWebhook' | 'removeRoutineWebhook'

function checked<M extends Method>(method: M, params: unknown): Params<M> {
  const wrong = paramsError(method, params) ?? limitError(method, params)
  if (wrong) throw new Refusal(wrong)
  return params as Params<M>
}

// Invalidate after commit. A change of destination can affect two different
// sets of readers. No ids, prompts or subscriber lists go in the event.
// `replies`: whose calls to the provider a save or a deletion drops. Left out where no agent answers.
// `service`: what answers here, for a routine with a model of its own.
export function serveRoutines(pages: Pages & Pick<PostgresChatPages, 'register'> & { replies?: Pick<PostgresChatPages['replies'], 'archived'> }, pool: Pool, webhooks?: RoutineWebhooks, service?: AiSource): PostgresRoutines {
  const store = new PostgresRoutines(pool, (ended) => {
    pages.replies?.archived(ended)
  }, aiServices(service))
  const changed = (personId?: string): void => pages.tell({ type: 'routines_changed' }, personId)
  pages.register('beginFormSave', async ({ params, person }) => {
    checked('beginFormSave', params)
    return await store.beginFormSave(person.id)
  })
  pages.register('listRoutines', async ({ person, params }) => {
    checked('listRoutines', params)
    return store.list(person.id)
  })
  pages.register('routineMade', async ({ person, params }) => await store.madeBy(person.id, checked('routineMade', params).clientId))
  pages.register('routineSources', async ({ person, params }) => await routineSources(pool, person.id, checked('routineSources', params).id))
  pages.register('routineRuns', async ({ person, params }) => {
    const { before, from } = checked('routineRuns', params)
    // A time the database has no number for would be its error, not a refusal.
    if (![from, before ?? 0].every(Number.isSafeInteger)) {
      throw new Refusal(L('server.postgresPeople.thatRequestIsNotValid'))
    }
    // Null is left out, as in every call.
    return await routineRuns(pool, person.id, { from, ...(typeof before === 'number' ? { before } : {}) })
  })
  pages.register('routineSteps', async ({ person, params }) => await routineSteps(pool, person.id, checked('routineSteps', params).requestId))
  pages.register('saveRoutine', async ({ person, params, now }) => {
    const { clientId, routine } = checked('saveRoutine', params)
    const saved = clientId === undefined
      ? { before: false, routine: await store.save(person.id, routine, now) }
      : await store.make(person.id, clientId, routine, now)
    if (!saved.before) {
      changed(saved.routine.scope === 'channel' ? undefined : person.id)
    }
    return saved.routine
  })
  pages.register('watchRoutine', async ({ person, params }) => {
    const { id, on } = checked('watchRoutine', params)
    await store.watch(person.id, id, on)
    changed(person.id)
  })
  pages.register('removeRoutine', async ({ person, params, now }) => {
    const shared = await store.remove(person.id, checked('removeRoutine', params).id, now)
    changed(shared ? undefined : person.id)
  })
  pages.register('runRoutine', async ({ person, params, now }) => {
    await pages.chat.runRoutine(person, checked('runRoutine', params).id, now)
  })
  if (webhooks) {
    pages.register('routineWebhook', async ({ person, params }) => await webhooks.view(person.id, checked('routineWebhook', params).id))
    pages.register('configureRoutineWebhook', async ({ person, params }) => {
      const { id, repository, expected } = checked('configureRoutineWebhook', params)
      const result = await webhooks.configure(person.id, id, repository, expected)
      changed()
      return result
    })
    pages.register('removeRoutineWebhook', async ({ person, params }) => {
      const { id, expected } = checked('removeRoutineWebhook', params)
      const view = await webhooks.remove(person.id, id, expected)
      changed()
      return view
    })
  }
  return store
}

type Due = { id: string; owner: string; next_at: string; scope: string }
const BATCH = 32

// One scan at a time. A refused start stays due, so keep walking past it on
// the next scan. The chat transaction locks the row and claims that exact date.
export class RoutineClock {
  private timer?: NodeJS.Timeout
  private active?: Promise<void>
  private cursor?: Due
  private reportRefusalAt = 0

  constructor(private readonly pages: Pages, private readonly pool: Pool, private readonly log: (e: unknown) => void) {}

  start(): void {
    if (this.timer) return
    const tick = (): void => {
      if (this.active) return
      this.active = this.scan(Date.now()).catch(this.log).finally(() => { this.active = undefined })
    }
    this.timer = setInterval(tick, 15_000)
    this.timer.unref()
    tick()
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    this.timer = undefined
    await this.active
  }

  private async scan(now: number): Promise<void> {
    const after = this.cursor
    const { rows } = await this.pool.query<Due>(
      `SELECT id, owner, next_at, scope FROM routines
       WHERE enabled AND next_at IS NOT NULL AND next_at <= $1 AND schedule IS NOT NULL AND owner IS NOT NULL
         AND ($2::bigint IS NULL OR (next_at, id) > ($2, $3))
         AND NOT EXISTS (SELECT 1 FROM agent_pause WHERE paused_at IS NOT NULL)
       ORDER BY next_at, id LIMIT $4`,
      [now, after?.next_at ?? null, after?.id ?? null, BATCH]
    )
    this.cursor = rows.length === BATCH ? rows.at(-1) : undefined
    for (const row of rows) {
      if (!this.timer) return
      try {
        const sent = await this.pages.chat.runRoutine({ id: row.owner }, row.id, now, Number(row.next_at))
        // A skipped, expired slot advances the schedule without posting a message.
        if (!sent) this.pages.tell({ type: 'routines_changed' }, row.scope === 'channel' ? undefined : row.owner)
      } catch (e) {
        // No room for a run is an AgentRefusal, which is not a Refusal.
        if (!(e instanceof Refusal || e instanceof AgentRefusal)) this.log(e)
        else if (now >= this.reportRefusalAt) {
          // A busy queue may affect an entire batch. No prompt or caller belongs in the log.
          this.reportRefusalAt = now + 60_000
          this.log(new Refusal('Routine dispatch refused'))
        }
      }
    }
  }
}
