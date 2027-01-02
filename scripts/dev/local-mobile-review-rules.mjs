import { mobileRoot } from "../deploy/release/mobile-closure.mjs";
import {
  MOBILE_AUTH_PATHSPECS,
  MOBILE_BROWSER_PATHSPECS,
  MOBILE_SHARE_PATHSPECS,
  MOBILE_SHELL_WEB_PATHSPECS,
} from "../deploy/release/mobile-inputs.mjs";

export const SHARE_SCENARIO_PATH =
  "testing/e2e/mobile/mobile-saved-page/share-url-from-browser.e2e.ts";
const signedOutShare =
  "testing/e2e/mobile/mobile-saved-page/share-while-signed-out.e2e.ts";
const features = `${mobileRoot}/src/features`;
const welcome = `${features}/welcome`;
const login = "testing/e2e/mobile/auth/first-launch-sign-in.e2e.ts";
const highlight =
  "testing/e2e/mobile/mobile-sidebar-page/highlight-page-in-app.e2e.ts";
const browser = [
  "testing/e2e/mobile/mobile-browser/in-app-browser-navigation.e2e.ts",
  highlight,
];

/** The shared test files that each phone test loads. */
export const PHONE_TEST_HELPERS = [
  "testing/e2e/fixtures.ts",
  "testing/e2e/fixtures-backend.ts",
  "testing/e2e/project.ts",
  "testing/e2e/evidence*.ts",
];

// The share scenario loads this page object only after the Android check.
export const androidOnly = new Set([
  "testing/e2e/page-objects/mobile/android-image-share-page-object.ts",
  "testing/e2e/mobile/scripts/android-helpers.mjs",
  "testing/e2e/mobile/scripts/android-helpers.d.mts",
  "testing/e2e/mobile/scripts/emulator-args.mjs",
  "testing/e2e/mobile/scripts/android-e2e-cleartext.init.gradle",
]);

export const rules = [
  {
    // The comparison of the native fingerprints decides about these.
    paths: [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "patches/**",
      "config/release-version.json",
    ],
    tests: [],
  },
  {
    // The saved page reads the native message event from the browser protocol.
    paths: ["common/src/features/mobile-browser/types.ts"],
    tests: [SHARE_SCENARIO_PATH, ...browser],
  },
  {
    // These also keep a share until the person signs in.
    paths: [
      `${welcome}/ui/*share*.ts`,
      `${welcome}/services/native-share*.ts`,
      `${welcome}/utils/*share*.ts`,
    ],
    tests: [SHARE_SCENARIO_PATH, signedOutShare],
  },
  {
    paths: [
      ...MOBILE_SHARE_PATHSPECS,
      `${features}/core/live/create-saved-page-storage.ts`,
      `${welcome}/ui/components/saved-page/**`,
      `${welcome}/ui/*save-url*.ts`,
      `${welcome}/ui/link-save-queue-connection.ts`,
      `${welcome}/logic/*save*.ts`,
      `${welcome}/storage/saved-page-storage.ts`,
    ],
    tests: [SHARE_SCENARIO_PATH],
  },
  {
    paths: [
      ...MOBILE_BROWSER_PATHSPECS,
      `${features}/mobile-content-script-cache/**`,
      `${welcome}/ui/child-*.ts`,
      `${welcome}/ui/*sidebar*.ts`,
      `${welcome}/ui/components/child-web-view/**`,
      `${welcome}/ui/components/sidebar-panel/**`,
      `${welcome}/utils/mobile-browser-bridge.ts`,
      `${welcome}/utils/content-script-injection-scripts.ts`,
    ],
    tests: browser,
  },
  {
    paths: [
      ...MOBILE_AUTH_PATHSPECS,
      `${features}/auth/**`,
      `${welcome}/ui/*auth*.ts`,
      `${welcome}/ui/native-session-values.ts`,
      `${welcome}/services/native-*auth*.ts`,
      `${welcome}/utils/*auth*.ts`,
      `${welcome}/ui/components/*auth*/**`,
    ],
    tests: [login],
  },
  {
    // The shell starts all three surfaces and carries messages between them.
    paths: [
      `${mobileRoot}/index.js`,
      `${mobileRoot}/app/**`,
      ...[
        "core",
        "entitlements",
        "error-handling",
        "global-ui-state",
        "mobile-app-update",
        "native-app-update",
        "self-hosting",
        "ui-theme",
        "welcome",
      ].map((name) => `${features}/${name}/**`),
      ...MOBILE_SHELL_WEB_PATHSPECS,
    ],
    tests: [login, SHARE_SCENARIO_PATH, ...browser],
  },
  {
    // Shared by all the screens. These two tests sign in, share and save a
    // page, open it in the in-app browser, highlight and open the panel.
    paths: [
      ...PHONE_TEST_HELPERS,
      "scripts/dev/local-mobile-review*.mjs",
      "scripts/dev/mobile-*.mjs",
      "scripts/build-tools/release-version.mjs",
      "client/src/**",
      "common/src/**",
    ],
    tests: [SHARE_SCENARIO_PATH, highlight],
  },
];
