# Mobile release pipeline

How `release.yml` and `release-daily.yml` update the mobile app, and how the
local review checks mobile changes before a merge. The rest of the pipeline is
in [Automated release pipeline](release-pipeline.md).

## Over the air or a store build

`app.base.json` sets `runtimeVersion: { policy: "fingerprint" }`. The Expo
fingerprint, configured in `client/touchpoints/mobile/fingerprint.config.js`,
hashes dependencies with native code, config plugins, native config and every
patch of the app's direct dependencies. JavaScript of the app itself is not in
it.

- **Fingerprint unchanged, bundle inputs changed**: `mobile-ota-<platform>`
  publishes an EAS Update to the `production` channel on hourly and daily/manual
  runs. Installed apps with the same runtime version load it on their next
  start.
- **Fingerprint changed**: `mobile-native-<platform>` builds a new store app on
  the daily or manual `all` run, and no update is published for that platform
  (including in hourly runs where the store build is deferred, because the
  fingerprint runtime version does not match installed store builds).

The bundle inputs are `MOBILE_APP_BUNDLE_PATHSPECS` in
`scripts/deploy/release/mobile-inputs.mjs`: the files Metro bundles, without
tests, docs, store listings and fastlane metadata. The over-the-air hash also
includes `pnpm-lock.yaml` and `patches`, because exact JavaScript dependency
versions end up in the bundle.

Updates are not signed with a key of our own, because EAS Update accepts such
signatures only on a paid Expo plan. Apps load them over HTTPS from Expo.

## Full phone tests

`release-daily.yml` runs the phone suites outside `release-main`, then
dispatches `release.yml` (`-f cadence=daily -f sha=<sha> -f phone_tests_run=<id>`)
so store builds use `release.yml`'s `GITHUB_RUN_NUMBER`:

- `Android phone tests` runs `.github/actions/android-e2e` on Linux.
- `iPhone tests` calls `release-ios-tests.yml` (builds on `macos-26`, tests on
  `macos-26-xlarge`). It runs when `mobile-ota-ios` or `mobile-native-ios`
  changed since the last passed `iPhone tests`, or when the last finished run
  failed; otherwise it is skipped.

`release.yml` verifies `phone_tests_run` is `release-daily.yml` on `main` for
that exact commit. A failed or cancelled phone job blocks store build and OTA
for that platform; a pass skips the duplicate store-build suite, unless
GitHub cannot return the newest results; an
unchanged-inputs iOS skip keeps the prior iOS status and does not skip the
store-build suite. Manual `cadence=daily` without `phone_tests_run`, like `all`,
runs each native workflow's own phone tests.

`phone-test-status.mjs` reads newest daily runs in any state using completed
phone jobs. A failure pauses `mobile-ota-<platform>` immediately without
waiting for the other platform, and an unfinished job does not hide the last
finished result. One GitHub issue stays open while the daily phone tests fail.

## Store builds

`release-mobile-native.yml` builds on GitHub-hosted runners, iOS on macOS and
Android on Linux, and never uses EAS Build. `eas env:exec production` only
loads the production `EXPO_PUBLIC_*` variables.

1. Check the secrets and the store release notes
   (`check-release-notes.mjs --validate`). Android also sets the versions here.
2. **Release build check.** Start an isolated E2E backend, build a Release app
   of the same commit and run the native E2E suite with
   `testing/e2e/mobile/ci-device-provider.ts`. A device `.ipa` cannot run in
   the iOS Simulator, so iOS tests the Release simulator build of the commit.
   Android tests on an API 37 emulator. A failure stops the release.
   Only the iOS tests use the larger `macos-26-xlarge` runner, because the
   free one is too slow for the simulator. It is billed per minute, so the
   organization's GitHub Actions budget must allow it. Free runners build the
   test app before it and the store app after it.
3. Set the iOS version, then build the signed store app: `fastlane/build-ios-release.sh` for the `.ipa`
   and `fastlane/build-android-release.sh` for the `.aab`.
4. Submit with fastlane (`client/touchpoints/mobile/fastlane/Fastfile`):
   - `fastlane ios release` uploads the `.ipa`, submits it for review with
     automatic release and no phased release.
   - `fastlane android release` uploads the `.aab` to the production track at
     100%.
5. Record the target in the ledger.

The iOS build number and Android version code are the stored value in
`config/release-version.json` plus `GITHUB_RUN_NUMBER`. Set the stored values
above the numbers already in App Store Connect and Google Play before the
first release.

