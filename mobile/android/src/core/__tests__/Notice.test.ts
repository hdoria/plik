import { describe, expect, test } from 'vitest'
import { giveNotice } from '../Notice'

/** A phone that shows a notice only a while after it was given one, and a conversation that goes at a certain moment. */
async function given(goes: 'before' | 'given' | 'shown' | 'never'): Promise<{ did: string[]; onShow: boolean }> {
  const did: string[] = []
  let lost = goes === 'before'
  let onShow = false
  await giveNotice(
    () => lost,
    async () => { did.push('given'); lost ||= goes === 'given' },
    async () => { did.push('taken'); onShow = false },
    async () => { lost ||= goes === 'shown'; onShow = true },
  )
  await new Promise((done) => setTimeout(done))
  return { did, onShow }
}

describe('a notice about a conversation this person loses', () => {
  test('before it goes is not given', async () => expect(await given('before')).toEqual({ did: [], onShow: false }))
  test('as it goes is taken at once, and again once the phone shows it', async () => expect(await given('given')).toEqual({ did: ['given', 'taken', 'taken'], onShow: false }))
  test('while the phone still has it to show is taken when it does', async () => expect(await given('shown')).toEqual({ did: ['given', 'taken'], onShow: false }))
  test('and any other stays', async () => expect(await given('never')).toEqual({ did: ['given'], onShow: true }))
})
