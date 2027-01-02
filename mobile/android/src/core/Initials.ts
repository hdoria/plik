/** The first letter. An emoji takes two places in a string, and half of one is drawn as a broken box. */
export function firstLetter(text: string): string {
  return Array.from(text)[0] ?? ''
}

/** The first letter of a name's first two words. */
export function initials(name: string): string {
  return name
    .split(' ')
    .filter((w) => w.length > 0)
    .slice(0, 2)
    .map(firstLetter)
    .join('')
    .toUpperCase()
}
