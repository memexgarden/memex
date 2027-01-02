// Chooses the tests of each hosted suite that a change can reach. It chooses the
// full suite unless `test-graph.ts` can name the users of each changed input.
// `plan-tests.ts` gives it a commit that passed.
import { readFileSync } from "node:fs";
import { loadProjectCiInputs, type StageEntry } from "../ci-inputs.ts";
import { browserScenarios } from "./browser-scenarios.mjs";
import {
  APP_SUITES,
  type HostedJob,
  hostedJobInputs,
  suiteOfTest,
} from "./job-inputs.ts";
import { createTestGraph } from "./test-graph.ts";

export const SELECTED_SUITES = [...APP_SUITES, "browser"] as const;
export type SelectedSuite = (typeof SELECTED_SUITES)[number];

export interface Snapshot {
  entries: readonly StageEntry[];
  order: string;
  read: (file: string) => string;
}
export type Selection =
  { full: true; reason: string } | { full: false; tests: string[] };

/** The hosted jobs of a full run. `ci.yml` starts one runner for each shard. */
export const FULL_SHARDS: Record<SelectedSuite, number> = {
  client: 8,
  "server-unit": 3,
  backend: 5,
  "mobile-provider": 1,
  browser: 3,
};
// GitHub passes the list in one variable, and Linux limits its size to 128 KB.
const MAX_LIST_BYTES = 60_000;

const CONFIGS: Record<SelectedSuite, readonly string[]> = {
  client: ["client/vitest.config.ts"],
  "server-unit": ["server/vitest.config.ts"],
  backend: ["server/vitest.config.ts"],
  "mobile-provider": [
    "client/touchpoints/mobile/vitest.config.ts",
    "common/vitest.config.ts",
    "server/services/railway/provider-runtime/vitest.config.ts",
  ],
  browser: [],
};
const USES_STACK = new Set<SelectedSuite>(["backend", "browser"]);
const STACK = "scripts/ci/stack.mjs";
// Everything else holds tools, the workflow, and settings of the repository.
const GRAPH_FOLDERS = /^(?:client|server|common|testing\/e2e)\//;
// Each test can depend on these, and no source text says so.
const SETTINGS =
  /(?:^|\/)(?:package\.json|pnpm-[^/]+|tsconfig[^/]*\.json|[^/]+\.config\.[cm]?[jt]s|\.[^/]+)$/;
const RUNNER_FOLDER = "testing/e2e/scripts/";
const REGULAR_FILE = /^100(?:644|755)$/;

const stemOf = (file: string) =>
  file.replace(/(?:\/index)?\.(?:[cm]?[jt]sx?|json)$/, "");

interface Change {
  file: string;
  before?: StageEntry;
  after?: StageEntry;
}

function changesBetween(before: Snapshot, after: Snapshot): Change[] {
  const old = new Map(before.entries.map((entry) => [entry.file, entry]));
  const changes: Change[] = [];
  for (const entry of after.entries) {
    const earlier = old.get(entry.file);
    old.delete(entry.file);
    if (earlier?.sha !== entry.sha || earlier.mode !== entry.mode) {
      changes.push({ file: entry.file, before: earlier, after: entry });
    }
  }
  for (const [file, entry] of old) changes.push({ file, before: entry });
  return changes;
}

/** Loads the graph of a snapshot only when a suite needs it. */
function load(root: string, snapshot: Snapshot) {
  const files = snapshot.entries.map(({ file }) => file);
  let graph: ReturnType<typeof createTestGraph> | undefined;
  return {
    inputs: hostedJobInputs(files, loadProjectCiInputs(root), snapshot.read),
    graph: () => (graph ??= createTestGraph(files, snapshot.read)),
  };
}