### Store release notes

The store notes are
`client/touchpoints/mobile/fastlane/metadata/en-US/release_notes.txt` (App
Store, at most 4,000 characters) and
`client/touchpoints/mobile/fastlane/metadata/android/en-US/changelogs/default.txt`
(Google Play, at most 500 characters). When a change alters the fingerprint,
the local review requires both files to be updated: the agent writes them from
`changelogs/` and the branch's commits, and the merge approves them.

### Store secrets

- iOS: `IOS_DISTRIBUTION_CERT_P12_BASE64`, `IOS_DISTRIBUTION_CERT_PASSWORD`,
  `IOS_PROVISIONING_PROFILE_BASE64`,
  `IOS_SHARE_EXTENSION_PROVISIONING_PROFILE_BASE64`,
  `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`,
  `APP_STORE_CONNECT_API_KEY_BASE64`.
- Android: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `GOOGLE_SERVICE_ACCOUNT_JSON`.
- Both: `EXPO_TOKEN`, and optionally `E2E_STRIPE_SECRET_KEY`.

## Local mobile review

`pr:ship` and `pr:push` first check SQL migrations against the latest
`main` and the pull requests ahead in the queue. When the checks run in Draft
CI, the affected local checks and the agent review run next, at the same time. All of these
must pass before the commands add the label, push or start Draft CI. No command
that publishes runs the phone review.

On a draft with the label `remote-babysit`, each `git push` starts Draft CI. So
commit a fix without a push and repeat `pr:ship`. It pushes the commit after
the agent review passes.

Run the phone review by hand with `pnpm run review:mobile`. It compares the
working tree with the merge base of `origin/main`.
The phone tests cover what needs the phone's shell: messages and handoffs
between the app and its web pages, state that a page or the app keeps,
sign-in, sharing and native code. A change of only the look of a web page is
not an input. Check it in a browser at 390 px with touch instead.

The review prints the selected tests and the paths that selected them. It runs on
iOS and on Android when an AVD is available. The first matching row applies
to each file. Combine the results for all files. A full run takes priority.

The phone review skips TypeScript files when only ordinary comments have
changed since the merge base. `scripts/dev/mobile-comment-only-changes.mjs`
compares the syntax trees of `.ts` and `.tsx` files. Changes to code, strings
or possible tool directives such as `@ts-expect-error` still count. Files that
fail to parse also count. A native fingerprint change starts the full run.
For the phone tests and their TypeScript helpers, the review also ignores
ordinary comments when it checks a cached pass. An edit during a run still
invalidates the result because the line numbers can move. Only Android uses
the image share page object, Android device helpers and cleartext Gradle
script. An edit to one of those files keeps an existing iOS pass for the
same selection. Shared test code invalidates both platforms.

| Changed input                                                                                                                                                 | Test files under `testing/e2e/mobile` (omit `.e2e.ts`)                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Shared browser message types in `common/src/features/mobile-browser/types.ts`                                                                                 | Share, navigation and highlighting                                                                        |
| Native share files of the shell                                                                                                                               | `mobile-saved-page/share-url-from-browser` and `mobile-saved-page/share-while-signed-out`                 |
| Share intent, save queue, saved screen, share bridge or mobile bottom sheet                                                                                   | `mobile-saved-page/share-url-from-browser`                                                                |
| In-page runtimes, text selection, in-page state, browser bridge, child WebView, script cache or mobile sidebar                                                | `mobile-browser/in-app-browser-navigation` and `mobile-sidebar-page/highlight-page-in-app`                |
| Logic of sign-in, session sync or auth bridge                                                                                                                 | `auth/first-launch-sign-in` (both tests)                                                                  |
| App entry, routes, shared WebView setup, other known shell JavaScript                                                                                         | `share-url-from-browser`, `in-app-browser-navigation`, `highlight-page-in-app` and `first-launch-sign-in` |
| A phone test file                                                                                                                                             | That test file                                                                                            |
| Shared `client/src` or `common/src` files that the app bundles, helpers that each phone test loads, the review scripts                                        | `mobile-saved-page/share-url-from-browser` and `mobile-sidebar-page/highlight-page-in-app`                |
| Native inputs, plugins, the app's `package.json`, page objects and other phone test tools, `patches/`, a changed native fingerprint, unknown files of the app | All tests                                                                                                 |
| Root `package.json` or lockfile with the same native fingerprint                                                                                              | Skip                                                                                                      |
| No phone inputs                                                                                                                                               | Skip                                                                                                      |

