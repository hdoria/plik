# iPhone CI when GitHub has no Mac

Mobile runs on GitHub first. If GitHub fails to allocate a hosted runner for iPhone (Core) twice, CI rerun can use one Codemagic Mac mini M2 in place of the last GitHub retry. The Mac runs `swift test` and the app type check with a 20-minute limit. It needs no signing certificate.

## Enable the fallback

1. Connect this repository through the [Codemagic GitHub App](https://github.com/apps/codemagic-ci-cd). Add the app in Codemagic and use the repository's `codemagic.yaml`. Leave automatic triggers and schedules off. Keep this app free of signing keys and secret groups.
2. Use a personal Codemagic account and leave billing disabled. The [free allowance](https://docs.codemagic.io/billing/pricing/) covers 250 M2 minutes per month across the account. If Codemagic refuses a build because the allowance is exhausted (HTTP 402), CI rerun uses the last GitHub retry.
3. Under GitHub repository **Settings → Secrets and variables → Actions**, add the [Codemagic API token](https://docs.codemagic.io/rest-api/codemagic-rest-api/#authentication) as the repository secret `CODEMAGIC_API_TOKEN`. Use an account with access to this app and permission to list and start builds.
4. Set the repository variable `CODEMAGIC_APP_ID` to the app ID from the Codemagic app URL. Remove the variable to disable the fallback. Without both values, CI rerun keeps the existing GitHub retries.

## Read the result

The workflow on the default branch checks the runner annotations on both attempts. Only current pushes to main and open, same-repository PRs with the same Codemagic configuration as main qualify. A failing test, a superseded run or a fork cannot trigger a Codemagic build.

Codemagic builds the source branch and checks the requested head SHA before running Swift. It reports a [separate check on that commit](https://docs.codemagic.io/yaml-notification/github-checks/). The original GitHub job stays cancelled. Leave the conditional check optional in branch protection.

CI rerun links to the build in its log. If a request loses its response, it looks for the build labeled `iphone-<full commit SHA>`. If the result is still unknown, check that label in Codemagic before retrying CI rerun. An existing build for the commit is reused.