/** The tests of each suite that a change between two snapshots can reach. */
export function createSelector(root: string, after: Snapshot) {
  const head = load(root, after);
  const stems = new Map<string, number>();
  for (const { file } of after.entries) {
    const stem = stemOf(file);
    if (stem !== file) stems.set(stem, (stems.get(stem) ?? 0) + 1);
  }
  const testsOf = (suite: SelectedSuite) =>
    suite === "browser"
      ? browserScenarios.map(({ file }) => file)
      : [...head.inputs[suite]].filter(
          (file) => suiteOfTest(file, after.read) === suite,
        );

  const select = (before: Snapshot, suites: readonly SelectedSuite[]) => {
    const changes = changesBetween(before, after);
    const base = load(root, before);
    const isInput = (job: HostedJob, file: string) =>
      head.inputs[job].has(file) || base.inputs[job].has(file);

    /** Why the path or the kind of a changed input asks for all tests. */
    const reasonOfChange = (
      suite: SelectedSuite,
      { file, before: old, after: now }: Change,
    ): string | undefined => {
      if (!GRAPH_FOLDERS.test(file) || file.startsWith(RUNNER_FOLDER)) {
        return `${file} is not code of one module`;
      }
      if (SETTINGS.test(file)) return `${file} configures each test`;
      if (/\s/.test(file)) return `${file} has a space in its path`;
      if (
        [old, now].some((entry) => entry && !REGULAR_FILE.test(entry.mode)) ||
        (old && now && old.mode !== now.mode)
      ) {
        return `${file} is a link or changed its mode`;
      }
      // The built server loads the inputs of live start.
      if (USES_STACK.has(suite) && isInput("live-start", file)) {
        return `${file} is part of the server under test`;
      }
      // Another file with the same name can take over its imports.
      if ((!old || !now) && (stems.get(stemOf(file)) ?? 0) > (now ? 1 : 0)) {
        return `${file} shares its import path with another file`;
      }
      return undefined;
    };

    const selectionOf = (suite: SelectedSuite): Selection => {
      const all = (reason: string): Selection => ({ full: true, reason });
      if (before.order !== after.order)
        return all("the migration order changed");
      const inputs = changes.filter(({ file }) => isInput(suite, file));
      if (inputs.length === 0) return { full: false, tests: [] };
      for (const change of inputs) {
        const reason = reasonOfChange(suite, change);
        if (reason) return all(reason);
      }

      const graphs = [head.graph(), base.graph()];
      const loadedBy = (
        rootsOf: (graph: (typeof graphs)[number]) => string[],
      ) =>
        new Set(graphs.flatMap((graph) => [...graph.loadedBy(rootsOf(graph))]));
      const settings = loadedBy((graph) =>
        CONFIGS[suite].flatMap((config) => graph.configFiles(config)),
      );
      const stack = USES_STACK.has(suite)
        ? loadedBy(() => [STACK])
        : new Set<string>();
      const tests = new Set(testsOf(suite));
      for (const { file } of inputs) {
        if (settings.has(file)) return all(`${file} configures each test`);
        if (stack.has(file)) {
          return all(`${file} is part of the server under test`);
        }
        if (!tests.has(file) && !graphs.some((graph) => graph.hasUser(file))) {
          return all(`no file names ${file}`);
        }
      }

      // A deleted file has users only in the older version.
      const names = changes.map(({ file }) => file);
      // Git is an input of the server, not of the tests that use the server.
      const always = [...graphs[0]!.usesGit].filter((file) => !stack.has(file));
      const reached = new Set([
        ...graphs.flatMap((graph) => [...graph.usersOf(names)]),
        ...graphs[0]!.usersOf(always),
      ]);
      const selected = [...tests].filter((file) => reached.has(file)).sort();
      if (selected.length * 2 > tests.size) {
        return all("the change reaches most tests");
      }
      if (Buffer.byteLength(JSON.stringify(selected)) > MAX_LIST_BYTES) {
        return all("the list of tests is too long");
      }
      return { full: false, tests: selected };
    };
    return new Map(suites.map((suite) => [suite, selectionOf(suite)] as const));
  };
  return { select, testsOf };
}

const weights: Record<string, number> = JSON.parse(
  readFileSync(new URL("./test-weights.json", import.meta.url), "utf8"),
);
// The times that `weighted-sequencer.ts` uses for a file.
const secondsOf = (tests: readonly string[]) =>
  tests.reduce((sum, file) => sum + (weights[file] ?? 1.5) + 2, 0);

/** The shards that a selection needs, each with the work of a full shard. */
export function shardsFor(
  suite: SelectedSuite,
  selection: Selection,
  all: readonly string[],
): string[] {
  const full = FULL_SHARDS[suite];
  const count = selection.full
    ? full
    : Math.min(
        selection.tests.length,
        Math.ceil((secondsOf(selection.tests) / secondsOf(all)) * full),
      );
  return Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);
}
