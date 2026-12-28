# CI

## When it runs

`ci.yml` runs on ready PRs, [merge groups](#merge-queue) and pushes to
`main`. On unlabelled drafts, `effect-check.yml` checks Effect, migrations,
format and the latest push's source files (all changed sources without a
previous head). Only `remote-babysit` starts full Draft CI on the current
head and later pushes. Other labels cannot cancel it or replace "CI passed".

## Draft CI or local checks

Use `pnpm run pr:ship` on drafts and `pnpm run pr:push` for updates to ready
PRs. Remote mode runs local review first. Once it passes, the command puts
the PR in draft, adds the label and runs project checks alongside Draft CI.
It verifies both review and CI before sign-off, readiness and
[queueing](#merge-queue). On exit 2, repeat after Draft CI passes.

Check the mode with `pnpm run pr:ready mode`. Public repos with active CI
use remote mode. Elsewhere or with `--local`, checks and review run locally.

Customized instances run `pnpm run memex:sync check-publish` after integration
for the change log and affected black-box checks. The
[change guide](../../.agents/core/development/memex-change.md) uses local
checks on public forks without hosted CI.

## Local review locks and rendering passes

`pnpm run verify:ui --changed` checks affected landing tabs before review.
Use `--plan` for scope. Omit `--changed` to capture both sections.
`.cache/ui-evidence/landing/evidence.md` covers offline fixtures. PR CI
attaches them. They supplement live UI evidence. Concurrent reviews in
one checkout wait and check the saved result. `pnpm run pr:timings`
shows local intervals for HEAD. Add `--ci` for GitHub start delays and
durations. Intervals overlap.

Mobile review and publication benchmarks share the Ripsaw job
`ci-local-project` with `--max-job 1`. Run them outside other jobs. Without
Ripsaw start only one at a time. Skips and cache hits take no place.
Manual `benchmark` and `benchmark:update` runs use ordinary Ripsaw jobs.
Test servers use `machine-lock.mjs` to reserve a folder and ports.

The [benchmark](testing.md#rendering-benchmark) skips the landing UI folder
and the pricing files in `testing/performance.project.mjs`'s exclusion list.
See the linked guide for reuse of local and hosted evidence and the
`RENDER_BENCHMARK` options.

## Instruction checks

`pnpm run prepare` installs the shared Git hooks from a primary or linked
checkout. It preserves custom hooks and custom hook paths. When using your
own hooks, run `node scripts/dev/memex-instructions.mjs --check-index`
before committing, including deletion-only changes.

`pnpm run check:instructions` runs in the fast checks. It rejects personal
files and checks which repository owns project guides. On an initialized
fork it compares core instructions in the index with the pinned upstream
commit. Keep that Git object available in the checkout used for checks.
[Custom instructions](../../EXTENDING.md#custom-instructions) describes the
extension locations.

## Jobs

The plan job reads the SQL [migration order](database.md#migrations) from Git
history. It includes the order in the app, browser and live start keys and
passes it to the jobs that use shallow checkouts.

- **Checks** runs `ci:checks:fast` without lint (`MEMEX_CHECK_CONCURRENCY=4`,
  `MEMEX_SKIP_LINT_IN_FAST_CHECKS=1`), while
  **Lint (ci-client)** and **Lint (ci-workspace)** run `scripts/checks/lint.sh`
  directly (with `check:ui` on `ci-workspace`). Checks cover
  types across the app, its tests, the client build configuration, the UI
  end-to-end scenarios, the SDK, scripts, agent hooks and lint plugins, plus
  multi-threaded React Compiler coverage, generated agent plugins, coss CSS,
  vendor source, template paths, the black box coverage manifest,
  [file sizes](#file-sizes) and [unused code](#unused-code). Lint runs the React
  Compiler rule only for the mobile app and the test files, which
  `check:react-compiler` does not cover. [UI patterns](ui-patterns.md) describes
  the separate visual review and evidence required in UI pull requests.
  Locally, `ci:checks:fast` runs each root `check:<name>` and
  `check:<name>:tests` script, two at a time, including `check:lint`, and prints
  each script's output as one block. All scripts run even after an earlier
  failure. Scripts with another second part (such as `check:ext:watch`) do not
  run, and `:tests` typechecks already cover app, server and mobile sources. The
  `ci:checks:fast` regex and `scripts/ci/left-out-checks.mjs` list exclusions
  and must match (`scripts/ci-check-selection.test.ts`).
- **Script tests** runs `test:scripts` across two parallel shards (`1 of 2` and
  `2 of 2`), starting the heaviest test file first.
- **Build the test backend** builds stale `runtime` and `web` parts in parallel
  one time, and saves the build under a key of the hashes of both parts. The
  browser tests and live start wait for that build. The backend test shards use
  it when it exists. Otherwise they build only the `runtime` part, which takes
  seconds, and do not wait. The job does not run when a build with that key
  exists, or when the browser tests and live start already passed. One exception is a push to `main` without a cache of the
  backend programs. The job then saves only those. On the
  first attempt of a run, the job first restores the newest build of the same
  runtime part, or else of the same platform, and builds only the parts whose
  hashes differ (`staleParts` in `testing/e2e/scripts/namespace-build.mjs`).
  With `--no-old-parts`, the build deletes the older folders of each part, so a
  restored cache does not grow. A push to `main` saves its build also when the
  tests do not run again, because a pull request can restore only its own
  caches and those of `main`. The same job saves the native programs of the
  backend when `main` has no cache of them, and the React Compiler results of
  the web build. Pull requests, distribution builds, staging artifacts and the
  rendering benchmark (when enabled) restore those results, so they compile only
  changed files. When the build job failed, its re-run builds from clean. Before
  the save, the job fails when the hashes in the build are not the ones in the
  key. The steps are in the local action `.github/actions/test-build`, and a
  change to it runs the test jobs again.
- **Distribution builds** builds the extension, the mobile JavaScript bundles,
  the Obsidian plugin, the provider runtime, the SDK and the agent plugins. It
  builds only those whose inputs differ from the base branch, two at a time,
  without credentials. `scripts/ci/build-distributions.mjs` holds the inputs
  and commands. To make the same selection locally, run
  `node scripts/ci/build-distributions.mjs --base "$(git merge-base origin/main HEAD)"`.
  The job does not run when nothing changed or when the same inputs passed
  before. The test build covers the web app and the backend, and the release
  workflows build the native iOS and Android apps.
- **Self-hosted release** tests [an installed server](testing.md#self-hosted-release-test)
  with the real extension when an input of self-hosted Memex changes.
- **Tests** and **Backend tests** split `test:app` after `plan` into eight
  client shards, three server unit shards, one mobile/provider shard and
  five isolated backends without the web app. Serial tests run on shard 5.
  `record-test-weights.mjs` updates `scripts/ci/test-weights.json` for
  balancing. Local `pnpm run test:app` runs all suites.
- **Browser tests**, **Live start**, and **Browser tests and live start** run
  three parallel browser shards (`test:browser --shard=1/3` through `3/3`,
  `E2E_WORKERS=2`, cached Chromium via `.github/actions/playwright-cache`) and
  `test:live-start` in parallel against clean backends. The **Browser tests and
  live start** gate job (`browser`) waits for all four, fails if any fails,
  saves pass markers only on full success, and keeps the head commit job name
  expected by `scripts/pr-ready-evidence.ts` and
  `scripts/ci/browser-skip-blocked.sh`. `scripts/ci/browser-scenarios.mjs` lists
  the scenarios and why each runs without a provider key.
- **Rendering benchmark** measures the dashboard at 1280 and 390 px when
  a pull request changes a rendering input. The job saves the results as
  an artifact. A layout error, an invalid run or an incompatible baseline
  fails the job. A `REVIEW` flag alone does not fail it. The baseline comes
  from Linux. On a Mac, returning to the top of the dashboard can trigger
  style recalculation flags at either width even on unchanged code.
  See [benchmark settings](testing.md#rendering-benchmark).
- **CI passed** fails unless each job passed, or was skipped for files that
  already passed.

On marking a labelled draft ready, **Checks**, **Lint** and **Rendering
benchmark** can share the latest Draft CI pass. All three and **CI passed**
must have passed for this PR, head and merge commit. Forks, manual reruns
and changes to either branch require fresh checks. Benchmark evidence stays
on the draft run.

Other jobs reuse matching input hashes from `scripts/ci-inputs.ts` and
`scripts/ci-inputs.project.json`. `scripts/ci/job-inputs.ts` gives each app
suite its own hash and excludes unrelated tests from browser and live start.
Rerun all jobs to ignore earlier passes.

Run **Staging Artifacts** manually to package the selected branch without
deploying it.

## Contributor check

`pnpm run pr:check` (`scripts/pr-check.ts`) is the one command for a
contributor before a pull request. It needs no AI login, sign-off, private
credential or deployed app. Its base is the merge base with the default
branch of the `upstream` remote, or of `origin` without `upstream`, after a
fetch, and each check gets it in `MEMEX_PUBLISH_BASE`. It selects jobs with
the input rules of `scripts/ci-inputs.ts`, as `pr:ship` does, but it ignores
`hostedOnly`: the app tests, the browser tests and the live start run when
their inputs changed. It also runs Gitleaks with the version, checksum and
options of `secret-scan.yml`. It stops at the first failure and prints each
job that did not apply.

The command runs on macOS and Linux, also for a change of the mobile app. The
fast checks have the types and lint of the app, and `test:app` has its unit
tests. From `ci:local:project` it runs the rendering benchmark when enabled, the
customization checks of an instance and the import check of the share receptor.
After those it builds the affected distributions, as the hosted job does.
It does not run the [local mobile review](release-pipeline-mobile.md#local-mobile-review),
which needs a Mac with Xcode, a simulator and provider keys. When the branch
changes an input of that review, the output says that a maintainer still runs
it. The output also names the agent review. A new part of `ci:local:project`
fails `scripts/pr-check.test.ts` until `pr:check` runs it or names it.

`pr:ship` and `pr:push` stay the maintainer commands and run all of
`ci:local:project`. "Build staging component artifacts" is not a required check
and does not run.

## Pull requests from forks

All public pull request checks run on GitHub's runners (`CI_RUNNER` and
`BLACK_BOX_RUNNER` are `ubuntu-latest`). A fork gets a token that can only
read and no secret. The repository setting asks a maintainer to approve the
workflows of a first-time contributor. Later pull requests of that person run
at once. This approval only starts the checks and does not accept the change.
Unlabelled drafts run Gitleaks and `effect-check.yml`. Ready pull requests and
drafts with `remote-babysit` run `ci.yml`, which includes `check:effect` (and
`effect-check.yml` skips `remote-babysit` drafts). Hosted agent review is off
(`AGENT_REVIEW` is `off`).

[Contributing](../../CONTRIBUTING.md#what-happens-after-you-open-it) describes the
review for the contributor. A maintainer:

1. Accepts the intent of the change, or explains why not.
2. Runs the agent review locally with their own models after the required checks
   pass, and the [local mobile review](release-pipeline-mobile.md#local-mobile-review)
   when `pr:check` names it.
3. Posts one consolidated review that separates required fixes from
   suggestions, and checks the fixes again. The single round waives no check.
4. Can offer to finish leftover mechanical fixes with the consent of the author.
   The commits keep their author, and a new pull request links to the original.
   Questions of design or scope go back to the author.
5. Approves the last commit and adds the pull request to the merge queue.

## Merge rules

The ruleset "main: checks" requires a PR, the [merge queue](#merge-queue)
and three GitHub Actions checks on the latest commit: "CI passed", "Gitleaks"
and "PR intent". It blocks force pushes and deletion. Nobody can bypass it.
The branch can be behind `main`. The shipping commands merge `main` only to
resolve a conflict because each merge invalidates the review and checks.

Since 24 December 2026 the "main: review" ruleset is off. Maintainers can
ship their own reviewed changes without another maintainer's approval.
Keep a PR in draft until it is ready to merge.

The checks do not prove that an external pull request is safe. The workflows
of a returning contributor run with no approval, and a pull request can change
a workflow so that a job with the name of a required check passes. A
maintainer reads each workflow change of an external pull request before
adding it to the queue.

## Merge queue

GitHub tests each PR with the latest `main` and the PRs ahead of it. For
`main`, CI, Gitleaks and PR intent run on pushes to `gh-readonly-queue/main/**`.
The queue bot pushes those commits even when `GITHUB_TOKEN` suppresses
`merge_group`. Include queue pushes in any new required check. A failed
PR leaves the queue.

`auto-merge.yml` requests a merge when a maintainer opens or reopens a ready
PR or marks a draft ready. It requires a matching local review sign-off,
a PR author in `TEMPLATE_MAINTAINERS` and a branch in this repository
targeting the queue on `main`. It runs only code from the base branch.
Queue checks verify the sign-off again for automated entries.

GitHub does not queue a PR on that request alone. So `pr:ship` and `pr:push`
do the same sign-off check, then request the merge with your `gh` login. Exit
code 0 means that the PR is in the queue or merged, that the base has no queue
or that your login cannot merge. On 3, the merge is requested: wait for the
checks, then confirm with `pnpm run pr:queue`. On 1, fix the cause first.

Never use `--admin`. The queue makes a merge commit. Confirm the merge
before deployment or cleanup.

## File sizes

A large file fills the context of an agent and hides how much its parts depend
on each other. `check:file-size` stops a new file over 20,000 bytes and the
growth of a larger one. `scripts/baselines/file-size.json` has the accepted
sizes. Oliver accepted the sizes of 2026-12-13, because a split of each file at
once is a refactor of the whole application.

So that the files still get smaller, a branch that changes a large source file
must reduce it, and `check:touched-file-size` fails when it does not. The check
skips moves with no change, generated files, files of the template, and the few
settings files that a tool reads whole, which the script lists. When a
config/manifest file (not source code, such as `template-version.json`) trips
the limit as entries are added, mark it `linguist-generated` in `.gitattributes`
with a one-line comment without asking and note it in the handoff.

## Unused code

`check:knip` runs Knip on each workspace. It fails for each unused file,
export, type or dependency that `scripts/baselines/knip.json` does not list,
and for each listed finding that is gone. Run
`pnpm run check:knip --prune-suppressions` to remove the gone findings. Only a
person adds findings to the baseline, with `--suppress-all`. A file that a tool
loads by its path needs an entry in `knip.jsonc`, next to the name of that
tool.

## Tests that do not run here

A job of `ci.yml` gets no secrets, because it runs the code of the pull
request. A test that needs a provider key therefore cannot run in it.
`scripts/ci/left-out-tests.mjs` lists each hook and backend test that is left
out, with its reason. Each job prints its part of that list, and fails when an
entry names a test that does not exist.

A backend test can save a page by its URL here when the page has a
[recording](../../testing/e2e/captures/README.md#public-web-pages): the fake
OpenRouter answers the check of the page, so the save needs no key. A browser
scenario that only needs a saved page uses `saveCapturedPagesFromTwoDomains`.
Tests that need a real provider stay in the full suite.

Daily on `main`: the [full suite](e2e-testing.md#the-daily-black-box-suite)
and [phone tests](release-pipeline-mobile.md#full-phone-tests).

Three template workflows post to Slack through incoming webhooks. Each one
logs a line and sends nothing when its secret is not set:

- `main-ci-alert.yml` runs after each CI run, and posts when CI fails on a push
  to the default branch. Secret: `MAIN_CI_WEBHOOK_URL`.
- The report job of `black-box-schedule.yml` posts a summary of each scheduled
  full run on `main`. Secret: `BLACK_BOX_WEBHOOK_URL`.
- `repo-activity.yml` posts repository activity. Secret:
  `SLACK_REPO_ACTIVITY_WEBHOOK_URL`.

`MAIN_CI_WEBHOOK_URL` and `BLACK_BOX_WEBHOOK_URL` are organization secrets of
`memexgarden`. `SLACK_REPO_ACTIVITY_WEBHOOK_URL` is a secret of this
repository, because each repository posts to its own channel.

### Repository activity in Slack

`repo-activity.yml` runs `scripts/repo-activity.ts`, which posts to the Slack
channel of this repository for these events only:

- A pull request opens, also as a draft, or reopens.
- A pull request closes. The message tells a merge from a close without a
  merge.
- A release is published.

It is separate from `ci.yml` and does not change it. The workflow uses
`pull_request_target`, so a pull request from a fork also gets a message. That
event gives the job the secret, so the job checks out only `scripts` and
`.nvmrc` from the default branch. It never checks out the code of the pull
request or the release tag.

To set it up, create a Slack app for this repository with the
`incoming-webhook` bot scope. Enable incoming webhooks and select the activity
channel of the project. Save the URL in the Actions secret
`SLACK_REPO_ACTIVITY_WEBHOOK_URL` of this repository.

## Runners

The variable `CI_RUNNER` names the runners of `ci.yml`. Without it, the jobs run
on GitHub's runners. Jobs on self-hosted runners share a disk, so a job that
gets a secret or a token that can write stays on GitHub's runners. The agent
review is such a job, and [its document](agent-review.md) has the details.

## Differences from the template

- [App tests](#jobs) use 17 runners without waiting for the test build.
- On pushes to `main`, `.github/actions/setup-ci-deps` saves two pnpm stores.
  `Checks` saves the full workspace. `Lint (ci-client)` omits provider CLIs
  for client lint and tests. Both use a frozen lockfile and share
  `lockfile-verified.jsonl`.
- [Build jobs](#jobs) rebuild stale backend parts in parallel, verify the
  cache key and save builds and native tools on `main`. They also check
  changed distributions before merge.
- The plan job finds markers with `.github/actions/memex-find-markers`.
- `check:secrets` runs the template's secret check on the commits of the
  branch through `scripts/checks/check-secrets.ts`. That script finds the base
  as the format check does, also from `master`, and fails without one. The
  template's check passes when it finds no `main`.
