# UI end-to-end testing

The rules are in [AGENTS.md](AGENTS.md). This file says how things work and
how to run them.

What lives here:

| Path                                                                       | What                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `scenarios/<feature>/<workflow>.e2e.ts`                                    | Web black-box scenarios (`@e2e-dev/web`)                                      |
| `scenarios/extension/{fresh-install,signed-in}/`                           | Extension scenarios (headless Chrome with the built extension)                |
| `mobile/<feature>/<workflow>.e2e.ts`                                       | Native mobile scenarios (`@e2e-dev/mobile`, iOS simulator)                    |
| `page-objects/`                                                            | One page object per screen (`page-objects/mobile/` for native screens)        |
| `fixtures.ts`                                                              | Prerequisite setup and read-only probes for the web and mobile suites         |
| `extension/`                                                               | Extension harness: Chrome provider, fixtures, helpers, `prepare.ts`, `run.ts` |
| `mobile/fixtures.ts`, `mobile/local-device-provider.ts`, `mobile/scripts/` | Native mobile harness                                                         |
| `scripts/backend-namespace.mjs`                                            | Isolated backend namespaces (`pnpm run e2e:ns`)                               |
| `black-box-coverage.json`, `coverage-plan/`                                | Coverage manifest and the per-area plans                                      |
| `project.ts`                                                               | Picks the target (namespace, explicit URLs, or PGlite)                        |

