import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { commit, git } from "./pr-check-fixture.ts";
import {
  decideReviewMode,
  mobileReviewInputs,
} from "./dev/local-mobile-review-plan.mjs";

const app = "client/touchpoints/mobile";
const share = "mobile-saved-page/share-url-from-browser";
const browser = [
  "mobile-browser/in-app-browser-navigation",
  "mobile-sidebar-page/highlight-page-in-app",
];
const login = "auth/first-launch-sign-in";
const toolbar =
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-loader.ts";
const saved = "client/src/features/mobile-saved-page/ui/saved-page-logic.ts";
const auth = app + "/src/features/auth/ui/auth-logic-plugin.ts";
const deleted = "testing/e2e/mobile/mobile-browser/old.e2e.ts";

function review(
  t: TestContext,
  paths: string[],
  forceFull = false,
  removed: string[] = [],
) {
  const root = mkdtempSync(join(tmpdir(), "phone-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--quiet");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "user.name", "Test");
  const base = commit(
    root,
    {
      [app + "/index.js"]:
        'import "@/features/error-handling/services/diagnostic-logger-service";',
      [app + "/app/_layout.tsx"]: "",
      [auth]: "",
      [deleted]: "",
    },
    "base",
  );
  for (const file of paths) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "export const changed = true;");
  }
  for (const file of removed) rmSync(join(root, file));
  const files = mobileReviewInputs(root, base);
  const decision = decideReviewMode({ files, forceFull });
  for (const file of files) assert.ok(decision.reason.includes(file), file);
  if (decision.mode === "full" || decision.mode === "skip")
    return decision.mode;

  return decision.scenarios
    .map((file: string) =>
      file.slice("testing/e2e/mobile/".length, -".e2e.ts".length),
    )
    .sort();
}

test("#663 toolbar focus (cae97aa984) needs navigation and highlighting", (t) => {
  assert.deepEqual(
    review(t, [
      toolbar,
      "client/src/features/in-page-ui/ui/standby/standby-toolbar-focus.unit.test.tsx",
    ]),
    browser,
  );
});

test("#638 document start (46ed5a4013) needs navigation and highlighting", (t) => {
  assert.deepEqual(
    review(
      t,
      ["core.tsx", "document-body.unit.test.ts", "runtime-globals.ts"].map(
        (file) => "client/touchpoints/in-page-runtimes/sidebar-runtime/" + file,
      ),
    ),
    browser,
  );
});

test("saved page retry (cc79387e7d) needs browser share", (t) => {
  assert.deepEqual(
    review(t, [
      saved,
      "client/src/features/mobile-saved-page/services/mobile-saved-page-native-bridge-service.unit.test.ts",
    ]),
    [share],
  );
});

test("identity sync (4b929017c2) needs both sign-in cases", (t) => {
  assert.deepEqual(
    review(t, [auth, auth.replace(".ts", "-lifecycle.test.ts")]),
    [login],
  );
});

test("mobile dependency change (9608176839) needs all tests", (t) => {
  assert.equal(
    review(t, [
      app + "/package.json",
      app + "/src/features/core/live/setup-dependencies.ts",
      app + "/src/features/core/ui/instance-recovery-logic-retry.test.ts",
      app +
        "/src/features/self-hosting/logic/mobile-instance-selection-background-logic.ts",
      app + "/src/features/self-hosting/services/instance-discovery-service.ts",
      app + "/src/features/self-hosting/services/types.ts",
      "pnpm-lock.yaml",
    ]),
    "full",
  );
});

test("#627 indexing (cf52c701b6) skips the phone", (t) => {
  assert.equal(
    review(
      t,
      [
        "indexing/handlers/chat-thread.ts",
        "indexing/shared/embedding-checkpoints.ts",
        "indexing/shared/embeddings.ts",
        "logic/content-indexing-stop.test.ts",
        "logic/test-embedding-writer.ts",
        "logic/test-pending-vectors.ts",
        "storage/qdrant-search-storage.ts",
        "storage/search-storage.ts",
        "storage/types.ts",
        "utils/qdrant-point-reads.ts",
      ].map((file) => "server/src/features/search/" + file),
    ),
    "skip",
  );
});

test("combined edits add every matching test once", (t) => {
  assert.deepEqual(
    review(t, [
      toolbar,
      auth,
      saved,
      "client/touchpoints/web/mobile-sidebar-main.tsx",
    ]),
    [...browser, login, share].sort(),
  );
  assert.deepEqual(
    review(t, [app + "/app/_layout.tsx"]),
    [...browser, login, share].sort(),
  );
});

test("shared WebView inputs select all the screens that load them", (t) => {
  assert.deepEqual(
    review(t, ["common/src/features/mobile-browser/types.ts"]),
    [...browser, share].sort(),
  );
  assert.deepEqual(
    review(t, ["client/touchpoints/web/app-main.tsx"]),
    [...browser, login, share].sort(),
  );
});

test("a change of the look of a web page skips the phone", (t) => {
  for (const file of [
    "client/src/features/in-page-ui/ui/sidebar/sidebar-action-ribbon-button-configs.tsx",
    "client/src/features/in-page-ui/ui/sidebar/sidebar-button-config.ts",
    "client/src/features/in-page-ui/ui/sidebar/sidebar-trigger.tsx",
    "client/src/features/in-page-ui/ui/sidebar/mobile-tag-picker.tsx",
    "client/src/features/in-page-ui/ui/sidebar/mobile-browser-top-bar-actions.tsx",
    "client/src/features/in-page-ui/ui/standby/standby.css",
    "client/src/features/in-page-ui/ui/standby/held-keyboard-shortcuts.ts",
    "client/src/features/in-page-ui/ui/highlighting-tooltip/highlight-color-picker-logic.ts",
    "client/src/features/in-page-ui/ui/highlighting-tooltip/selection-toolbar.tsx",
    "client/src/features/auth/ui/email-form.tsx",
    "client/src/features/core/ui/app.css",
    "client/src/features/core/ui/components/overlay/index.tsx",
  ])
    assert.equal(review(t, [file]), "skip", file);
});

