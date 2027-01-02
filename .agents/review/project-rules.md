# Review rules of Memex

The agent review gives the models this file from its first `###` heading.
`docs/agents/agent-review.md` describes the format. The general rules in
`prompt.md` come from the template, so a rule that only Memex needs goes here.

The last section, "What to read", is not a rule. It limits how much text the
models read, and the review script fills in its commits. Add new rules above it.
When a pull request changes that section or merges a change to it, its next CI
review reads all its changes again, because it is review text outside a rule.

## Blocking rules

Only open findings of these rules stop a merge. The review reports the findings
of all other rules as nonblocking and suggests an issue for each. Agents ask
the person before they create these issues.

- `data-loss`
- `broken-core-feature`
- `unsafe-migration`
- `access-control`
- `secret`
- `private-data`
- `decision-change`
- `memex-decision-change`
- `regression-test`
- `regression-exception`

### data-loss

Resolution: fix-required

The change can delete, overwrite or silently drop content that a user saved, or
report a save as done when it is not. Content includes pages, notes,
highlights, spaces, chats, files, settings and queued offline changes. Name the
steps or the state that lead to the loss. A deletion that the user asks for is
not a finding. A missing test or an unlikely failure of the platform is not one
either.

Example: a sync error handler clears the local queue before the server has
confirmed the changes. Quote the line that loses the data.

### broken-core-feature

Resolution: fix-required

The change makes a main workflow fail or give a wrong result for normal use:
sign-in, save, highlight and annotate, search, read, sync, chat, import,
sharing, payment, or the start of the web app, extension, mobile app or server.
Follow the changed code to the failure, and name the input or state and what the
user sees. Do not report a cosmetic defect, an edge case that recovers by itself
or a risk without a concrete path. Return those as notes.

Example: a renamed response field stays under its old name in the mobile search,
so each search there shows no result. Quote the line that breaks the workflow.

### unsafe-migration

Resolution: fix-required

A migration in `server/database/migrations/` can lose or corrupt data, lock a
large table while the app uses it, fail on existing rows, or break the released
clients or the server version that still runs during the deployment.
`docs/agents/database.md` has the rules. `check:migrations` finds some cases, so
report only what it does not find.

Example: a migration drops a column that the released extension still writes.
Quote the statement, and name the data or the client that it breaks.

### no-fallback

Resolution: maintainer-approval

The pull request adds a fallback implementation: a second way to do the work
that runs when the main way fails, is missing, or is not ready. `.agents/core/development/working-rules.md`
("While you work") permits one only when the user confirmed it. Look for
that confirmation only in the description of the pull request and in the commit
messages. Ordinary error handling, a retry of the same call, and a default
value for an optional setting are not fallbacks.

Example: a save that fails on the backend and then writes the data to
`localStorage`, with no confirmation in the description or a commit message.
Quote the line that starts the second path, and name the main path that it
replaces.

### client-side-term

Resolution: fix-required

Text that the pull request adds uses `client-side` as a synonym for `frontend`.
`.agents/memex/AGENTS.md` ("Product rules") forbids this, because web, extension, and
mobile runtimes have both frontend and background responsibilities. Text that
talks about a real difference between the client and the server is correct.

Example: a comment says "validate this client-side in the frontend". Quote the
text, and say which of frontend `logic/` or a background module it means.

### data-model-reason

Resolution: fix-required

The pull request changes the data model, and neither its description nor the
message of a commit gives the reason for the change. A change to the data model
is a new or changed migration in `server/database/migrations/`. Look for the reason
only in the description of the pull request and in the commit messages, not in
tracked documents.

Example: a migration adds a `flag_color` column to `content`, and neither the
description nor a commit message says why content has a flag color. Quote the
line of the migration that makes the change, and name the change that has no
reason.

### shared-ui-components

Resolution: fix-required

The pull request adds UI that builds by hand a component that the shared layer
has, such as a button, tabs, a form field with its label, a badge, a card, an
empty state, an alert, or a blocking dialog. The component matrix in
`client/src/features/core/ui/components/AGENTS.md` lists the components. A change to a
page that keeps its old markup is not a finding. Only new markup is.

