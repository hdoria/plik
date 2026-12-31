// The tests of the PostgreSQL proof that an embedded database can't run, each with the reason
// (test/embedded-exceptions.json). Everything else of the proof runs on both (docs/postgres-proof.md).
import reasons from "../embedded-exceptions.json" with { type: "json" };

export interface Reason {
  // Whole files.
  files: string[];
  // Some tests of a file, by the title as it is written there, with what `it.each` fills in still to fill.
  tests: Record<string, string[]>;
  why: string;
}

export const REASONS: Reason[] = Object.values(reasons);

export const EXCEPT_FILES = REASONS.flatMap(({ files }) => files);

const titled = (title: string): RegExp => {
  const parts = title
    .split(/%[a-z%]|\$[\w.]+/u)
    .map((part) => part.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`));
  return new RegExp(`^${parts.join(".*")}$`, "u");
};

// Why a test isn't for an embedded database, or undefined when it is.
export function whyNotEmbedded(file: string, test: string): string | undefined {
  return REASONS.find(({ tests }) =>
    (tests[file] ?? []).some((title) => titled(title).test(test))
  )?.why;
}