test("the tests of the sidebar and their helpers skip the phone", (t) => {
  for (const file of [
    "client/src/features/in-page-ui/ui/sidebar/sidebar-frame.browser.test.ts",
    "client/src/features/in-page-ui/ui/sidebar/sidebar-logic-actions.unit.test.ts",
    "client/src/features/in-page-ui/ui/sidebar/test-sidebar.ts",
    "client/src/features/in-page-ui/ui/standby/test-in-page-standby.ts",
    "client/src/features/mobile-sidebar-page/ui/test-fixtures/mobile-sidebar-page-harness.ts",
    "testing/e2e/page-objects/extension-ribbon-page-object.ts",
    "testing/e2e/scenarios/extension/signed-in/tag-page.e2e.ts",
  ])
    assert.equal(review(t, [file]), "skip", file);
});

test("in-page code that works with the shell still needs the phone", (t) => {
  for (const file of [
    "client/src/features/in-page-ui/storage/auto-mode-storage.ts",
    "client/src/features/in-page-ui/ui/phone-shell/phone-shell-logic.ts",
    "client/src/features/in-page-ui/ui/sidebar/sidebar-surfaces.tsx",
    "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-selection-events.ts",
    "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-ask-ai.ts",
    "client/src/features/in-page-ui/ui/highlighting-tooltip/positioning.ts",
    "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-positioning.ts",
    "client/src/features/in-page-ui/ui/phone-shell/bars.tsx",
    "client/src/features/in-page-ui/ui/phone-shell/index.tsx",
    "client/src/features/in-page-ui/utils/sidebar-open-request.ts",
    "client/src/features/in-page-ui/ui/sidebar/use-mobile-browser-shell-effects.tsx",
    "client/src/features/in-page-ui/ui/sidebar/logic-state.ts",
    "client/src/features/in-page-ui/ui/sidebar/sidebar-logic.ts",
    "client/src/features/in-page-ui/ui/sidebar/sidebar-ui-events.ts",
    "client/src/features/in-page-ui/ui/sidebar/use-sidebar-page-context.ts",
    "client/src/features/in-page-ui/ui/root.tsx",
    "client/src/features/in-page-ui/utils/live-text-selection.ts",
  ])
    assert.deepEqual(review(t, [file]), browser, file);
  assert.deepEqual(
    review(t, ["client/src/features/auth/ui/mobile-auth-session-bridge.ts"]),
    [login],
  );
  assert.deepEqual(
    review(t, [
      "client/src/features/in-page-ui/ui/sidebar/sidebar-trigger.tsx",
      "client/src/features/mobile-share/ui/share-flow.ts",
    ]),
    [share],
  );
});

test("phone surfaces work independently of the app bundle", (t) => {
  for (const file of [
    "client/build-config/selection-toolbar/render-toolbars.tsx",
    "client/src/features/mobile-sidebar-page/ui/index.tsx",
    "client/src/features/mobile-browser/utils/mobile-native-rpc-transport.ts",
    app + "/src/features/welcome/ui/child-web-view-navigation.ts",
  ]) {
    assert.deepEqual(review(t, [file]), browser, file);
  }
  assert.deepEqual(
    review(t, [app + "/src/features/welcome/ui/native-share-save.ts"]),
    [share, "mobile-saved-page/share-while-signed-out"],
  );
  assert.deepEqual(
    review(t, ["client/touchpoints/web/web-app-mobile-auth-sync.ts"]),
    [login],
  );
  assert.equal(
    review(t, [
      "client/src/features/in-page-ui/ui/standby/standby-toolbar-focus.unit.test.tsx",
    ]),
    "skip",
  );
});

test("shared app files, helpers and tools need sharing and highlighting", (t) => {
  for (const file of [
    "client/src/features/error-handling/services/diagnostic-logger-service.ts",
    "testing/e2e/fixtures-backend.ts",
    "scripts/dev/local-mobile-review-runner.mjs",
    "scripts/dev/mobile-build-cache.mjs",
  ])
    assert.deepEqual(review(t, [file]), [browser[1], share].sort(), file);
});

test("a changed phone test needs only itself", (t) => {
  const name = "mobile-browser/reader-panels";
  assert.deepEqual(review(t, [`testing/e2e/mobile/${name}.e2e.ts`]), [name]);
});

test("a deleted phone test is not run", (t) => {
  assert.equal(review(t, [], false, [deleted]), "skip");
});

test("files that the native fingerprint covers and unused helpers need no test", (t) => {
  assert.equal(
    review(t, [
      "package.json",
      "pnpm-lock.yaml",
      "patches/some-package.patch",
      "testing/e2e/fixtures-clipboard.ts",
    ]),
    "skip",
  );
});

test("native, unknown app files, page objects and --full take precedence", (t) => {
  for (const file of [
    app + "/plugins/with-webview-prewarm.js",
    app + "/scripts/env-profile.mjs",
    app + "/android/app/build.gradle",
    app + "/src/features/new-feature/index.ts",
    "testing/e2e/mobile/ci-device-provider.ts",
    "testing/e2e/page-objects/mobile/mobile-dashboard-page-object.ts",
    app + "/package.json",
  ])
    assert.equal(review(t, [file, toolbar]), "full", file);
  assert.equal(review(t, [], true), "full");
});
