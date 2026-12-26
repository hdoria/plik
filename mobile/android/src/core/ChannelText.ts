/**
 * What a person typed in a field others change too, a channel's name or its topic, and what the field said before.
 * Null: they typed nothing, and the field shows the channel as it is now.
 */
export type TextEdit = { readonly text: string; readonly from: string } | null

/** What the field shows: what the person typed, whatever someone else writes meanwhile, or else how it is now. */
export const shown = (edit: TextEdit, now: string): string => edit?.text ?? now

/** The same field, with that text typed in it. The same as it is now, nothing in it is the person's, and it follows the channel again. */
export const typed = (edit: TextEdit, text: string, now: string): TextEdit => (text === now ? null : { text, from: edit?.from ?? now })

/**
 * What the server is told, or null when the person changed nothing. Back to what the field said before they typed is no
 * change either: what someone else wrote meanwhile stays. When both changed it, the last one to save stands.
 */
export function toSave(edit: TextEdit, now: string): string | null {
  const text = edit?.text.trim()
  return text === undefined || text === edit?.from.trim() || text === now ? null : text
}

/** The same field once the server took `text`: saving again after a no to the rest doesn't send it over what someone else wrote since. */
export const saved = (edit: TextEdit, text: string): TextEdit => edit && { ...edit, from: text }
