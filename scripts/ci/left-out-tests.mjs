// The tests that the CI jobs and the local ship step leave out, each with its
// reason. `run-tests.mjs` prints this list on every run, and fails when an
// entry names a file or a test that does not exist.
//
// `file` alone leaves out the whole file. `tests` leaves out those test titles
// and runs the rest of the file.

const NO_AGENT_HOOK_CONFIG =
  "reads the template's .claude/settings.json and .codex/hooks.json, which Memex leaves out (ownPaths in template-version.json)";

export const leftOutTests = {
  scripts: [
    {
      file: "scripts/run-script-tests.test.ts",
      tests: [
        "local checks replace only the full script suite and keep the fast checks",
      ],
      reason:
        "checks the template's commands. scripts/ci-check-selection.test.ts checks those of Memex",
    },
    {
      file: "scripts/draft-checks.test.ts",
      tests: ["a draft gets the quick checks or the full CI, never both"],
      reason:
        "expects no CI job on a draft without the label. Memex also tests such a draft there, which scripts/ci-slim-gates.test.ts and scripts/memex-draft-checks.test.ts check",
    },
    {
      file: "scripts/ci-suite-inputs.test.ts",
      tests: [
        "hosted CI finds and saves both markers, and partial hits select complementary projects",
      ],
      reason:
        "checks the template's two-suite workflow. Memex tests its own suite markers in scripts/ci-job-inputs.test.ts",
    },
    {
      file: "scripts/incremental-tests.test.ts",
      tests: [
        "real repository app test graph discovers all Vitest tests and maps logic and data files accurately",
      ],
      reason:
        "names the tests of the template's own app. Memex selects its tests with scripts/ci/test-selection.ts, which scripts/ci-test-selection.test.ts checks",
    },
    {
      file: "scripts/check-react-compiler.test.ts",
      reason:
        "symlinks only client/node_modules into its temporary directory, whereas Memex hoists @rolldown/plugin-babel to root node_modules (Memex uses scripts/checks/check-react-compiler-coverage.mjs)",
    },
  ],
  hooks: [
    {
      file: ".agents/hooks/check-branch-is-current.test.ts",
      reason: NO_AGENT_HOOK_CONFIG,
    },
    {
      file: ".agents/hooks/format-edited-files.test.ts",
      tests: [
        "runs the configured Claude Code hook for an edited file",
        "runs the configured Codex hook for a patched file",
      ],
      reason: NO_AGENT_HOOK_CONFIG,
    },
    {
      file: ".agents/hooks/guard-template-owned-files.test.ts",
      tests: [
        "asks before Claude Code edits a template-owned file of a project",
        "asks before Claude Code edits a file that only a person changes",
        "denies Codex an edit of a file that only a person changes, and gives both reasons",
        "lets the template edit a file that only a person changes in a project",
        "denies the edit in a Claude Code mode that shows no prompt",
        "denies a Codex patch that changes, deletes, or moves a template-owned file",
        "finds a new file in a template-owned directory, and a file under a skill link",
        "allows an edit of a file that the project owns",
        "allows each edit in the template, and while a sync waits at a conflict",
        "allows an edit of a template-owned file that the project took over",
        "does not let a project take over a gate of the template",
        "asks before an agent edits the version file, also while a sync waits at a conflict",
        "asks before an agent edits a person-only file while a sync waits at a conflict",
        "does not guard the version file in the template",
      ],
      reason: NO_AGENT_HOOK_CONFIG,
    },
  ],
  stack: [
    {
      file: "server/src/features/twitter/handlers/x-broadcast-replay.test.ts",
      reason:
        "needs GROQ_API_KEY, MEMEX_MEDIA_TRANSCRIPTION_ENABLED, ffmpeg and X's live broadcast API: it transcribes a real replay. Pull request jobs get no secrets",
    },
    ...[
      "stripe-billing-purchases.test.ts",
      "stripe-billing-reversals.test.ts",
      "stripe-billing-webhook-errors.test.ts",
    ].map((file) => ({
      file: `server/src/features/entitlements/handlers/${file}`,
      reason:
        "needs a Stripe test-mode key and webhook secret. Pull request jobs get no secrets",
    })),
    {
      file: "server/src/features/storage-quota/handlers/upload-api.test.ts",
      reason:
        "reads the files that testing/e2e/scripts/upload-files.mjs prepares; the scheduled black box suite runs it",
    },
    {
      file: "server/src/features/self-hosting/runtime/launcher-idle-sleep.test.ts",
      reason:
        "needs a stack of its own that goes to sleep after one idle minute; pnpm run test:e2e:full runs it",
    },
    {
      file: "server/src/features/auth/handlers/auth-service-guards.test.ts",
      tests: [
        "the provider callback and the code exchange refuse requests without a started sign-in",
      ],
      reason:
        "flaky: it counts every session of the shared test backend while other files sign users in. It passes alone",
    },
  ],
};
