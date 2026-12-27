// What a person typed in a field others change too, a channel's name, its label or its topic, and what the field said
// before. Undefined: they typed nothing, and the field shows the channel as it is now. The rule is the phone apps'
// (mobile/android/src/core/ChannelText.ts and the iPhone's ChannelText.swift), with the same cases in its test.
export type TextEdit =
  | { readonly text: string; readonly from: string }
  | undefined;

// What the field shows: what the person typed, whatever someone else writes meanwhile, or else how it is now.
export const shown = (edit: TextEdit, now: string): string => edit?.text ?? now;

// The same field, with that text typed in it. The same as it is now, nothing in it is the person's, and it follows the
// channel again.
export const typed = (edit: TextEdit, text: string, now: string): TextEdit =>
  text === now ? undefined : { from: edit?.from ?? now, text };

// What the server is told, or nothing when the person changed nothing. Back to what the field said before they typed is
// no change either: what someone else wrote meanwhile stays. When both changed it, the last one to save stands.
export const toSave = (edit: TextEdit, now: string): string | undefined => {
  const text = edit?.text.trim();
  return text === edit?.from.trim() || text === now ? undefined : text;
};

// The same field once the server took `text`: saving again after a no to the rest doesn't send it over what someone
// else wrote since.
export const saved = (edit: TextEdit, text: string): TextEdit =>
  edit && { ...edit, from: text };
