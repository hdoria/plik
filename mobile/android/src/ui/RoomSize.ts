import { L10n } from './L10n'

const UNITS = ['B', 'KB', 'MB', 'GB']

/** How much room files take, as a person reads it (room-size.ts on the page, FileRoomSize on the iPhone). */
export function roomSize(bytes: number): string {
  let [amount, unit] = [bytes, 0]
  while (amount >= 1024 && unit < UNITS.length - 1) {
    amount /= 1024
    unit += 1
  }
  // A tenth of a megabyte tells two files apart. A tenth of a kilobyte tells nothing.
  return `${amount.toLocaleString(L10n.locale, { maximumFractionDigits: unit > 1 ? 1 : 0 })} ${UNITS[unit]}`
}
