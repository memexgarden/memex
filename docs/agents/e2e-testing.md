# UI end-to-end tests

These rules bind everything under `testing/e2e/`: the web, extension and
native mobile black box suites. The [README](../../testing/e2e/README.md) says
how to run them. The [testing guide](testing.md) applies first.

The purpose of these suites is to verify real user workflows through the
visible application UI, so that the product can be refactored or rewritten
against them. Database and network evidence may strengthen a test, but never
replaces the UI interaction under test.

## Real data

- Expected titles, bodies, identities, metadata and search results come from a
  recorded real response, a real public web page or text that the app showed.
  Never invent them. The only exception is a page that we wrote for a site that
  forbids copies, as below.
- The backend under test does not call external APIs, except in the
  [full suite](#the-full-black-box-suite). It answers from recordings, as
  [External APIs](testing.md#external-apis) says.
- The next rule covers the web and extension tests, not the native phone tests.
- A test that saves, highlights or extracts a public web page opens a saved
  copy of the real page. The backend and the test browsers get
  [recordings](../../testing/e2e/captures/README.md#public-web-pages), because
  live pages change, show ads and limit the requests of the suite. Choose a
  page whose licence allows a public copy.
- X, Reddit and the other social and chat sites forbid copies. A test that
  needs a page of theirs gets a page that we wrote, with the structure that the
  extension reads. `testing/e2e/social-pages.ts` and `site-copies.ts` serve
  these pages at the address of the site. Their text is ours, so a test may
  expect it. No test opens these sites live, because their pages change and
  refuse automated browsers. Add a page there when a site has none.
- YouTube also forbids copies. The extension tests get our own
  [stand-in](../../testing/e2e/extension/youtube-stand-in/README.md) at its
  address. Never open the real YouTube in a test that blocks a release.
- A missing recording or an unavailable page is a failure. Never invent a
  response, and never change an expectation to match invented data.
- Error texts in expectations are the app's real text, copied from an observed
  run (`trace.md`), never guessed.
- Use neutral, stable public pages, for example MDN reference pages. Never use
  politically charged content.
- Never write to production, and keep production data out of the repository.

## Isolation

- Run only against an isolated backend namespace (`pnpm run e2e:ns`) or the
  harness's own provisioning (`test:e2e:extension`). Never against the
  developer's stack (`.cache/native-backend`, port offsets 0 and 100), never
  with `db:reset`, `db:start`, `db:stop` or a bare `pnpm dev`.
- Never stop, restart, `--refresh` or destroy a namespace you did not start.
  One agent per namespace and per extension profile.
- Only a recording session and the [full suite](#the-full-black-box-suite)
  need provider keys. They reach a namespace only through
  `.cache/e2e/<ns>/provider-keys.env`. Never print, echo or commit a key;
  check a key by prefix or hash only.
- Nothing resets the database. Isolation comes from a fresh account per test
  (fixtures), so a scenario never depends on another scenario's data and
  never assumes an empty instance (seeded public rows exist: filter by id or
  diff before and after). The [phone tests](../../testing/e2e/mobile/README.md)
  are the exception, because a sign-in is slow on a phone. The tests of one
  worker share one account, and its fixture empties the library before each test.
  A run that deletes its accounts still uses a new account per test.
- Test builds set `MEMEX_DISABLE_SENTRY=1`; never report test errors to
  Memex's real Sentry.

## Scenario rules (black box)

1. The action under test goes through the UI along the regular path a real user
   takes. Never replace an add, save, search, tag, settings or other user
   action with an API, database or storage call, and never use alternative
   internal routes, legacy entry points, or shortcuts (such as internal
   extension pages instead of the real web auth sync or toolbar action) to
   complete a test or work around a failure or environment limitation. If the
   real user path is blocked by test setup, fix the setup or stop and report
   the test as blocked.
2. Prerequisite setup lives in `testing/e2e/fixtures.ts` (or the extension and
   mobile fixtures) and goes through application APIs. Setup never performs
   the tested action or creates its outcome.
3. Scenarios import only `e2e`, `@e2e-dev/*`, the fixtures and
   `page-objects/`. Never import `client/`, `server/` or `common/`, and never
   call `fetch()` in scenarios or page objects.
4. One shared page object per screen in `page-objects/`. Locate controls only
   by role, label or accessible text (never CSS, XPath, test IDs or
   coordinates). Page objects never call `expect`; scenarios never query raw
   elements. A control without an accessible name gets one in the product
   (`aria-label`), not a workaround in the test.
5. Prove every persistent mutation twice: a visible assertion AND an
   action-scoped persisted-state assertion (by the id the action created, or
   a before/after probe). A toast, a 200, or a row that already existed is not
   proof. Database and API reads are post-action evidence only.
6. Only auth scenarios use sign-up, log-in and log-out UI. Other web scenarios
   start signed in with `signIn()`; extension `signed-in/` scenarios reuse the
   run's profile. Never extract or hand-restore tokens.
7. Wait for observable conditions (`expect.poll`, locator assertions), never
   fixed sleeps. Check the destination page before checking that old elements
   disappeared.
8. Each stable workflow covers its main path (plus reload when persistence
   matters), each user-visible input rule (one value per equivalence group and
   the boundary edges) and its user-facing failures. Leave timing races and
   permutations to integration and unit tests.
9. Shared files (`fixtures.ts`, shared page objects): add new exports or
   methods; never change or remove existing ones that other scenarios use.
10. A scenario that proves a product bug stays in the suite, marked with the
    runner's `fail`/`fixme` facility and the reason; never weaken it to pass.

## Coverage manifest

- `black-box-coverage.json` maps each `client/src/features/` folder to named
  workflows (`covered` with scenario paths, or `unstable` with `issue` and
  `note`), or to `not-applicable` with a reason. There is no `planned` status:
  an uncovered workflow is `unstable` with a note.
- Update it in the same change as the scenario and run
  `pnpm run check:black-box-coverage`.
- Server-only areas are not listed; they are covered by backend integration
  tests.

## Running

- [When to run which tests](testing.md#when-to-run-which-tests) says what to
  run. Select files by path or `--grep`. Do not use `pnpm run test:e2e` for
  this, because it builds into `dist/`.
- A workflow is done when each case passed alone after its last change and
  one clean batch of its feature folder passed.
- `pnpm run ui-e2e:check` has no errors in your files.
- Stop (`down`) your namespace when you finish. Watch memory: pause runs while
  `memory_pressure` shows less than 20 % free.

## Failure handling

Classify a failure before changing anything: product defect, scenario or page
object defect, fixture or source defect, environment defect, harness defect or
transient provider failure. Fix the root cause, rerun the case, then rerun its
feature folder. Do not retry blindly, bypass the UI, switch to an alternative
or shortcut path to circumvent a failure, reset state speculatively or weaken
an assertion without proving the old one was wrong. A product fix follows the
bug-fix gate and is reported separately.

## The full black box suite

[Each release](release-pipeline.md) runs the full suite on the commit that it
ships, and a failure stops the release. `black-box-schedule.yml` also runs it
each day on `main`, and on request (`-f sha=<commit>` for an older commit of
`main`). Both call `black-box-run.yml`. A pull request and the merge queue run
only [affected extension groups](#extension-groups-of-a-pull-request) of it.
The project owns these workflows. `black-box-suite.yml` of the template is not used, because
it has no Memex backend.

Each group of `scripts/ci/black-box-groups.mjs` is one GitHub job with a test
backend of its own. `scripts/ci/run-black-box.mjs <group>` runs a group, also on
your computer. The `backend` group runs the backend tests that pull requests
leave out because they need a key. The same file lists what the suite leaves
out, and the report repeats that list.

Five web jobs run two workers each. Keep each folder in one group and list
the presets its scenarios read or copy in `testing/e2e/scripts/web-groups.mjs`.
Only the group with `prompt-templates` indexes the demo videos. Three extension
jobs each run two browsers. One splits the fresh installs and the other two
split the signed-in tests. The backend job starts no web app.

Android and iOS phone suites run daily in `release-daily.yml`
([full phone tests](release-pipeline-mobile.md#full-phone-tests)), not in
`black-box-schedule.yml`.

- **One at a time:** all runs share one Stripe test account, so a release waits
  for a run on `main` that started before it.
- **Key:** the secret `E2E_STRIPE_SECRET_KEY` (test mode) goes only to runs on
  `main` in `library` (Checkout) and `backend` (webhooks). A manual run on
  another branch has no key, so the scenarios that need it fail.
  Before the upload, a key in a text report is replaced by `[key]`.
  Any other file with a key is deleted, and the group fails. The `backend`
  group also needs the Stripe command line tool: its backend gets the webhook
  secret of `stripe listen`.
- **Cost:** no call to an AI provider. The
  [fake OpenRouter](testing.md#external-apis) answers in each backend.
- **Result:** one job joins the reports. It fails if a test fails, a group has
  no report, a part of a group ran no test, or a scenario file did not run. A run of one group, a run with
  `sha` and a release report only in their own summary.
- **Report:** after a full run of `black-box-schedule.yml` on `main`, a second
  job compares the report with the previous one. A failed run opens or updates
  one issue with the label `black-box-failure`, and the next passed run closes
  it. A separate job uses the test outcome even if reporting fails. Only that
  job can write issues. Only scheduled runs send the webhook.

### Live YouTube check

`live-youtube.yml` opens the real YouTube with the extension every four hours
and looks for the elements in
`common/src/features/social-media/utils/youtube-page-elements.ts` and for the
extension's own parts. It needs no playback. It never blocks a merge or a
release. Run it with `pnpm run test:live-youtube`.

- **Something is missing:** one issue with the label `youtube-live-check` and a
  Slack message name it. The next good check closes the issue.
- **YouTube blocks the browser:** the check proves nothing and its run fails.
  After a day without a good check it opens the issue too.
- **New selector:** when the extension starts to depend on another element of
  YouTube's page, add it to the list and to the stand-in first.

The extension also reports a missing element itself, from the browsers of
people on hosted Memex. Sentry has the error under
`youtube-element-missing-<name>`. PostHog has it as `error_happened` with that
name in `context`, for the accounts whose use is measured.

### Extension groups of a pull request

`ci.yml` runs `extension-fresh`, `extension-shared-1` and `extension-shared-2`
when a change can break them. **CI passed** fails when a selected group fails,
is cancelled or does not run. The groups need no key, so forks run them too, and
runs of different pull requests do not wait for each other.

- **Selection:** the tests reach the server over HTTP, so imports cannot show
  what they depend on. `scripts/ci/extension-inputs.ts` maps files to groups.
  A file that no rule names selects all three. Add a rule only for files that
  cannot change the result of a group. `scripts/ci-extension-selection.test.ts`
  fails when the extension or its server loads a file without a group.
  `node scripts/ci/plan-extension.ts --base origin/main` prints the groups of
  `HEAD`.
- **When:** in Draft CI (`remote-babysit`) and on ready pull requests, not on
  other drafts. A passed group saves a marker, so the ready run skips it for the
  same files, unless its last run on that commit failed. The merge queue runs only the groups that `main` and the entries
  before it affected since the pull request passed. Pushes to `main` run none,
  because each release runs the full suite.
- **Failure:** repair an unreliable test. Never add a retry, skip it or change
  the mapping to get past it. The run keeps the reports for seven days.
