// The first `most` UTF-16 units of a text, and whether it had more. The cut
// never leaves half of a character: PostgreSQL keeps one as � in a text, and
// refuses it in a jsonb. Fit for a text of any size, since it doesn't go
// through every character.
export const cut = (
  text: string,
  most: number
): { text: string; cut: boolean } => {
  if (text.length <= most) {
    return { cut: false, text };
  }
  return {
    cut: true,
    text: text.slice(0, most).replace(/[\uD800-\uDBFF]$/u, ""),
  };
};