The runner is [`e2e`](https://www.npmjs.com/package/e2e) with `@e2e-dev/web`
and `@e2e-dev/mobile`. Its docs are in `node_modules/e2e/docs`. Install its
Chromium once with `pnpm run test:e2e:install`.

## Full local run

```sh
pnpm run test:e2e:full                 # everything; mobile only when it changed
pnpm run test:e2e:full --mobile        # force the mobile phase (--no-mobile: skip it)
pnpm run test:e2e:full --mobile-check  # only print the mobile decision
pnpm run test:e2e:full --max-browsers 8 --keep-up
```

[On `main`](../../docs/agents/e2e-testing.md#the-daily-black-box-suite) most run daily.
`run-full.mjs`:

1. Setup: runs `e2e:ns build`, then in parallel runs client, mobile, and `scripts/`
   unit tests and prepares each namespace: `harness` 1000, `library` 1100,
   `backend` 1300, `content` 1400, `ai` 1500, `search` 1600, `idle` 1800 (idle
   sleep after 1 min), `extension`, `nostripe` 3600 (no Stripe key). New
   namespaces get `provider-keys.env` as below. Running namespaces refresh;
   stopped ones, or ones whose launcher, namespace tool, `provider-keys.env`,
   or `.env` base hash (`<home>/full-run.json`) changed, run `down` + `up`.
   Schema changes still need manual `destroy`. The extension rebuilds only when
   the web part, origin, or key changed.
2. Main phase: each job starts as soon as its namespace is ready, capped at
   `--max-browsers` (default 8, `E2E_FULL_MAX_BROWSERS`; `backend` takes 2 for
   its 4 vitest workers): the five `scripts/web-groups.mjs` groups (2 workers
   each), the extension suite (`fresh-install` plus 4 `signed-in` shards),
   backend integration files on `backend`, idle sleep on `idle`, and the
   Stripe-free test on `nostripe`. Add new web folders to `scripts/web-groups.mjs`
   or the script refuses to start.
3. Mobile phase: runs after the main phase only if native app, shell JS, or
   mobile test inputs changed since the last passed mobile run
   (`.cache/e2e/mobile-last-run.json`, tracking commit and blob ids for
   `client/touchpoints/mobile/**` excluding docs/store/lint/type/test config,
   `testing/e2e/mobile/**`, `testing/e2e/page-objects/mobile/**`, and Metro
   imports from `client/src` and `common/src`). Web-only changes do not trigger
   it. Boots the Android emulator, builds or `--swap-bundle`s iOS (full build
   for plugins, assets, `app.config.ts`, `package.json`), rebuilds Android for
   any app change, then runs `run-parallel.mjs` on Android (`mobile2`), stops
   the emulator, and runs iOS on one simulator (`mobile`). Devices run one at a
   time to avoid CPU starvation (`E2E_FULL_IOS_SIMULATORS`,
   `E2E_FULL_ANDROID_SERIAL`, `E2E_FULL_ANDROID_AVD`).
4. Teardown: stops namespaces it started (`--keep-up` keeps them) and prints a
   summary table (step, seconds, status, counts, summary path, wall time, peak
   load, lowest free memory). Logs go to `.cache/e2e/full-run/<time>/`, web
   reports to `testing/e2e/.artifacts/full-<namespace>/`. Exits 1 on any
   failure. Ctrl-C stops every process group, emulator, and device daemon.

Measured 2026-12-08 without mobile: main phase ~230 s at 1-min load 15-20 on a
12-core Mac.

## Backend namespaces

A namespace is a full native-launcher stack (Postgres, PostgREST, Realtime,
Qdrant, object storage, core with auth, storage, functions and the self-hosted
web server, gateway, workers, provider runtime) with its own home in
`.cache/e2e/<ns>`, its own ports and its own copy of the runtime and web
builds. Program binaries are read from `.cache/native-backend/programs`, of the
primary checkout when a worktree has none. A namespace never touches the developer's stack or `dist/`.

```sh
pnpm run e2e:ns up <ns> --port-offset <N>   # create on first use, then start (and seed)
pnpm run e2e:ns status <ns>                 # launcher status of each service
pnpm run e2e:ns seed <ns> [--reseed]        # seed (or recreate) reusable test accounts
pnpm run e2e:ns env <ns>                    # URLs, log folder, credentials file (JSON, no secrets)
pnpm run e2e:ns run <ns> <files or folder>  # or --grep "<title>"; output in testing/e2e/.artifacts/<ns>
pnpm run e2e:ns down <ns>                   # stop, keep data (next up ~15 s)
pnpm run e2e:ns destroy <ns>                # stop and delete the home
pnpm run e2e:ns list                        # namespaces and their offsets
```

- `up` installs auth and storage packages; the first run builds `.cache/e2e/_build` (3-4 min) and prepares Postgres.
- `run` updates changed code in the stack and stops a stack it started (`--as-is` skips both). Other tools need `build` + `refresh <ns>`. Schema changes need `destroy` + `up`; `server/launcher/` changes need `down` + `up`.
- `E2E_NAMESPACE=<ns> pnpm exec e2e run --output testing/e2e/.artifacts/<ns> <files>` runs `--as-is` by hand. `E2E_BASE_URL` + `E2E_API_URL` + `E2E_ENV_FILE` target another stack; without either, `project.ts` falls back to in-process PGlite (`pglite/`), where account fixtures do not work.
- Parallel runs need separate `--output` folders; a `run` with new code fails while another run uses that namespace.
- Web workers: `pnpm run e2e:ns run <ns> --workers 2 <files or folder>` overrides the config default of 1. Two workers per namespace are safe because tests create fresh accounts, seeded accounts are read-only, and browser storage is isolated.

### Builds and refresh

Builds have two parts: `runtime` (`server/`, `common/`, build scripts) and `web` (`client/` excluding `client/touchpoints/mobile`, plus `common/`). `build` hashes tracked git blobs, modified/untracked files, `client/.env*`, build env vars, and Node version (ignoring tests and vitest configs) and rebuilds only changed parts into immutable folders under `.cache/e2e/_build/parts/` (`state.json` names the current one).

```sh
pnpm run e2e:ns build            # only changed parts (a few seconds when unchanged)
pnpm run e2e:ns build --web      # force web (--server: runtime)
pnpm run e2e:ns build --rebuild  # force both
pnpm run e2e:ns refresh <ns>     # copy newer parts into a running or stopped namespace
```

- One build runs at a time (`.cache/e2e/_build.lock`); waiting callers skip parts already rebuilt after their request.
- `refresh` and `up` copy finished parts without locking. `up --refresh` and `refresh --refresh` recopy all parts.
- New `web` parts swap live with no restart. New `runtime` parts restart only running `core`, `workers`, and `provider-runtime` (Postgres, Qdrant, Realtime, REST, object storage, and gateway stay up).

Measured 2026-12-08: no-op build 0.3 s (was 140-240 s), web-only 14 s, web `refresh` 0.7 s (no restart), runtime `refresh` 19 s vs 60 s for `down` + `up --refresh`.

### Ports

`--port-offset N` is a multiple of 100, at least 200 (0 and 100 are the
developer's stack); `up` refuses an offset another namespace owns or a busy
port. The web app and the API share one origin, `http://localhost:<3210+N>`;
the gateway is `http://127.0.0.1:<54321+N>`. Others: Postgres 54322+N, auth
9999+N, PostgREST 3050+N, Realtime 4080+N (internal 4050+N), Qdrant 6333+N,
object storage 7070+N, storage 8083+N, workers 8082+N, functions 18081+N and
8085+N, provider runtime 18084+N.

### Env, provider keys and secrets

Every namespace `.env` sets `MEMEX_LAUNCHER_ISOLATED_ENV=true` (ignores `server/.env.local`, `server/services/local/.env`, etc.) and sets `MEMEX_BACKEND_REPO_ROOT` to the namespace home. Order: defaults, `<home>/.env`, `provider-keys.env`, then test provider settings. `up` also writes `generated-secrets.env` (including `OPENROUTER_KEY_ENCRYPTION_KEY`).

Copy provider keys into `.cache/e2e/<ns>/provider-keys.env` (`KEY=value` per line) without printing:

```sh
NS=<ns>; F=.cache/e2e/$NS/provider-keys.env; touch $F; chmod 600 $F
grep '^STRIPE_SECRET_KEY=' server/.env.local >> $F                  # for payments
pnpm run e2e:ns down $NS && pnpm run e2e:ns up $NS --port-offset <N>
```

- `STRIPE_SECRET_KEY` (test mode, verify `sk_test_` prefix only) enables payments; without it, `up` seeds only with `--seed` or `--preset`.
- Fake OpenRouter answers all backend/agent requests; real AI keys are ignored. Use `FAKE_OPENROUTER_KEY` in the app.
- The backend gets one local picture for each address at `pbs.twimg.com` and `unavatar.io` (`page-recordings.ts`), so a slow picture site cannot hold up a save.
- Extension tests replay the X post/profile in `fake-openrouter/x-post.ts`; other namespaces disable social providers unless configured in `provider-keys.env`.
- Set `STRIPE_WEBHOOK_SECRET` to `whsec_...` from `stripe listen`. Check keys by hash, never value (e.g. `state/pids/core.watchdog.json`).

### Seeded test accounts

With `STRIPE_SECRET_KEY` in `provider-keys.env`, `up` seeds reusable accounts (`testing/e2e/seed-catalog.json`) with credentials/IDs in `.cache/e2e/<ns>/seed.json` (shared copy on macOS). **Run `up --reseed` after changing how pages are saved or indexed.** See [seeded-data.md](seeded-data.md).

### Sentry

Namespace web and extension test builds set `MEMEX_DISABLE_SENTRY=1` (aliases `@sentry/browser` to a no-op in `client/build-config/aliases.ts`), and extension Chrome drops `*.sentry.io`.

### RAM

On 32 GB: idle namespace 0.8-1.1 GB, active 1.2-1.7 GB, one `e2e run` worker ~1.2 GB (second web worker +0.5-0.6 GB; two measured 1.3 GB). Up to 8 namespaces fit before CPU saturates. Namespaces use the launcher `eco` preset (`MEMEX_PERF_*` in `provider-keys.env` overrides). `down` unused namespaces.

## Web scenarios

```ts
import { expect } from 'e2e'
import { signIn, test } from '../../fixtures.ts'
import { LibraryPageObject } from '../../page-objects/library-page-object.ts'
```

Model new scenarios on `scenarios/auth/session.e2e.ts`. Fixtures (`fixtures.ts`):

- `accounts.create()` creates a confirmed account past onboarding (`/dashboard`); `{ state: 'new' }` stops before onboarding. On `E2E_NAMESPACE`, random accounts stay until `destroy` (set `E2E_DELETE_ACCOUNTS=1` to delete); fixed `email` accounts (e.g. `E2E_ADMIN_EMAIL`) and `E2E_BASE_URL` accounts always delete in teardown.
- `accounts.seeded(preset)` returns a shared read-only seeded account (never mutate it).
- `accounts.copy(preset, options)` copies library rows (and optional tags) from a seeded preset into a fresh account without re-fetching URLs, then drains `qdrant-search-sync`.
- `accounts.planned()` provides credentials for sign-up UI tests.
- `signIn(app, browser, account)` signs in before the first `app.open` (only auth scenarios use sign-in UI).
- Read-only probes: `backend.rows(account, table, filter)`, `accounts.find(email)`, `backend.canSignIn(account)`, `serviceRows()`, `readChatThread()`, `readUserSettings()`.
- API prerequisites (never for the tested action): `savePage()` / `savePages()` (real public URLs), `tagContent()`, `createView()`, `addNote()`, `enablePrivateBetaFeature()`. Add new helpers as new exports.

Fresh accounts provide isolation (database is never reset; filter seeded public rows by id or diff before/after). On failure, check `testing/e2e/.artifacts/<ns>/results/<test>/trace.md` for steps, controls, accessible names, and real error text. `pnpm run ui-e2e:check` typechecks `testing/e2e/`.

## Extension scenarios

```sh
pnpm run test:e2e:extension              # full run without a failure limit
pnpm run test:e2e:extension:fast         # stop early, no video
pnpm run test:e2e:extension:fast --no-trace
pnpm run test:e2e:extension:rerun        # reuse the extension build
pnpm run test:e2e:extension:rerun scenarios/extension/signed-in/save-page.e2e.ts
pnpm run test:e2e:extension:weights --namespace <ns> --write  # save weights
E2E_EXTENSION_NAMESPACE=<ns> E2E_EXTENSION_PORT_OFFSET=<N> pnpm run test:e2e:extension
pnpm run ui-e2e:check                    # typecheck all UI scenarios
```

- Locally, `test:e2e:extension:fast` uses `--fast-fail` and `--video=off`.
  Each shard gets `--max-failures=2`. When a shard fails, the runner stops
  the other shards. Use `--fast-fail=<n>` to change the limit. An explicit
  `--max-failures` takes precedence. CI ignores the local settings
  `E2E_EXTENSION_FAST_FAIL=1` and `E2E_EXTENSION_MAX_FAILURES=<n>`.
- Fast runs keep failure traces and screenshots. For a local speed test,
  use `--no-trace` or `E2E_EXTENSION_TRACE=off`. Keep traces on for diagnosis
  and CI. To omit video alone, use `--no-video` or `E2E_EXTENSION_VIDEO=off`.
  Other video modes are `retain-on-failure` (normal default), `on`,
  `on-first-retry` and `on-all-retries`.
- Local headless runs use a desktop Chrome user agent for x.com. Set
  `E2E_EXTENSION_USER_AGENT` to override it. The default assertion timeout
  matches CI (`--assertion-timeout 20000`). Set `--assertion-timeout <ms>`
  to change it.
- `extension/run.ts` starts only the shards that own the requested files.
  `E2E_EXTENSION_FRESH_SHARDS` defaults to `1`. Set it to `2` to benchmark
  parallel fresh installs. Local runs use `extension/weights.local.json`
  and CI uses `extension/weights.json`. Set `E2E_EXTENSION_WEIGHTS` to `ci`
  or `local` to choose the weights.
- `extension/prepare.ts` reuses a healthy running namespace when its build
  inputs match. This skips the `e2e:ns up` check (about 23 s). It links
  `.cache/e2e/<ns>/extension` to a [build for that origin](ui-evidence.md).
  After test-only edits, use `:rerun` or `--skip-build`. This builds a missing
  extension but warns if the linked build is stale. Run
  `pnpm run test:e2e:extension` to rebuild it.
- Worktrees hash only build inputs from the root `package.json` and reuse
  matching immutable parts from the primary checkout's cache. Local E2E web
  builds use fast Brotli compression (`MEMEX_E2E_FAST_COMPRESS=1`).
- Set `E2E_EXTENSION_KEEP_BACKEND=1` to skip `down` or
  `E2E_EXTENSION_KEEP_PROFILE=1` to keep the shared profile and account.
  Use `E2E_EXTENSION_HEADED=1` to show Chrome or `E2E_EXTENSION_CHROME=<path>`
  to select a binary. For a running namespace, use
  `E2E_EXTENSION_PROFILE=shared pnpm exec e2e run --config testing/e2e/extension.config.ts <file>`.
- `extension/chrome-provider.ts` launches Playwright's Chrome for Testing with
  the build loaded, a namespace profile, and a DevTools port, waits for the
  service worker, and passes the CDP endpoint to `e2e`. Extension ID:
  `jafcdndekgfbdajgmkiogbjackacckdp`.
- Profiles: `fresh-install/` wipes the profile before each attempt; `signed-in/`
  keeps one profile per shard for the run, signed in once through the sign-in
  screen. Each part has its own worker, profile, and account.
- Fixtures (`extension/fixtures.ts`): `signedInExtension`, `extensionUser`,
  `extensionDb.query()` (read-only transaction on the namespace database),
  and `extension` helpers: `openWebsite()` (waits for UI or wake check),
  `inPage()` (UI/notice shadow roots), `activateConnectPrompt()` (the
  connect popup), `serviceWorker()`.
- Use `clickToolbarButton()`, in-page UI, shortcuts (Alt+N/S/T/F/K) or web
  sign-in (`openPage()`/`openPrompt()` are harness-only). Reload only with
  `unloadFromOpenTabs()` as the last step.
  Use a different real page per scenario: `signed-in/` shares one account.
- Output: `testing/e2e/.artifacts/extension-<ns>-<profile>/`; Chrome
  logs in `.cache/e2e/<ns>/chrome-<profile>.log`.

## Extension memory benchmark

```sh
pnpm run benchmark:extension-memory               # one round (about a minute), compared with the baseline
pnpm run benchmark:extension-memory --skip-build  # reuse the extension build
pnpm run benchmark:extension-memory --update      # three rounds, saved as the new baseline
```

It measures what the extension adds to a tab on each site with Memex buttons
and on an ordinary page: at rest, with the sidebar open after the first use,
and after the sidebar closed. Every address shows the same small page, so no
website changes the numbers. JavaScript repeats within about 0.05 MB. The tab
memory is the number in Chrome's Task Manager and varies by a few MB.

Run it for a change of what the content script loads, and put the table (also
in `.cache/extension-memory/report.md`) in the pull request. It never fails for
a higher number. Commit a new baseline with the reviewed change that causes it.

## Native mobile scenarios

See [native mobile scenarios](mobile/README.md) for the builds, the devices and
the fixtures.

## Backend integration tests

Server tests use the same namespaces. `createTestBackend()`
(`server/src/features/core/tests/api.ts`) attaches to a running namespace,
makes fresh confirmed users per test and deletes them in `close()`. It never
wipes the database.

```sh
pnpm run e2e:ns up backend --port-offset <N>
cd server && MEMEX_TEST_NAMESPACE=backend pnpm exec vitest run <path/to/file.test.ts>
```

```ts
const backend = await createTestBackend()
onTestFinished(() => backend.close())
const alice = await backend.createUser() // alice.client: supabase-js with RLS
await backend.callFunction('get-view', { as: alice, body: { viewId } })
await backend.db.query('select ...', [alice.id]) // assertions only
await backend.waitFor(async () => row ?? null, { description, timeoutMs })
```

It also offers `serviceClient`, `subscribe()` (Realtime), `qdrantPoints()`
and `createExternalHttpReplay` for replaying captured provider responses. The
fixture refuses the developer's stack, offsets below 200 and non-loopback
URLs. Name files; never run the whole server suite.

## Coverage manifest

`black-box-coverage.json` maps each `client/src/features/` folder to named
workflows (`covered` with scenario paths under `testing/e2e/scenarios/`, or
`unstable` with `issue` and `note`), or to `not-applicable` with a reason.
`pnpm run check:black-box-coverage` validates it:
invalid entries and missing scenario files fail, uncovered and `unstable`
items warn. `coverage-plan/<area>.md` lists each area's workflows, scenarios
and priorities.
