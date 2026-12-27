import * as Clipboard from 'expo-clipboard'
import { AppState } from 'react-native'
import TucanoPin from '../../modules/tucano-pin'
import { CopiedLink } from '../core/CopiedLink'

const copied = new CopiedLink({ put: TucanoPin.copyLink, since: TucanoPin.copiedLinkSince, clear: TucanoPin.clearCopiedLink })

/** Copies a link that lets someone in. Whether it leaves the clipboard with its time (CopiedLink), for the screen to say so. */
export function copyInviteLink(link: string): boolean {
  if (copied.copy(link)) return true
  void Clipboard.setStringAsync(link, { android: { isSensitive: true } }).catch(() => {})
  return false
}

/** From the app's start: one copied before may have its time over. Returns what stops it. */
export function watchCopiedLinks(): () => void {
  copied.back()
  const states = AppState.addEventListener('change', (state) => {
    if (state === 'active') copied.back()
  })
  // The notification shade over the app is no change of state, and nothing on the clipboard shows through it.
  const focus = AppState.addEventListener('focus', () => copied.back())
  return () => {
    states.remove()
    focus.remove()
  }
}
