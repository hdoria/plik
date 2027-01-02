# Plik

## Coding standard

Read "Coding standard" in `CONTRIBUTING.md` before writing code. In short:

- **Before you finish**, and always before you open a PR: run `npm run verify` (standard, commit messages, tests and build) and show the output. Don't claim that something passes without having run it. When a brief says to skip it, run the parts that cover your change and list what did not run, skipped tests included, in the PR and in your answer.
- **New files** follow the Ultracite format and rules from the first commit. In a file listed in `oxfmt-legacy.json`, keep the style around your change.
- **Never** loosen a rule, add an entry to `oxlint-suppressions.json` or `oxfmt-legacy.json`, or run `oxlint --suppress-all` to pass a check, and never run `oxlint --fix` on an old file. Change the code. The one exception is a merge from upstream.
- **Input from outside** (a request, an answer from a service, a file) is `unknown` until validated. No `any`.
- **Every call that leaves the process** (HTTP, database, a command) has a time limit. Retry only what is safe to repeat, and with a limit.
- **Errors** shown to a person or a client never carry a stack, a service's own words or a secret. Logs never carry tokens, passwords, message text or whole request bodies.
- **Rules apart from transport:** routes translate, a function that can be tested without HTTP decides, and the database access checks the person in the same transaction (`docs/adr/0005-nucleo-unico.md`).
- **Tests:** a bug gets a test that fails before the fix. A new operation covers success, invalid input, refused access and a failing dependency.
- **Migrations** that reached `main` are never edited: write a new one.
- **Commits** follow Conventional Commits, one logical change each.
- **Pull requests** are in English, title and description, whatever language the person speaks with you. Fill in `.github/pull_request_template.md`, and quote the product's own text when it is in Portuguese. Check it with `npm run standard:pr -- "<title>" <file with the description>` before you open one. The `Pull request text` check refuses Portuguese, and a description without "Why", "What changes" and "How to verify".
- **CI runs once per commit:** a pull request already runs `CI` on Linux and Windows, and `PostgreSQL proof` when its paths are touched. Don't start either by hand on a commit that has a pull request, or that is about to get one: open the pull request, as a draft if it isn't ready, and read its checks. Start one by hand only for what the pull request doesn't run, such as macOS for a change that depends on it, and say so in the description. Cancel your own run when a newer commit replaces it.
- **Repository health:** each pull request gets a comment with how much of the code follows the standard. Read yours. `npm run standard:health` prints the same before you push.

### What reviews keep sending back

Check your change against each of these before you call it done. They are the most common corrections in this project.

- **A lost answer is not a "no".** A call that times out or loses the connection may have been done on the server. Keep three results apart: done, refused (the server answered with a reason: show it, and the next try is a new one), unknown (no answer). On unknown, read the state again and wait for that reading before you answer the person. Never send a create a second time without looking for the first one, also when the person asks again with the same content. Say "could not confirm", not "failed".
- **An answer can arrive too late.** After sign-out, a change of server or lost access, it must change nothing and show nothing. Anything new that holds personal data is cleared in the same places the existing holders are: find them and add yours.
- **Web, Android and iPhone share their rules.** After you fix one, open the same file in the others (`src/renderer`, `mobile/android/src/core`, `mobile/ios/Core`). Fix the same defect there, or name the file that still has it in your answer.
- **A test must fail when the rule breaks.** For each rule in the request, break that rule in the code, see one of your tests fail, and put the code back. A rule you can break with everything green has no test yet.
- **A merge without conflicts can still be broken.** On the merged commit, run the types and the tests of every file that both sides touched before you call it ready.

### Where this project differs from the house standard

| House rule | Here | Why |
| --- | --- | --- |
| pnpm | npm | Tucano ships `package-lock.json`, and we merge from it |
| Exact versions of dependencies | `^` ranges with the lockfile, exact for the standard's own tools | Same reason |
| `features/`, `platform/`, `shared/` | `src/core`, `src/server`, `src/renderer`, `src/shared` | Tucano's layout |
| Old code is formatted all at once, with no baseline for format | `oxfmt-legacy.json` keeps the old format | Merges from Tucano. Review in March 2027 |
| The hook and a `fix` script correct the code | Neither exists | The automatic fixes rewrite old files and break some |
| commitlint | `scripts/standard/commit-message.ts` | It skips what a merge from Tucano brings |
| `type-check` and `test:coverage` scripts | `typecheck`, and no coverage threshold yet | Names from Tucano. Coverage has not been measured |

## Agent skills

### Issue tracker

Use the GitHub Issues tracker of this fork via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five standard Matt Pocock triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Use a single context with `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.
