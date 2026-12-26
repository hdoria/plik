export const NAME_CHARACTERS = 120
export const NAME_BYTES = 200

// At most `chars` characters and `bytes` bytes, never cutting a character in two.
export function clip(s: string, chars: number = NAME_CHARACTERS, bytes: number = NAME_BYTES): string {
  let out = [...s].slice(0, chars).join('')
  while (Buffer.byteLength(out) > bytes) out = [...out].slice(0, -1).join('')
  return out.trim()
}

// The first `most` UTF-16 units of a text, and whether it had more. Fit for a text of any size: clip counts characters,
// and goes through every one.
export const cut = (text: string, most: number): { text: string; cut: boolean } => {
  if (text.length <= most) {
    return { cut: false, text }
  }
  // Never half of a character.
  return { cut: true, text: text.slice(0, most).replace(/[\uD800-\uDBFF]$/u, '') }
}
