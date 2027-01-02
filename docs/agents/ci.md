# CI

## When it runs

`ci.yml` runs on every PR, [merge groups](#merge-queue) and pushes to `main`.

- **Unlabelled drafts** run `draft-checks.yml` (Effect, migrations, formatting,
  changed-source lint, server and script types, affected script tests),
  `effect-check.yml` (file sizes, UI, React Compiler, extra lint), and a reduced
  `ci.yml` run (`Draft checks`: plan, Checks and affected app tests). Its gate is
  `Draft checks passed`, never `CI passed`. It skips lint, script tests, test
  build, distributions, self-hosted release, extension groups, landing page
  evidence, browser tests and live start.
- **Ready PRs** (`CI for ...`) and **`remote-babysit` drafts** (`Draft CI`) run
  the full set, reuse earlier markers and emit `CI passed`. Adding
  `remote-babysit` cancels both quick workflows. Other labels are ignored
  (`Ignored label`) and cannot cancel active runs or replace `CI passed`.
- **Merge queue** (`gh-readonly-queue/main/**`) and **`main`** runs execute the
  full set and emit `CI passed`. Queue runs test only what `main` gained since
  the PR passed.

## Draft CI or local checks

Use `pnpm run pr:ship` on drafts and `pnpm run pr:push` for updates to ready
PRs. After any needed merge of `main`, both modes run `ci:local:affected` and
the local review in parallel before pushing or starting CI. If either fails,
both finish so the review result stays saved for incremental follow-up and all
problems are reported in one run. Once both and the project checks pass, remote
mode puts the PR in draft, adds the label and pushes. It verifies both review
and CI before sign-off, readiness and [queueing](#merge-queue). On exit 2,
repeat after Draft CI passes.

Check the mode with `pnpm run pr:ready mode`. Public repos with active CI
use remote mode. Elsewhere or with `--local`, checks and review run locally.

The pre-push hook refuses a plain push to a ready PR and a push to the Memex
repository without a saved pass of `ci:local:affected`. Forks,
`affected-tests/*` branches, deletions, tags and commits on `main` need none.
Passed unit test files run again only when affected or with `--fresh`.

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

Local checks no longer run phone tests, the rendering benchmark or full script
tests. Manual `benchmark` and `benchmark:update` runs use ordinary Ripsaw jobs.
Test servers use `machine-lock.mjs` to reserve a folder and ports.
The [benchmark](testing.md#rendering-benchmark) skips the landing UI folder
and the pricing files in `testing/performance.project.mjs`'s exclusion list.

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

The plan includes [migration order](database.md#migrations) for shallow
checkouts. On a PR to `main`, each app and browser suite compares its inputs
with a recent full pass on `main`. A merge queue entry compares them with the
merge commit that passed CI on its PR, so it tests only what `main` and the
entries before it added. The selection follows dependencies in both
revisions. An empty selection skips the job. Missing
proof, uncertain scope and manual reruns use full suites. Full passes save
`<suite>-passed-<hash>` markers; selected passes save separate
`<suite>-selected-<hash>` markers. PRs and the merge queue can skip a suite
with either marker for the exact input key. Pushes to `main` accept only full
markers, so `main` runs full suites whenever the queue ran partially, and only
full markers on `main` serve as baselines for PRs. A recent browser failure
requires fresh browser proof.

- **Checks** runs `ci:checks:fast` with four workers and separate client and
  workspace lint jobs. Locally it runs two checks at a time including lint.
  See [file sizes](#file-sizes), [unused code](#unused-code) and
  [UI patterns](ui-patterns.md).
- **Script tests** runs `test:scripts` across two parallel shards (`1 of 2` and
  `2 of 2`), starting the heaviest test file first. Locally, `ci:checks` runs
  only `test:scripts:affected`, the script tests that a change can reach.
- **Build the test backend** builds stale `runtime` and `web` parts in parallel
  and caches the result by both hashes via `.github/actions/test-build` (changes
  to that action rerun tests). Browser tests and live start wait for it; backend
  test shards use it when present or build only `runtime` without waiting. It
  skips when cached or when no selected job needs it, except on `main` without
  cached backend programs. Attempt 1 restores the newest
  matching runtime or platform cache, rebuilds only stale parts (`staleParts` in
  `testing/e2e/scripts/namespace-build.mjs`), and drops old folders with
  `--no-old-parts`; reruns build clean. Pushes to `main` save the build, native
  backend programs and React Compiler results (reused by PRs, distribution builds
  and staging artifacts). Before saving, it verifies the built hashes match the
  key.
- **Distribution builds** builds the extension, the mobile JavaScript bundles,
  the Obsidian plugin, the provider runtime, the SDK and the agent plugins. It
  builds only those whose inputs differ from the base branch, two at a time,
  without credentials. `scripts/ci/build-distributions.mjs` holds the inputs
  and commands. To make the same selection locally, run
  `node scripts/ci/build-distributions.mjs --base "$(git merge-base origin/main HEAD)"`.
  It skips unchanged and passed inputs. The test build covers the web app and
  the backend. The release workflows build the native iOS and Android apps.
- **Self-hosted release** tests [an installed server](testing.md#self-hosted-release-test)
  with the real extension, only when the self-hosted setup changes.
- **Extension** runs [affected test groups](e2e-testing.md#extension-groups-of-a-pull-request).
- **Landing page evidence** runs on full PRs (never reduced drafts, `main` or
  the merge queue) via `.github/actions/landing-evidence`. It runs
  `scripts/dev/ui-plan.mjs` first, installs nothing if unchanged, and otherwise
  verifies changed sections and uploads the artifact.
- **Tests** and **Backend tests** split a full `test:app` run into eight
  client shards, three server unit shards, one mobile/provider shard and
  five isolated backends without the web app. Serial tests run on the last shard.
  `record-test-weights.mjs` updates `scripts/ci/test-weights.json` for
  balancing. Local `pnpm run test:app` runs all suites.
- **Browser tests**, **Live start**, and **Browser tests and live start** run
  up to three parallel browser shards (`test:browser --shard=1/3` through `3/3`,
  `E2E_WORKERS=2`, cached Chromium via `.github/actions/playwright-cache`) and
  `test:live-start` in parallel against clean backends. The **Browser tests and
  live start** gate job (`browser`) waits for the selected jobs, fails if any fails,
  saves pass markers only on full success, and keeps the head commit job name
  expected by `scripts/pr-ready-evidence.ts` and
  `scripts/ci/browser-skip-blocked.sh`. `scripts/ci/browser-scenarios.mjs` lists
  the scenarios and why each runs without a provider key.
- **CI passed** fails unless each job passed, or was skipped for files that
  already passed. Reduced unlabelled draft runs emit **Draft checks passed**
  instead and verify only **Checks** and the four app test suites.

**Checks** and **Lint** can share the latest full PR pass on attempt 1: after
`Draft CI` when a labelled draft becomes ready, or in the merge queue when the
queue commit has the same parents and tree as the tested merge commit. Both
jobs and **CI passed** must have passed for this PR, head and merge commit.
Forks, reruns, newer reduced or failed runs and branch changes run fresh checks.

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

The command runs on macOS and Linux, including for mobile app changes. Fast
checks cover types and lint, `ci:checks` adds `test:scripts:affected` when script inputs
change, and `test:app` covers unit tests. It runs instance customization checks
(`memex:sync check-publish`), the share receptor import check and affected
distribution builds. It omits the daily rendering benchmark and names the
maintainer-only checks (native mobile review, self-hosted release test and
agent review). A new part of `ci:local:project` fails `scripts/pr-check.test.ts`
until `pr:check` handles it.

`pr:ship` and `pr:push` stay the maintainer commands: after any needed merge of
`main`, they run `ci:local:affected` and the local review in parallel, then
`ci:local:project`, then push. With `--local`, the full local checks run first.
"Build staging component artifacts" is not a required check and does not run.

With more than 80 affected client test files, `ci:local:affected` runs them on
GitHub: after the secret scan it pushes the files of `HEAD` to a temporary
`affected-tests/*` branch (`affected-tests.yml`) and deletes it after the run.
In a public repository anyone can see that branch. If GitHub gives no result,
the directly affected tests run locally.

## Pull requests from forks

All public pull request checks run on GitHub's runners (`CI_RUNNER` and
`BLACK_BOX_RUNNER` are `ubuntu-latest`). A fork gets a token that can only
read and no secret. The repository setting asks a maintainer to approve the
workflows of a first-time contributor. Later pull requests of that person run
at once. This approval only starts the checks and does not accept the change.
Unlabelled drafts run Gitleaks, the quick checks and reduced `ci.yml`
(`Draft checks`). Ready pull requests and drafts with `remote-babysit` run full
`ci.yml`. Hosted agent review is off (`AGENT_REVIEW` is `off`).

[Contributing](../../CONTRIBUTING.md#what-happens-after-you-open-it) describes the
review for the contributor. A maintainer:

1. Accepts the intent of the change, or explains why not.
2. Runs the agent review locally with their own models after the required checks
   pass. For a risky change of the mobile app, `pnpm run review:mobile` runs the
   [phone tests](release-pipeline-mobile.md#local-mobile-review).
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

GitHub tests each PR with the latest `main` and the PRs ahead of it. Attempt 1
reuses the PR's passed **Checks** and **Lint** when the queue commit matches
that tested merge commit's parents and tree. For `main`, CI, Gitleaks and PR
intent run on pushes to `gh-readonly-queue/main/**`.
The queue bot pushes those commits even when `GITHUB_TOKEN` suppresses
`merge_group`. Include queue pushes in any new required check. A failed
PR leaves the queue.

`auto-merge.yml` requests a merge when a maintainer opens or reopens a ready
PR or marks a draft ready. It requires a matching local review sign-off,
a PR author in `TEMPLATE_MAINTAINERS` and a branch in this repository
targeting the queue on `main`. It runs only code from the base branch.
Queue checks verify the sign-off again for automated entries.

Because GitHub does not queue on that request alone, `pr:ship` and `pr:push`
verify sign-off and request the merge with your `gh` login. Exit 0 means the
PR is queued or merged, the base has no queue, or your login cannot merge.
On 3, wait for checks and confirm with `pnpm run pr:queue`. On 1, fix the
cause first. Never use `--admin`; the queue makes a merge commit. Confirm
the merge before deployment or cleanup.

## File sizes

A large file fills the context of an agent and hides how much its parts depend
on each other. `check:file-size` stops a new file over 20,000 bytes and the
growth of a larger one. `scripts/baselines/file-size.json` has the accepted
sizes. Oliver accepted the sizes of 2026-12-13, because a split of each file at
once is a refactor of the whole application.

So that files get smaller, a branch that changes a large source file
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

Daily on `main`: the [full suite](e2e-testing.md#the-full-black-box-suite)
(also before each release), [phone tests](release-pipeline-mobile.md#full-phone-tests) and the
[rendering benchmark](testing.md#rendering-benchmark).

Three template workflows post to Slack webhooks. Each one
logs a line and sends nothing when its secret is not set:

- `main-ci-alert.yml` runs after each CI run, and posts when CI fails on a push
  to the default branch. Secret: `MAIN_CI_WEBHOOK_URL`.
- The report job of `black-box-schedule.yml` sums up each scheduled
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

It is separate from `ci.yml` and uses `pull_request_target` so fork PRs also
post. Because that event exposes the secret, the job checks out only `scripts`
and `.nvmrc` from the default branch, never PR or tag code.

Setup: create a Slack app with the `incoming-webhook` bot scope, enable
incoming webhooks for the project's activity channel, and save the URL in
`SLACK_REPO_ACTIVITY_WEBHOOK_URL`.

## Runners

The variable `CI_RUNNER` names the runners of `ci.yml`. Without it, the jobs run
on GitHub's runners. Jobs on self-hosted runners share a disk, so a job that
gets a secret or a token that can write stays on GitHub's runners. The agent
review is such a job, and [its document](agent-review.md) has the details.

## Differences from the template

- [App tests](#jobs) use up to 17 runners without waiting for the test build.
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
  template's check passes when it finds no `main`. The push hook runs it for
  each pushed branch,
  and `SKIP_SECRET_CHECK` skips only the check of a commit, never this one.
