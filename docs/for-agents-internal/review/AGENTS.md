# Code review, pull requests and agent review

## One PR per thread

Use one thread for a single pull request or a stack of dependent pull requests.
Start a new thread and worktree for each unrelated follow-up to keep reviews separate.

## Gate

Before `pnpm run review:local` or `pnpm run pr:ship`, run
`pnpm run validate:touched <changed-file> [...]` and the affected static checks
(`pnpm run check:effect`, `pnpm run check:touched-file-size`,
`pnpm run check:instructions`, `pnpm run check:knip`), and check the diff for
`comment-restates-code` (see step 8). Commit all these fixes together before
Claude Code and Codex review the change.

1. Review the diff against the gate of each
   [guide](../../../.agents/memex/AGENTS.md#guides-by-type-of-work) that the diff touches, plus [Writing code](../writing-code.mdx) and the
   [Code architecture](../../agents/code-architecture.md).
   Report findings; do not change code unless the person asks.
2. For UI follow [Memex visual review](../../agents/ui-patterns.md#before-handoff).
   A fresh `ui-review` subagent reviews new UI and substantial changes before
   handoff. Include evidence and the reference in the PR description.
3. Follow [publication](../../../.agents/core/development/memex-change.md#publish-this-change).
   Open a draft only on request or as part of publication. Include the
   intended outcome and evidence. Review the description separately when
   the local review only saw commits.
4. Use `pnpm run publish:verify <base-ref>` on a clean, integrated change
   branch unless a required project command covers the same gates. The local
   review uses the installed Claude Code and Codex CLIs with local logins.
   Missing tooling or incomplete reviews block publication. Local evidence
   covers the recorded commands and models for that base, head and tree.
   Keep separate UI and workflow evidence with the review.
5. Follow applicable repository guards for draft, ready and push operations.
   Stop on refusal, report why and fix in-scope causes. Never manually
   manufacture a sign-off or override a hook.
6. When the review has findings, show the person each one in the thread (but
   see 8): its
   ID, file:line, rule, what it says and your verdict (correct, wrong, or needs
   their decision). Change the text only where a finding is correct. Do not run
   the review again to get a different result.
7. Only an authorized person accepts a finding, and only when its
   rule permits approval. Ask with the finding itself, never only its ID
   ("approve F19?"): quote it, say what accepting it leaves in the code and
   what fixing it would take, and give your recommendation. For a UI finding,
   embed a screenshot of the exact section it concerns. After the person
   approves it, use the configured approval mechanism. Never approve one for
   them, except what their [explicit request](../../../.agents/core/review/AGENTS.md)
   already approves.
8. Never ask the person about a `comment-restates-code` finding. Delete the
   comment, or rewrite it to give the reason the code cannot say, and name the
   finding in one line of the handoff.

## Lean review and reuse

These steps cut duplicate work without skipping any required reviewer,
sign-off, evidence requirement, or quality gate.

- **Batch fixes and deterministic checks first.** Finish known fixes, run
  `pnpm run validate:touched <changed-file> [...]` and `pnpm run test:affected`,
  commit them together, and run `pnpm run validate:pre-review` before
  `pnpm run review:local` or `pnpm run pr:ship`. That catches instruction,
  file-size, Effect, secret, protected-file, and `comment-restates-code` issues
  before model review starts, and `pnpm run test:affected` saves per-file unit
  test passes that `pnpm run pr:ship` reuses.
- **Keep noisy check logs local.** `pnpm run ci:local:affected` prints one
  line per step plus output from failed steps, and `pnpm run pr:ship` in remote
  mode writes `ci:local:project` output to `pr-ready-project.log` in the Git
  directory and prints only the last 80 lines on failure. Keep full raw logs
  from manual test, lint, build, or `pnpm run pr:ship --local` runs local, and
  report only short summaries, pass or fail counts, and the failing excerpts
  needed to act.
- **Avoid duplicate reviews.** Do not run an extra delegated code review
  alongside `pnpm run review:local` or `pnpm run pr:ship`. When publishing,
  open the draft pull request with its `## Intent` description before running
  `pnpm run pr:ship` instead of running `pnpm run review:local` first. A local
  review made before the pull request exists checks no description and starts
  an extra model round once the pull request opens. Keep fresh `ui-review` when
  step 2 requires it.
- **Reuse saved review and check passes.** On a clean tree with unchanged
  `HEAD`, merge base, open pull request, and title and description hash,
  `pnpm run pr:ship` and `pnpm run pr:push` reuse the saved
  `ci:local:affected` pass in `affected-checks.json`, per-file unit test passes
  in `affected-test-passes.json`, and local review passes in `pr-ready.json`
  and `agent-review-local/<branch>.json`. When `pnpm run pr:ship` exits with
  code 2 to wait for Draft CI, rerun `pnpm run pr:ship` on the same commit
  after Draft CI passes. Avoid `PR_READY_FRESH=1`, `--fresh`, and
  conflict-free merges of `origin/main` because they invalidate saved passes.
  Reserve `pnpm run review:local --full` for edits that change the requested
  outcome. Follow-up commits use incremental review. When cumulative changes
  since both models last reviewed the branch stay within 100 lines across 10
  files with no base merge or rule change, local review runs one model. A rerun
  after a partial model failure reuses saved outputs in
  `agent-review-local/model-outputs/<branch>.json`.

## Draft revisions

When publishing, leave `remote-babysit` off the draft while resolving review
findings. On an ordinary draft push, GitHub runs the
[quick checks](../../agents/ci.md#when-it-runs). These checks do not count
as the full Draft CI run. With remote checks, `pnpm run pr:ship` runs local
review before adding `remote-babysit` for full verification. Further pushes
with that label also get full verification.

To prepare staging artifacts, run the Staging Artifacts workflow manually
on the branch. This packages the selected revision without deploying it.

## Read when it applies

- A comment in the code with an `RX-` code, or a rule that a change seems to
  break on purpose: [Review exceptions](../../agents/project/review-exceptions.md)
  and, for exceptions everywhere, [reversals](../../agents/project/reversals.md).
- How the agent review works, its sign-off and its secrets:
  [Agent review](../../agents/agent-review.md). The template owns that document.
  The optional GitHub reviewer reads an open pull request for its description.
- The jobs of CI and the same checks on this computer:
  [CI](../../agents/ci.md).
- The review rules of Memex: [`.agents/review/project-rules.md`](../../../.agents/review/project-rules.md).
- Commits: the [commit guide](../../../.agents/core/publishing/make-commits.md), when the person asks for commits.
- Lean subagent briefs and handoffs:
  [delegation](../delegation/AGENTS.md#lean-briefs-and-handoffs).
- Touched-file and pre-review checks:
  [validation](../validation/AGENTS.md).
