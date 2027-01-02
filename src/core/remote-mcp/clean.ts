// Takes what signs in to a service out of what it says, should it say it back.
export const cleaner = (secret: {
  url: string;
  token?: string;
}): ((text: string) => string) => {
  const { token = "", url } = secret;
  const { origin } = new URL(url);
  // An address longer than its origin may carry a secret of its own.
  const hidden = [url, token].filter(
    (s) => s !== "" && s !== origin && s !== `${origin}/`
  );
  return (text) => {
    let safe = text;
    for (const secretText of hidden) {
      safe = safe.replaceAll(secretText, "[removed]");
    }
    return safe;
  };
};

// The same, in every text of a value, its keys included.
export const cleanIn = (
  v: unknown,
  clean: (text: string) => string
): unknown => {
  if (typeof v === "string") {
    return clean(v);
  }
  if (Array.isArray(v)) {
    return v.map((held) => cleanIn(held, clean));
  }
  return typeof v === "object" && v !== null
    ? Object.fromEntries(
        Object.entries(v).map(([key, held]) => [
          clean(key),
          cleanIn(held, clean),
        ])
      )
    : v;
};
