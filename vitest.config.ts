/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/ban-ts-comment, typescript/no-unsafe-argument, unicorn/text-encoding-identifier-case, eslint/no-console, unicorn/numeric-separators-style, unicorn/import-style, typescript/strict-void-return, promise/param-names, eslint/no-promise-executor-return, typescript/prefer-for-of, typescript/no-confusing-void-expression, eslint/prefer-named-capture-group, eslint/no-inline-comments, eslint/no-await-in-loop -- a probe for #1878, never to be merged */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { controlList } from './scripts/lib/usage-controls.mjs'
import { EXCEPT_FILES } from './test/helpers/embedded-exceptions.ts'
import { ByWeight } from './test/helpers/shards.ts'
import { localWorkers } from './test/helpers/test-runs.ts'

// The PostgreSQL proof on the database of a person's computer (docs/postgres-proof.md).
const EMBEDDED = process.env.POSTGRES_EMBEDDED === '1'

// On Windows, tests that write a lot to SQLite run several times slower (the summary
// tests took 6 s on GitHub's runner), so they get more time there than vitest's 5 s.
// site/ has its own node:test files (`node --test site/`), which vitest can't run; mobile/
// has its own apps, each with its own tests (mobile/README.md).
// 60 s, not 30: the whole of team-round3 takes 99 s on GitHub's Windows runner, and one
// of its wiki tests crossed 30 s while a Chrome test in the same shard held the CPU — the
// worker was starved, not stuck. A real hang now costs 30 s more before it's called.
// 15 s elsewhere, not vitest's 5: with a test worker per core, one test of team-stress that takes 1 s on
// its own took 4.6 s on CI's machines, and more than 5 s on a computer with something else going on.
export default defineConfig({
  // The names of the window's controls, which the core's build lists (src/core/index.ts).
  plugins: [controlList()],
  // The catalogs in locales/ (2.5 MB, in nearly every test file) as one parsed string. By default each
  // of their messages becomes JavaScript, with a source map as big, that every file reads again.
  json: { stringify: true, namedExports: false },
  test: {
    globalSetup: ['./test/helpers/run-temp.ts', './test/helpers/last-failures.ts'],
    setupFiles: ['./test/helpers/worker-temp.ts', './test/helpers/lost-requests.ts', './test/helpers/probe-memory.ts', ...(EMBEDDED ? ['./test/helpers/embedded-setup.ts'] : [])],
    include: ['test/probe-*.test.tsx'],
    passWithNoTests: true,
    execArgv: ['--expose-gc'],
    exclude: [...configDefaults.exclude, 'site/**', 'mobile/**', ...(EMBEDDED ? EXCEPT_FILES : [])],
    // Runs on the same computer share its cores.
    maxWorkers: localWorkers(),
    // Split across CI's machines by how long each file takes, not by how many there are.
    sequence: { sequencer: ByWeight },
    // vitest's own reporters on CI, and one that says when those times are out of date.
    ...(process.env.CI ? { reporters: ['default', { onTestRunEnd: () => { try { console.log(readFileSync(join(process.env.RUNNER_TEMP ?? '/tmp', 'probe-memory.txt'), 'utf8')) } catch { /* nothing ran here */ } } }] } : {}),
    // No waiting for the disk on each write to a database the test throws away (src/core/db.ts),
    // nor for the fake engine to write its replies at a pace a person could follow (engines/fake.ts).
    env: { TUCANO_DB_SYNC: 'off', TUCANO_FAKE_DELAY_MS: '1' },
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // The PostgreSQL proof waits for real pages, which on a busy machine take over the second `expect.poll` gives by
    // default. As long as the pages' own waits there; a check that passes ends at once all the same.
    expect: { poll: { timeout: process.env.POSTGRES_PROOF === '1' ? 20_000 : 1000 } }
  }
})
