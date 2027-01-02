// Which black box groups of the extension a file can change. The tests reach
// the server over HTTP, so imports cannot say it. A file that no rule names
// belongs to every group. `plan-extension.ts` compares two commits with it.
//
// The `plan` job runs this file before the install, so it can import only
// built-in Node modules and files of this repository.
import {
  loadProjectCiInputs,
  matchesJobInput,
  type ProjectCiInputs,
} from "../ci-inputs.ts";
import { extensionParts } from "./black-box-groups.mjs";

export const EXTENSION_GROUPS: readonly string[] = [...extensionParts.keys()];

const groupsOf = (part: "fresh" | "shared") =>
  [...extensionParts]
    .filter(([, parts]) => parts.every((name) => name.startsWith(part)))
    .map(([group]) => group);
const NONE: readonly string[] = [];
const FRESH = groupsOf("fresh");
const SIGNED_IN = groupsOf("shared");

/** The first rule that matches a file decides. */
const RULES: readonly (readonly [RegExp, readonly string[]])[] = [
  // Workflows and actions that these groups do not use.
  [/^\.github\/workflows\/(?!(?:ci|black-box-run)\.yml$)/, NONE],
  [
    /^\.github\/actions\/(?:android-e2e|distribution-builds|find-markers|ios-e2e-stack|landing-evidence|rendering-benchmark|self-hosted-test-setup)\//,
    NONE,
  ],
  [/^\.github\/[^/]+$/, NONE],
  // Text, and settings of editors, agents and checks.
  [
    /^(?:\.agents|\.beads|\.claude|\.claude-plugin|\.codex|\.vscode|changelogs|docs|lint|workflows)\//,
    NONE,
  ],
  [
    /^(?:[^/]+\.md|LICENSE|\.(?:cursorignore|eslintignore|gitattributes|gitignore|gitleaksignore|ignore|prettierignore|railwayignore)|\.(?:lintstagedrc|oxlintrc|oxlintrc\.project|prettierrc)\.json|(?:lint\.project|registry|registry\.project|renovate|skills-lock)\.json|knip\.jsonc|e2e\.(?:memex-)?mobile\.config\.ts)$/,
    NONE,
  ],
  [/(?:^|\/)(?:AGENTS|CLAUDE|README)\.md$/, NONE],
  // Tests of other suites.
  [/\.test\.[cm]?tsx?$|(?:^|\/)vitest\.config\.ts$/, NONE],
  // The launcher and the client build load these.
  [
    /^scripts\/(?:check-coss-css\.ts|checks\/tsc-watch-status\.mjs|dev\/(?:local-functions-env|seed-openrouter-model-catalog)\.mjs)$/,
    EXTENSION_GROUPS,
  ],
  [/^scripts\/ci\/(?:self-hosted-test\/|test-weights\.json$)/, NONE],
  [/^testing\/e2e\/scenarios\/extension\/fresh-install\//, FRESH],
  [/^testing\/e2e\/scenarios\/extension\/signed-in\//, SIGNED_IN],
  [/^testing\/e2e\/scenarios\/(?!extension\/)/, NONE],
  [
    /^testing\/e2e\/(?:benchmarks|coverage-plan|mobile|openhands|openhands_tools|page-objects\/mobile|self-hosted)\//,
    NONE,
  ],
  [
    /^testing\/e2e\/(?:black-box-coverage\.json|(?:extension-memory|mobile|self-hosted)\.config\.ts)$/,
    NONE,
  ],
  // The live YouTube check has its own workflow.
  [
    /^(?:testing\/e2e\/live\/|testing\/e2e\/live-youtube\.config\.ts$|scripts\/live-youtube-verdict\.ts$)/,
    NONE,
  ],
  [/^testing\/(?!e2e\/)/, NONE],
  // Apps and website pages that the extension and its web app never load.
  [/^client\/touchpoints\/(?:agent-plugins|mobile)\//, NONE],
  // The installers have the self-hosted release test.
  [
    /^client\/touchpoints\/self-hosting\/(?:(?:bin|examples|installers|railway|setup)\/|[^/]+$)/,
    NONE,
  ],
  // The tools of a release. The builds use other files of `scripts/deploy/`.
  [/^scripts\/deploy\/release\//, NONE],
  [
    /^client\/src\/features\/(?:comparison|component-library|direct-comparison|ios-preview|legal|mobile-saved-page)\//,
    NONE,
  ],
  // Only the signed-in tests open these websites.
  [
    /^(?:client|common|server)\/src\/features\/(?:facebook|instagram|linkedin|reddit|tiktok|youtube)\//i,
    SIGNED_IN,
  ],
];

/** The groups that a change of this file can break. */
export function groupsReachedBy(
  file: string,
  project: ProjectCiInputs,
): readonly string[] {
  const rule = RULES.find(([pattern]) => pattern.test(file));
  if (rule) return rule[1];
  // The browser tests start the same backend and web app, so their inputs name
  // each script that builds or runs one.
  if (file.startsWith("scripts/") && !matchesJobInput("browser", file, project))
    return NONE;
  return EXTENSION_GROUPS;
}

export function groupsOfChange(root: string, files: readonly string[]) {
  const project = loadProjectCiInputs(root);
  const reached = new Set(
    files.flatMap((file) => groupsReachedBy(file, project)),
  );
  return EXTENSION_GROUPS.filter((group) => reached.has(group));
}
