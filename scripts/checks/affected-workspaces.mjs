// The type checks that changed files need in `ci:local:affected`.
const TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/;
const TYPE_FILE = /\.(?:[cm]?[jt]sx?|json)$/;
const PROVIDER_RT = "server/services/railway/provider-runtime/";
const MOBILE = "client/touchpoints/mobile/";
// The normal type checks of these workspaces leave their tests out.
const TEST_RULES = [
  ["common/", "check:common:tests"],
  [MOBILE, "check:mobile:tests"],
  ["client/touchpoints/sdk/", "check:sdk"],
  ["client/", "check:ext:tests"],
  [PROVIDER_RT, "check:provider-runtime"],
  ["server/", "check:backend:tests"],
];
// `scripts/ci/left-out-checks.mjs` says why the check of the tests is enough.
const COVERED_BY_TESTS = [
  ["check:ext", []],
  ["check:mobile", []],
  ["check:backend", ["check:backend-functions"]],
];
const WORKSPACE_RULES = [
  [
    "common/",
    [
      "check:common",
      "check:ext",
      "check:backend",
      "check:provider-runtime",
      "check:mobile",
    ],
  ],
  [MOBILE, ["check:mobile"]],
  ["client/touchpoints/sdk/", ["check:sdk"]],
  ["client/build-config/", ["check:build-config"]],
  ["client/", ["check:ext"]],
  [PROVIDER_RT, ["check:provider-runtime"]],
  ["server/", ["check:backend"]],
  ["testing/e2e/", ["check:ui-e2e"]],
];

/** Maps changed files to workspace typecheck scripts (reusing validate-touched rules). */
export function affectedWorkspaces(changedFiles) {
  const scripts = new Set();
  for (const f of changedFiles) {
    if (!TYPE_FILE.test(f)) continue;
    const tests =
      TEST_FILE.test(f) && TEST_RULES.find(([prefix]) => f.startsWith(prefix));
    if (tests) {
      scripts.add(tests[1]);
      continue;
    }
    const rule = WORKSPACE_RULES.find(([prefix]) => f.startsWith(prefix));
    if (rule) rule[1].forEach((s) => scripts.add(s));
    else if (
      (f.startsWith("scripts/") && !f.startsWith("scripts/build-tools/")) ||
      f.startsWith(".agents/hooks/") ||
      f.startsWith("lint/")
    )
      scripts.add("check:script-types");
  }
  for (const [script, rest] of COVERED_BY_TESTS)
    if (scripts.has(`${script}:tests`) && scripts.delete(script))
      rest.forEach((s) => scripts.add(s));
  return [...scripts];
}