`mobile-closure.mjs` follows Metro imports into shared code. The app also
loads web code outside that bundle. `mobile-inputs.mjs` lists the web
files that work with the shell, including the sidebar runtime that the app
injects into a page. Add a web file there when it starts to exchange messages
with the shell or keeps state for it. `local-mobile-review-rules.mjs` maps them to tests.
The share and browser tests need a signed-in app. Only the sign-in file checks a wrong
password and session recovery after a restart. Changes to the shared shell
can affect all three flows.

Run `pnpm exec node scripts/dev/local-mobile-review.mjs --full` to run
the whole suite again even with no changes. Use `--fresh` to repeat just
the selected tests. A cached pass covers only the same test selection,
platforms and inputs. A failure outside the selection can wait until the
next full run.

When a test fails, the command fails and prints the folder with the first
failure. On the next review with the same inputs and app build, each failed
test must pass three times. The other tests keep their passes. To resume a
forced full run, use `--resume-full`. Both `--full` and `--fresh` discard
previous results for their selection. A missing report, an interruption or
a cleanup error cannot give a platform a pass.

By default, the review runs Android alongside two iPhone simulators. It
uses fewer devices on a busy Mac. A second iPhone must be free on the same
runtime as the first. Pinning an iPhone limits iOS to one device. Set
`MEMEX_MOBILE_REVIEW_WORKERS=2` to limit the review to two devices or
`MEMEX_MOBILE_REVIEW_WORKERS=1` to run in sequence. Builds run one at a
time because they share the Metro cache. Each device has its own lease,
daemon and report. The tests of one device share an account and a signed-in
app, and each test starts with an empty library.

With the Android API 36 Google APIs image installed for the host CPU, the
review creates a private emulator under `~/.cache/memex-mobile-avd/`.
The first run saves a Quick Boot snapshot before installing the app.
All tests run on read-only copies. Worktrees can reuse the snapshot until
the emulator or system image changes. To use an existing device instead,
set `MEMEX_MOBILE_REVIEW_ANDROID_AVD` or `ANDROID_AVD_HOME`. Without the
image the review uses the configured AVDs as before.

`pr:check` does not run this review, so a contributor needs no Mac. It names the
review in its output when the branch changes one of these inputs.

The review also checks the store release notes when the fingerprint changed, and runs
`scripts/checks/check-share-receptor-paths.mjs`. That check fails when the
share receptor imports a feature outside its pathspecs, so the list cannot
silently miss a dependency.

The review keeps passes and a working copy in `.cache/local-mobile-review/`.
Use `--fresh` to rerun the tests. Worktrees share the last three test builds
per platform in `~/.cache/memex-mobile-builds/` (about 330 MiB in total).
Only a local test build from a fresh native project or a verified copy can
enter this cache. A store build or a custom mobile environment cannot.

An exact match needs the same native fingerprint, app version, build scripts,
dependencies, tools, JavaScript, local address and publishable key. When only
the last three change, the review copies the app, runs Metro and Hermes, and
regenerates the Expo config, update manifest and fingerprint. It replaces
the iOS assets and signs the simulator app again. Android compiles resources
into the APK, so a change to the asset list or hashes needs a full build.
Otherwise the review replaces the uncompressed bytecode, aligns the APK,
signs with the Expo test key and verifies the certificate. A failed swap
starts a full build.

To check a swap without a device, use the same inputs for a full build and
a swap. Compare the bytecode, assets, Expo config, fingerprint and manifest
assets. Each manifest gets a new ID and timestamp. Then change the JavaScript
and namespace. Check the bundle and config for the new values and compare
the remaining resources, app version and update settings with the original.

The review needs an isolated E2E namespace
(`pnpm run e2e:ns up <ns>`, default `mobile`) with
`STRIPE_SECRET_KEY` in its `provider-keys.env` and a current web build, plus an
iPhone simulator. When something is missing it fails and prints the
command that fixes it.

Ripsaw runs one active review or rendering benchmark at a time across worktrees
([local review locks](ci.md#local-review-locks-and-rendering-passes)), so native
builds, simulators and benchmarks do not compete for CPU. Each active review still leases its own device
(`mobile-device-lease.mjs`), boots it and shuts it down at the end. It
never takes a device that is already booted, because another review, T3 Code or
a person may use it. `MEMEX_MOBILE_REVIEW_IOS_DEVICE_ID` names one to use
anyway.
