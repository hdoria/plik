// The two lists of what the code broke when the standard came in: oxfmt-legacy.json and oxlint-suppressions.json.
export const LINT = "oxlint-suppressions.json";
export const FORMAT = "oxfmt-legacy.json";

export type Findings = Map<string, Map<string, number>>;

export function readLegacy(text: string): string[] {
  const files: unknown = JSON.parse(text);
  if (!Array.isArray(files)) {
    throw new TypeError(`${FORMAT} is not a list of files`);
  }
  return files.map(String);
}

// The findings frozen for each rule of each file, out of `{ file: { rule: { count } } }`.
export function readFindings(text: string): Findings {
  const files: unknown = JSON.parse(text);
  return new Map(
    Object.entries(files ?? {}).map(([file, rules]: [string, unknown]) => [
      file,
      new Map(
        Object.entries(rules ?? {}).map(
          ([rule, finding]: [string, unknown]) => [
            rule,
            Number(new Map(Object.entries(finding ?? {})).get("count")),
          ]
        )
      ),
    ])
  );
}
