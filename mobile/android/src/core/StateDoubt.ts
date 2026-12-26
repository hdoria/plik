import type { Memory, Routine } from './Models'

/**
 * What a button asked for that the whole state shows, for when its answer never comes. The memories are those a screen
 * showed from that state: one that is no longer in it is gone. (StateDoubt.swift)
 */
export type AskedOfState =
  | { readonly kind: 'routine'; readonly id: string; readonly on: boolean }
  | { readonly kind: 'watch'; readonly id: string; readonly by: string | null; readonly on: boolean }
  | { readonly kind: 'forget' | 'purge'; readonly id: string }
  | { readonly kind: 'confirm'; readonly id: string; readonly since: number }

/** Whether the state, read after it was asked for, has it. False says nothing: the server may still be at it. */
export function stateShows(asked: AskedOfState, state: { readonly routines: readonly Routine[]; readonly memories: readonly Memory[] }): boolean {
  const routine = state.routines.find((r) => r.id === asked.id)
  const memory = state.memories.find((m) => m.id === asked.id)
  switch (asked.kind) {
    case 'routine': return routine?.enabled === asked.on
    case 'watch': return asked.by !== null && routine?.watchers.includes(asked.by) === asked.on
    case 'forget': return memory?.state === 'forgotten'
    case 'purge': return memory === undefined
    case 'confirm': return memory !== undefined && memory.confirmedAt > asked.since
  }
}
