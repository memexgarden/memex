# Native mobile scenarios

```sh
pnpm run e2e:ns up <ns> --port-offset <N>
node testing/e2e/mobile/scripts/build-app.mjs <ns> ios       # Release build → .cache/e2e/<ns>-app/ios/Memex.app
node testing/e2e/mobile/scripts/build-app.mjs <ns> android   # → .cache/e2e/<ns>-app/android/memex.apk
# iOS shards (one per simulator) and Android at once, each platform on its own namespace:
node testing/e2e/mobile/scripts/run-parallel.mjs \
  --ios <ns>:<udid>,<udid> --android <ns2>:emulator-5556 --android-avd <avd> [paths or e2e flags]
```

One device by hand instead:

```sh
export E2E_NAMESPACE=<ns> E2E_MOBILE_PLATFORM=ios \
  E2E_MOBILE_PROVIDER=testing/e2e/mobile/local-device-provider.ts \
  E2E_MOBILE_APP_ID=garden.memex.go.main \
  E2E_MOBILE_APP_PATH=$PWD/.cache/e2e/<ns>-app/ios/Memex.app \
  E2E_MOBILE_DEVICE_ID=<simulator UDID>
pnpm run test:e2e:mobile \
  --output testing/e2e/.artifacts/mobile-<ns> testing/e2e/mobile/<path>
pnpm exec agent-device daemon stop   # afterwards
```

- `build-app.mjs` runs `expo run:ios --configuration Release` with the
  `local-backend` profile and bakes the namespace origin and publishable key
  in as the app's default instance. It never publishes or uploads. iOS builds
  reuse `.cache/e2e/<ns>-app/ios-derived-data`. Set `--jobs N` or
  `MEMEX_MOBILE_BUILD_JOBS` (3 locally, 6 for Xcode in CI).
- When to rebuild: the app loads the dashboard, `/auth`, `/mobile-saved-page/`,
  `/mobile-sidebar/` and `/sidebar-runtime/*` from the namespace origin, so a
  web-only change needs `pnpm run e2e:ns build --rebuild` and a namespace
  refresh, not an app build. A change in the shell's JavaScript
  (`client/touchpoints/mobile/src`, shared code it imports) or a new namespace
  on iOS: `build-app.mjs <ns> ios --swap-bundle [<from-ns>]` (~20 s: rebundles
  `main.jsbundle` and `EXConstants.bundle/app.config`, the only files with
  namespace values, and re-signs). Native changes (modules, plugins,
  `app.config.ts` native fields, the share extension): a full build.
- `run-parallel.mjs` gives every device its own agent-device daemon
  (`E2E_MOBILE_AGENT_DEVICE_STATE_ROOT`), splits iOS with `--shard i/n`,
  writes to `testing/e2e/.artifacts/mobile-<ns>-<platform>[-<i>of<n>]/` and
  stops its daemons and the emulator it booted. Use an AVD of its own without
  the Play Store for `--android-avd`, booted once before (its first boot keeps
  the package manager busy and installs fail).
- Sound: emulators start with `-no-audio`; the provider turns keyboard clicks
  off on every simulator it leases (see `muteSimulator`).
- `local-device-provider.ts` leases the simulator with that UDID through
  the agent-device daemon, boots it when it was shut down and shuts it down
  again afterwards; an already booted simulator is left alone. Use a
  simulator nobody else is using.
- Use `pnpm exec e2e run`, not `pnpm run test:e2e:mobile -- …` (pnpm passes
  the `--` on).
- Fixtures (`mobile/fixtures.ts`): `account`, `backend`,
  `freshInstall(app, device)`, `launchSignedIn(...)` and `savePage()`. Page
  objects in `page-objects/mobile/`.
- The tests of a run share one account and one signed-in app. `account` has an
  empty library at the start of each test. `launchSignedIn` signs in through
  the app only once and then restarts the app. A test that needs a signed-out
  app calls `freshInstall`. When a run deletes its accounts (`E2E_DELETE_ACCOUNTS=1`
  or no `E2E_NAMESPACE`), each test gets a new account and signs in again. After a file with a failed test, the next file
  starts with a new account and a fresh install.
- `DirectSharePageObject` hands a link to the app without a browser and a share
  sheet, for tests of what comes after a share. It copies the handoff of
  `expo-share-intent`, so check it when that package changes. The tests in
  `share-url-from-browser` and `share-while-signed-out` use the real share sheet.
- WebView content is reachable by role and label; a page WebView is
  `device.locator('role=webview label="<document title>"')`.
