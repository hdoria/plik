// Words as PostgreSQL can keep them: neither a text nor jsonb takes a null character, which pasted words may bring and
// no one sees.
export const keepable = (words: string): string => words.replaceAll("\0", "");
