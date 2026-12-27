import type { AgentServer } from './AgentRelease'
import { refused } from './InviteDesk'

/**
 * What a person turned on (`add`) and off (`remove`) in a list others change too: the agents of a channel, or the
 * channels of an agent. Kept over the list as it is now, so what someone else changes meanwhile shows, and stays.
 */
export type Choice = { readonly add: readonly string[]; readonly remove: readonly string[] }

export const noChoice: Choice = { add: [], remove: [] }

/** Whether that one is on: as the person left it, or else as it is now. */
export const isOn = ({ add, remove }: Choice, id: string, now: boolean): boolean => add.includes(id) || (now && !remove.includes(id))

/** The same choice, with that one turned on or off. Back to what it is now, there is nothing to save of it. */
export function turn({ add, remove }: Choice, id: string, on: boolean, now: boolean): Choice {
  const others = { add: add.filter((x) => x !== id), remove: remove.filter((x) => x !== id) }
  if (on === now) return others
  return on ? { ...others, add: [...others.add, id] } : { ...others, remove: [...others.remove, id] }
}

/** Everyone who is in the channel once the choice is applied to who is there. */
const whole = ({ add, remove }: Choice, members: readonly string[]): string[] => [...members.filter((id) => !remove.includes(id)), ...add.filter((id) => !members.includes(id))]

/**
 * The no of a server from before it took who comes in and who goes out: it misses the whole list, and names its field
 * before looking at anything else. That is the only sign: such a server sends no version, and the method is in its
 * list all the same. A newer one never answers a choice so, and no other no names the field.
 */
const takesOnlyTheList = (e: unknown): boolean => refused(e) && e instanceof Error && e.message.includes('(agentIds)')

/**
 * Puts agents in a channel and takes others out of it, and says of no one else. `members`: who is in it as this phone
 * has it now, for a server that takes only the whole list, or null when it is no longer here to say.
 */
export async function changeAgents(server: AgentServer, id: string, choice: Choice, members: () => readonly string[] | null): Promise<void> {
  const [add, remove] = [[...choice.add], [...choice.remove]]
  if (add.length + remove.length === 0) return
  try {
    await server.request('setChannelMembers', { id, ...(add.length > 0 && { add }), ...(remove.length > 0 && { remove }) })
  } catch (e) {
    const now = takesOnlyTheList(e) ? members() : null
    if (now === null) throw e
    await server.request('setChannelMembers', { id, agentIds: whole(choice, now) })
  }
}
