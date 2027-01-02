// Made-up servers and what each tells the panel, for its tests and its photos.
import type {
  InstallationSummary,
  Measured,
  Problem,
  Unmeasured,
} from "../../src/server/panel/summary";

const HOUR = 3_600_000;

// One where everything is as it should be.
export const wellOne = (
  slug: string,
  checkedAt: number,
  more: Partial<InstallationSummary> = {}
): InstallationSummary => ({
  backupAt: checkedAt - 5 * HOUR,
  database: "healthy",
  databaseBytes: 2_500_000_000,
  problems: [],
  replies: { oldestMs: 0, running: 1, waiting: 0 },
  server: "healthy",
  slug,
  unchecked: [],
  url: `https://chat.${slug}.example`,
  version: "0.9.0-3f73d7094a",
  ...more,
});

export const telling = (
  checkedAt: number,
  installations: InstallationSummary[],
  more: Partial<Measured> = {}
): Measured => ({
  checkedAt,
  disk: { freeBytes: 41_200_000_000, totalBytes: 80_000_000_000 },
  format: 1,
  installations,
  problems: [],
  unchecked: [],
  ...more,
});

const NO_DOCKER: Problem = {
  kind: "docker",
  text: "Docker: no answer in 30 seconds",
};
export const measuredNothing = (
  checkedAt: number,
  slugs: string[]
): Unmeasured => ({ checkedAt, format: 1, slugs, unmeasured: NO_DOCKER });

export const DOWN: Partial<InstallationSummary> = {
  problems: [
    { kind: "server", text: "server: Exited (1) 12 minutes ago" },
    {
      kind: "site",
      text: "site: https://chat.globex.example: it answered 502",
    },
  ],
  server: "Exited (1) 12 minutes ago",
};
