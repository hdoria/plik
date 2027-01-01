import { type AiCatalog, type AiChoice, type AiOptions, modelName } from './AiOptions'
import { type JSON, arr, at, obj, str } from './Models'

/** One line of the picker. `key` is the model's id, and empty for the agent's. */
export interface RoutineModelEntry {
  readonly key: string
  readonly name: string
  /** What the routine has, and its agent can't use now. */
  readonly gone: boolean
}

/** What to say under the picker. `name`: the model's, or the subscription's. */
export interface RoutineModelNote {
  readonly kind: 'own' | 'gone' | 'unknown' | 'notConnected' | 'private' | 'signedOut' | 'notYours'
  readonly name: string
}

export interface RoutineModels {
  /** The agent's first, by the name of the model it has now, or empty. */
  readonly entries: readonly RoutineModelEntry[]
  readonly note: RoutineModelNote | null
}

interface Asked {
  /** What the routine's agent answers through: null for the installation's default. */
  readonly ai: AiChoice | null
  /** The one the routine has: null for its agent's. */
  readonly model: string | null
  /** Whether this person manages agents, and so picks models. */
  readonly manages: boolean
}

/** Why nothing would run this routine, whichever the model. It runs for whoever saves it. */
function blocked(options: AiOptions, route: AiChoice): RoutineModelNote | null {
  const account = options.accounts.find((a) => a.id === route.account)
  if (account === undefined) return route.account === undefined && options.providers.includes(route.provider) ? null : { kind: 'notConnected', name: '' }
  if (account.answers === 'nobody' || (account.answers !== 'everyone' && !account.mine)) return { kind: 'private', name: account.name }
  return account.signedOut ? { kind: 'signedOut', name: account.name } : null
}

/**
 * The model of a routine, in its form, as the page has it (src/renderer/src/components/RoutineModel.tsx): only those of
 * what its agent answers through. Null when there is nothing to pick: a server from before this, or nothing that answers.
 * (RoutineModel.swift)
 */
export function routineModels(catalog: AiCatalog, options: AiOptions | null, { ai, model, manages }: Asked): RoutineModels | null {
  const has = (gone: boolean): RoutineModelEntry[] => (model === null ? [] : [{ key: model, name: modelName(catalog, model), gone }])
  const agents = (name: string): RoutineModelEntry => ({ key: '', name, gone: false })
  // They may only go back to the agent's.
  if (!manages) return model === null ? null : { entries: [agents(''), ...has(false)], note: { kind: 'notYours', name: '' } }
  if (options === null || (!options.routines && model === null)) return null
  const route = ai ?? options.standard
  const through = route === null ? undefined : catalog[route.provider]
  const listed = (route?.account === undefined ? through?.key : through?.account) ?? []
  if (listed.length === 0 && model === null) return null
  const missing = model !== null && !listed.some((m) => m.id === model)
  // One that this app doesn't list may be newer than it.
  const known = Object.values(catalog).some((p) => [...p.key, ...p.account].some((m) => m.id === model))
  const without: RoutineModelNote | null = missing ? { kind: known ? 'gone' : 'unknown', name: modelName(catalog, model) } : null
  return {
    entries: [agents(route === null ? '' : modelName(catalog, route.model)), ...(missing ? has(known) : []), ...listed.map((m) => ({ key: m.id, name: m.name, gone: false }))],
    note: (route === null ? null : blocked(options, route)) ?? without ?? (model === null ? null : { kind: 'own', name: '' }),
  }
}

/** What a routine's run that ended used (`Message.ranWith`): the models it called, in order. `unknown`: nobody kept which. */
export interface RunModels {
  readonly models: readonly string[]
  readonly unknown: boolean
}

/** Null while it waits or runs, for any other message, and from a server from before this. */
export function decodeRunModels(json: JSON | undefined): RunModels | null {
  const models = arr(at(obj(json), 'models'))?.map(str).filter((m) => m !== undefined)
  return models === undefined ? null : { models, unknown: models.length === 0 && at(obj(json), 'unknown') === true }
}
