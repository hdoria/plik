import { delay } from './L'

/** How long the phone may take to show what it was given: until then, what lists its notices doesn't have it. */
export const SHOWN = 2000

/**
 * A notice given to the phone, about a conversation this person may lose meanwhile. Taking out the ones on show doesn't
 * reach one that isn't there yet, so each looks at itself: before it goes, as soon as it went, and once it is on show. It
 * ends once the phone has it, and that last look comes by itself.
 */
export async function giveNotice(lost: () => boolean, give: () => Promise<void>, take: () => Promise<void>, shown: () => Promise<void> = () => delay(SHOWN)): Promise<void> {
  if (lost()) return
  await give()
  if (lost()) await take()
  const after = async (): Promise<void> => {
    await shown()
    if (lost()) await take()
  }
  void after().catch(() => {}) // the phone would not say what it has on show
}
