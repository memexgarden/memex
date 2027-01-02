# Decisions

The choices of Memex that have a reason that the code cannot show. Add an entry
for such a choice. Keep it to the choice, the reason, and the rule that follows
from it. A person approves each change to an entry.

## Engineering

- **The template is the engineering foundation, not the application stack.**
  Memex takes its code architecture, UI system, lint rules, agent files, and
  review from `memexgarden/vibecoding-boilerplate`. A move of the application to
  the template's stack would be a rewrite, and the template does not model the
  extension and mobile runtimes. Memex owns only the template files that
  `ownPaths` in `template-version.json` lists, each with a reason.
- **pnpm for all packages and tools**, also for the tools that CI installs. The
  scripts of the template call pnpm, so another package manager cannot run
  them.
- **Stock coss parts directly, with stock tokens.** Memex has no theme presets
  and no wrappers around coss parts, except for approved project-registry parts
  in `registry.project.json`: the `overlay-button` glass and overlay controls
  (`GlassButton`, `GlassGroup`, `GlassSelectButton`, `OverlayButton`,
  `OverlayBadge`), approved by Oliver for mobile toolbars and controls over
  content, `drop-zone` (`DropZone`), approved by Oliver for interactive file
  drop targets, `tile` (`Tile`), approved by Oliver for muted landing
  feature tiles and callout panels, and `feature-title` (`FeatureTitle`),
  approved by Oliver for the display headings of the pricing cards and
  hosting tiles. The [UI components](ui-components.md)
  document has the rules.
- **The provider runtime is the only AI runtime.** It replaced the Mastra agent
  runtime, which needed its own workspace, service, and database tables.
- **`dev:*:prod` is always a dev build.** In `dev:*:prod` scripts, `prod` only
  selects the production backend (URLs, env files, emulator flags); never branch
  build strategy (`NODE_ENV`, minification, dev manifest, hot reload) on
  `MODE=production` inside a dev launcher.
- **No self-hosted backwards compatibility before release.** While self-hosted
  Memex is unreleased, change self-hosting settings, env vars, and setup flows
  outright without legacy shims or "existing installs" handoff risks (revisit
  once self-hosted releases).

## Releases

- **Releases run on a schedule, not on each merge.** Most merges wait less than
  an hour, and one run covers all of them. `gh workflow run release.yml --ref main`
  releases at once, after the operator approved it with Touch ID or Face ID. See
  [Automated release pipeline](release-pipeline.md).
- **A failed release blocks the automatic releases until its fix is merged.** An
  agent starts on the fix by itself. A release that a person starts with
  `release.yml` goes past the block and runs the same checks. See
  [the block](release-pipeline.md#a-failed-release-blocks-the-automatic-ones).
- **The full suite must pass on the exact commit before each release**, also one
  that a person starts. The merge queue runs only the tests that a change can
  affect. An unreliable test also stops the release, without a retry, and gets a
  repair.
- **Phone tests run once a day and before each store build.** They take too long
  for each update over the air. An update can therefore ship before the next
  daily test. A failed test pauses the updates of that phone platform.

## Reviews and tests

- **The agent review runs on the author's computer.** `pnpm run pr:ship` runs
  both models and posts a sign-off, and CI then starts no model for that head.
  After that, one model reads the follow-up while the branch changed at most 100
  lines in at most 10 files since both models last read it. Of 41 earlier follow-up rounds, the 22 with at most
  100 changed lines gave 2 serious findings.
  [Agent review](agent-review.md) describes the rounds and the sign-off.
- **The self-hosted release test runs only for the self-hosted setup.** A change
  of the product does not start it, because the other tests cover the product.
- **[CI](ci.md) grows with the pull request.** Each push, also to a plain
  draft, runs lint, types and the unit and backend tests that it can affect.
  Ready pull requests and drafts labelled `remote-babysit` add browser tests,
  the live start and builds. The merge queue tests only what `main` gained
  since then. Standard GitHub runners are free for public repositories.
- **Publishing starts no phone tests and no rendering benchmark.** They took
  most of the local time. The benchmark runs daily on `main` and only warns.
- **Memex lints with oxlint, as the template does**, so that the template's
  review rules and documents are true for Memex too.