Example: a new page renders a styled `<button>` and a styled "No results yet"
text. Quote the lines, and name `Button` and `MessagePanel` as the
components to use.

### ui-composition

Resolution: fix-required

For new or changed visible UI, use `docs/agents/ui-patterns.md`. Flag a
manual substitute for a stock title, description or field part, a shared
part restyled at the call site, a raw palette colour or a custom desktop
overlay that bypasses the responsive equivalent. Quote the changed line
and name the matching pattern and part. Flag a spacing or wrapping problem
only with concrete evidence, such as a fixed-height container clipping
multiline help. Leave unchanged legacy markup alone.

### ui-review-evidence

Resolution: fix-required

A PR that changes visible UI identifies the matching pattern, before and
after evidence for the affected states in both themes at phone and desktop
widths, and the review outcome. Scenario evidence counts: the
`pnpm run ui:evidence` table of the scenario that reaches the changed states,
and for a fix a regression scenario that fails before the fix and passes
after it. Measure spacing, borders and colours from the numbers in the
evidence manifest, not from image pixels: pictures are element crops at 0.75
scale (1x where a thin line, a close colour or small text is the subject),
for the look. A width at which a state cannot exist counts as covered when the PR
states it as N/A with the reason, such as the extension's in-page sidebar,
which does not open in a 390 px window. A new surface may use its sibling for
the before view. Motion changes include a clip. New UI and substantial changes
require an independent review. Apply the cosmetic exception in
`docs/agents/ui-patterns.md`. When the PR description lacks the evidence
or records an unresolved gap, quote the affected UI line and identify what
is missing. Never infer a visual pass from lint or a file name.

### memex-decision-change

Resolution: maintainer-approval

Memex also records decisions in the rules of each `AGENTS.md`. The pull request
changes or removes a recorded decision there, or changes code so that it goes
against one. The rule `decision-change` covers `docs/agents/`.

Example: a script that sends production SQL to the direct `psql` endpoint, which
`docs/agents/database.md` ("Gate") forbids. Quote the changed text,
and name the decision that it goes against.

### memex-new-document

Resolution: maintainer-approval

The pull request adds a Markdown document in `docs/for-agents-internal/`, and
neither its description nor a commit message says that a person asked for it.
`.agents/memex/development/rules.md` ("Documents") permits a new documentation file only on request. Quote
the first heading of the document.

### public-information

Resolution: maintainer-approval

`private-data` covers only information that is not public. The owner decided
that public information needs no consent and no removal, wherever this
repository holds it: recorded web pages and papers, sample libraries, demo
seeds, fixtures, screenshots, code and documents. This includes the names,
handles, profile data, contact details, portraits and posts of real people on a
page that anyone can open without an account. Do not report it under
`private-data`, this rule or any other rule, and treat an earlier finding about
it as addressed. When the change names a public source, take the data as public.

Report under `private-data` only data that is not public, such as an export or a
log with data of users, a private message, health or financial records, or an ID
of a person in a production system. A key, a cookie or a session stays under
`secret`.

## What to read

This section limits what you read. It changes no rule and no result. Check
every rule, in the general part and in this file. Read more when a rule, the
scope at the start or "Secrets and private data" asks for it.

1. Changed code. Read the diff of each file that
   `git diff --stat {{FROM}} {{HEAD}}` lists, with
   `git diff {{FROM}} {{HEAD}} -- <file>`. Then read the code around the changed
   lines. Read a whole file only when a rule or a possible finding needs it.
2. Affected code. For each name, path, command, setting or behavior that these
   changes add, remove or change, find the users with
   `git grep -n -F -e '<text>' {{HEAD}}`. Read the matching callers, tests and
   documents that the change can break or make wrong. Follow their users only
   when the change affects those too.
3. Open findings and notes. Compare each one with
   `git diff <earlier commit> {{HEAD}} -- <file>` and the current text of its
   file. Read other files when the explanation, a reply or the fix points to
   them. Without `-- <file>`, the diff can include merged commits of the base
   branch.

The scope at the start decides the range. When it lists files, conflicts,
documents or changed rules, check them from {{BASE}} to {{HEAD}} as it says,
also when step 1 does not list the file. When it says that only the title or
the description changed, follow it instead of steps 1 and 2.
