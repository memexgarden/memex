/* oxlint-disable no-console */
// Runs the tests of one CI job. The jobs of .github/workflows/ci.yml and the
// local ship step both use it. Locally, only the affected script tests run.
//
//   node scripts/ci/run-tests.mjs hooks
//   node scripts/ci/run-tests.mjs browser [--forbid-only] --shard=N/3
//   node scripts/ci/run-tests.mjs scripts [--affected|--shard=N/2]
//   node scripts/ci/run-tests.mjs app [--shard=client-N/8|server-unit-N/3|mobile-provider|backend-N/5|N/2]
//   node scripts/ci/run-tests.mjs browser [--forbid-only] [--shard=N/2]
//   node scripts/ci/run-tests.mjs live-start
//
// Hosted jobs split client files across client-1/8..client-8/8, run server unit
// tests in three shards, common + mobile + provider-runtime in mobile-provider,
// and split backend stack tests across backend-1/5..backend-5/5 (with serial
// stack files on backend-5/5). Local runs without --shard and the two-way split
// still work.
//
// MEMEX_SELECTED_TESTS holds a JSON list of test files of the job. Then the job
// runs only those, and N/M can have fewer shards than above. plan-tests.ts makes
// the list for a pull request. Without it, all tests run.
//
// browser-scenarios.mjs lists the browser scenarios that run here, and why.
// left-out-tests.mjs lists the tests that do not run here, and why.
import { readFileSync } from "node:fs";
import path from "node:path";
import { installServiceDependencies } from "../../testing/e2e/scripts/service-dependencies.mjs";
import {
  resolveLocalWorkers,
  scheduleScript,
  withStallWatch,
} from "../dev-slot.ts";
import { phase } from "../dev/release-timing.mjs";
import { browserScenarios } from "./browser-scenarios.mjs";
import { leftOutTests } from "./left-out-tests.mjs";
import {
  filtersFor,
  isSelectedShard,
  selectedIn,
  selectedTests,
} from "./selected-tests.mjs";
import { namespaceTool, repoRoot, run, withStack } from "./stack.mjs";
import {
  scriptTestFiles,
  trackedFiles as listFiles,
} from "./tracked-files.mjs";

// How a backend test file says that it needs a running test backend, or a
// PostgreSQL server of its own from the programs of that backend.
const USES_STACK = /\b(createTestBackend|resolveTestStack|startPostgres)\b/;

const trackedFiles = (pattern) => listFiles(repoRoot, pattern);

const readSource = (file) => readFileSync(path.join(repoRoot, file), "utf8");

const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Prints what does not run, and returns the files and titles to leave out. */
function leaveOut(group, files) {
  const entries = leftOutTests[group];
  const leftOutFiles = new Set();
  const titles = [];
  for (const { file, tests, reason } of entries) {
    if (!files.includes(file)) {
      throw new Error(
        `scripts/ci/left-out-tests.mjs names ${file}, which is not a test file of "${group}". Remove or correct the entry.`,
      );
    }
    if (!tests) {
      leftOutFiles.add(file);
      console.log(`Left out: ${file}\n  ${reason}`);
      continue;
    }
    const source = readSource(file);
    for (const title of tests) {
      if (!source.includes(title)) {
        throw new Error(
          `scripts/ci/left-out-tests.mjs names the test "${title}", which ${file} does not have. Remove or correct the entry.`,
        );
      }
      titles.push(title);
      console.log(`Left out: ${file} > ${title}\n  ${reason}`);
    }
  }
  return { files: files.filter((file) => !leftOutFiles.has(file)), titles };
}

async function runHookTests() {
  const { files, titles } = leaveOut(
    "hooks",
    trackedFiles(".agents/hooks/*.test.ts"),
  );
  await run(process.execPath, [
    "--test",
    ...titles.map((title) => `--test-skip-pattern=/^${escapePattern(title)}$/`),
    ...files,
  ]);
}

// Heavy script test files get a higher weight so both CI shards finish at
// roughly the same time and start the slowest file first instead of at the end
// of the alphabetical list.
const SCRIPT_TEST_WEIGHTS = {
  "scripts/release-target-hashes.test.ts": 15,
};

let serviceDependenciesInstalled = false;
async function ensureServiceDependencies() {
  if (serviceDependenciesInstalled) return;
  await installServiceDependencies();
  serviceDependenciesInstalled = true;
}

function selectScriptTests(files, shard) {
  const ordered = [...files].sort(
    (left, right) =>
      (SCRIPT_TEST_WEIGHTS[right] ?? 1) - (SCRIPT_TEST_WEIGHTS[left] ?? 1) ||
      (left < right ? -1 : left > right ? 1 : 0),
  );
  if (!shard) return ordered;
  const [index, total] = shard.split("/").map(Number);
  const buckets = Array.from({ length: total }, () => ({
    weight: 0,
    files: [],
  }));
  for (const file of ordered) {
    let lightest = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < lightest.weight) lightest = buckets[i];
    }
    lightest.files.push(file);
    lightest.weight += SCRIPT_TEST_WEIGHTS[file] ?? 1;
  }
  return buckets[index - 1].files;
}

async function runScriptTests({ affected, shard }) {
  const { files: included, titles } = leaveOut(
    "scripts",
    scriptTestFiles(repoRoot, { affected }),
  );
  let files;
  if (affected) {
    const selector = await import("../run-script-tests.ts");
    files = selector.selectScriptTests({
      root: repoRoot,
      files: included,
      affected,
    });
    console.log(`Affected: ${files.join(", ") || "none"}`);
  } else files = selectScriptTests(included, shard);
  if (files.length === 0) return;
  const localWorkers = resolveLocalWorkers();
  await run(process.execPath, [
    "--test",
    ...(localWorkers ? [`--test-concurrency=${localWorkers}`] : []),
    ...titles.map((title) => `--test-skip-pattern=/^${escapePattern(title)}$/`),
    ...files,
  ]);
}

const backendTestFiles = () => trackedFiles("server/src/**/*.test.ts");
const inServer = (files) => files.map((file) => path.relative("server", file));

// The folders of `include` in client/vitest.config.ts.
const CLIENT_TEST =
  /^client\/(?:build-config|src|touchpoints\/(?:web|extension|in-page-runtimes|obsidian|bookmarklet))\/.*\.test\.tsx?$/;

async function runClientTests(clientShard) {
  // Each client file has its own process and needs no shared service. A hosted
  // runner has four cores; local runs cap concurrency with resolveLocalWorkers.
  const workers = resolveLocalWorkers() ?? 4;
  const args = ["--fileParallelism", `--maxWorkers=${workers}`];
  if (clientShard) args.push(`--shard=${clientShard}`);
  const selected = selectedIn(
    trackedFiles("client").filter((file) => CLIENT_TEST.test(file)),
  );
  if (selected) args.push(...filtersFor(selected));
  await run("pnpm", ["run", "test:ext", ...args]);
}

async function runServerUnitTests(shard) {
  // Non-stack server tests import and spawn server/services/railway/{auth,storage-gateway}.
  await ensureServiceDependencies();
  const all = backendTestFiles().filter(
    (file) => !USES_STACK.test(readSource(file)),
  );
  const files = selectedIn(all) ?? all;
  await run("pnpm", [
    "--filter",
    "server",
    "exec",
    "vitest",
    "run",
    ...(shard ? [`--shard=${shard}`] : []),
    ...inServer(files),
  ]);
}

const MOBILE_PROVIDER_SUITES = [
  { folder: "common/src/", command: ["run", "test:common"] },
  { folder: "client/touchpoints/mobile/", command: ["run", "test:mobile"] },
  {
    folder: "server/services/railway/provider-runtime/src/",
    command: ["--filter", "memex-provider-runtime", "run", "test"],
    isProvider: true,
  },
];

async function runMobileAndProviderTests(providerOptions = []) {
  const selected = selectedIn(
    MOBILE_PROVIDER_SUITES.flatMap(({ folder }) =>
      trackedFiles(folder).filter((file) => /\.test\.tsx?$/.test(file)),
    ),
  );
  for (const { folder, command, isProvider } of MOBILE_PROVIDER_SUITES) {
    const files = selected?.filter((file) => file.startsWith(folder)) ?? [];
    if (selected && files.length === 0) continue;
    await run("pnpm", [
      ...command,
      ...(isProvider ? providerOptions : []),
      ...filtersFor(files),
    ]);
  }
}

async function runBackendTests(backendShard) {
  const { files, titles } = leaveOut(
    "stack",
    backendTestFiles().filter((file) => USES_STACK.test(readSource(file))),
  );
  const all = [
    ...files,
    ...leftOutTests.stack.filter(({ tests }) => !tests).map(({ file }) => file),
  ];
  const selected = selectedIn(all)?.filter((file) => files.includes(file));
  if (selected?.length === 0) return;
  const serverFiles = inServer(selected ?? files);
  const testNamePattern =
    titles.length > 0
      ? [
          "--testNamePattern",
          `^(?!.*(?:${titles.map(escapePattern).join("|")})$)`,
        ]
      : [];
  await ensureServiceDependencies();
  const useStack = async ({ namespace }) => {
    const runVitest = (extraArgs) =>
      run(
        "pnpm",
        [
          "--filter",
          "server",
          "exec",
          "vitest",
          "run",
          ...extraArgs,
          ...testNamePattern,
          ...serverFiles,
        ],
        { env: { MEMEX_TEST_NAMESPACE: namespace } },
      );

    if (!backendShard) {
      await runVitest([]);
      return;
    }

    await runVitest([
      "--project=backend",
      `--shard=${backendShard.index}/${backendShard.total}`,
      // A selection can have only serial files.
      ...(selected ? ["--passWithNoTests"] : []),
    ]);
    if (backendShard.index === backendShard.total) {
      await runVitest(["--project=backend-serial", "--passWithNoTests"]);
    }
  };
  // These tests call only the API. The web app is most of the test build.
  // The workers take over the unfinished work of all users when they start, so
  // a start during the tests would take the work of a test.
  await withStack(useStack, { web: false, workers: true });
}

async function runAppTests(shard) {
  if (shard === undefined) {
    await runClientTests();
    await runServerUnitTests();
    await runMobileAndProviderTests();
    await runBackendTests();
    return;
  }
  if (shard === "1/2") {
    await runClientTests();
    await runServerUnitTests();
    await runMobileAndProviderTests();
    return;
  }
  if (shard === "2/2") {
    await runBackendTests();
    return;
  }
  if (shard.startsWith("server-unit")) {
    await runServerUnitTests(shard.split("-")[2]);
    return;
  }
  if (shard === "mobile-provider") {
    // The sequencer orders the files only in a run with shards. Without it, the
    // slowest file starts almost last, and the job waits for it alone.
    await runMobileAndProviderTests(["--shard=1/1"]);
    return;
  }
  const clientMatch = /^client-([1-8]\/[1-8])$/.exec(shard);
  if (clientMatch) {
    await runClientTests(clientMatch[1]);
    return;
  }
  const backendMatch = /^backend-(\d)\/(\d)$/.exec(shard);
  if (backendMatch) {
    await runBackendTests({
      index: Number(backendMatch[1]),
      total: Number(backendMatch[2]),
    });
    return;
  }
  throw new Error(`Unsupported app test shard "${shard}".`);
}

// Relative durations (seconds at 2 workers) from CI runs so browser shards
// finish together even though the e2e runner visits files alphabetically.
const BROWSER_SCENARIO_WEIGHTS = {
  "testing/e2e/scenarios/annotations/page-notes.e2e.ts": 41,
  "testing/e2e/scenarios/content-viewer/save-local-pdf.e2e.ts": 36,
  "testing/e2e/scenarios/sharing/share-view-link.e2e.ts": 31,
  "testing/e2e/scenarios/settings/appearance.e2e.ts": 17,
  "testing/e2e/scenarios/annotations/edit-note-after-failed-save.e2e.ts": 16,
  "testing/e2e/scenarios/sharing/keyless-view-access.e2e.ts": 15,
  "testing/e2e/scenarios/auth/reject-unrequested-sign-in-callback.e2e.ts": 14,
  "testing/e2e/scenarios/help/account-menu.e2e.ts": 13,
  "testing/e2e/scenarios/save-outbox/import-urls-in-two-tabs.e2e.ts": 12,
  "testing/e2e/scenarios/search/find-saved-page-by-text.e2e.ts": 11,
  "testing/e2e/scenarios/auth/sign-up.e2e.ts": 10,
  "testing/e2e/scenarios/ui-theme/theme-switch.e2e.ts": 6,
  "testing/e2e/scenarios/search/failed-delete.e2e.ts": 6,
  "testing/e2e/scenarios/search/cut-search-stream.e2e.ts": 6,
  "testing/e2e/scenarios/auth/signed-out-gate.e2e.ts": 5,
  "testing/e2e/scenarios/sharing/claim-invite-link.e2e.ts": 3,
};

function estimateAlphabeticalMakespan(items, workers = 2) {
  const sorted = [...items].sort((left, right) =>
    left.file < right.file ? -1 : left.file > right.file ? 1 : 0,
  );
  const loads = Array(workers).fill(0);
  for (const item of sorted) {
    let minIndex = 0;
    for (let i = 1; i < workers; i++) {
      if (loads[i] < loads[minIndex]) minIndex = i;
    }
    loads[minIndex] += BROWSER_SCENARIO_WEIGHTS[item.file] ?? 20;
  }
  return Math.max(0, ...loads);
}

function selectBrowserScenarios(scenarios, shard) {
  if (!shard) return scenarios;
  const [index, total] = shard.split("/").map(Number);
  const ordered = [...scenarios].sort(
    (left, right) =>
      (BROWSER_SCENARIO_WEIGHTS[right.file] ?? 20) -
        (BROWSER_SCENARIO_WEIGHTS[left.file] ?? 20) ||
      (left.file < right.file ? -1 : left.file > right.file ? 1 : 0),
  );
  const buckets = Array.from({ length: total }, () => ({
    weight: 0,
    items: [],
  }));
  for (const scenario of ordered) {
    let best = buckets[0];
    let bestMakespan = estimateAlphabeticalMakespan([...best.items, scenario]);
    for (let i = 1; i < buckets.length; i++) {
      const candidate = buckets[i];
      const makespan = estimateAlphabeticalMakespan([
        ...candidate.items,
        scenario,
      ]);
      if (
        makespan < bestMakespan ||
        (makespan === bestMakespan && candidate.weight < best.weight)
      ) {
        best = candidate;
        bestMakespan = makespan;
      }
    }
    best.items.push(scenario);
    best.weight += BROWSER_SCENARIO_WEIGHTS[scenario.file] ?? 20;
  }
  return buckets[index - 1].items;
}

async function runBrowserTests({ forbidOnly, shard }) {
  const chosen = selectedIn(browserScenarios.map(({ file }) => file));
  const selected = selectBrowserScenarios(
    browserScenarios.filter(({ file }) => !chosen || chosen.includes(file)),
    shard,
  );
  for (const { file, reason } of selected) {
    console.log(`Runs: ${file}\n  ${reason}`);
    // The runner reports a missing file only as "no tests".
    const source = readSource(file);
    if (forbidOnly && /\.only\s*\(/.test(source)) {
      throw new Error(`${file} has a test with .only. Remove it.`);
    }
  }
  if (selected.length === 0) return;
  await ensureServiceDependencies();
  await withStack(({ namespace }) =>
    namespaceTool(
      "run",
      namespace,
      "--as-is",
      ...selected.map(({ file }) => file),
    ),
  );
}

async function expectAnswer({ url, status, init }) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.text();
  if (response.status !== status) {
    throw new Error(
      `${init?.method ?? "GET"} ${new URL(url).pathname} answered ${response.status}, not ${status}: ${body.slice(0, 500)}`,
    );
  }
  return body;
}

// Proves that the built server starts with an empty database, answers from it,
// and stops.
async function runLiveStart() {
  await ensureServiceDependencies();
  await withStack(async ({ namespace, baseUrl, home }) => {
    await expectAnswer({ url: `${baseUrl}/healthz`, status: 200 });
    // Readiness covers sign-in, storage, migrations, functions and workers.
    await expectAnswer({ url: `${baseUrl}/readyz`, status: 200 });
    const page = await expectAnswer({ url: `${baseUrl}/`, status: 200 });
    if (!page.includes("<script")) {
      throw new Error("GET / did not answer with the web app.");
    }
    // Refusing an unknown account reads the migrated account tables.
    const publishableKey = readFileSync(path.join(home, ".env"), "utf8")
      .match(/^MEMEX_PUBLISHABLE_KEY=(.*)$/m)?.[1]
      .replace(/^(['"])(.*)\1$/, "$2");
    const refusal = await expectAnswer({
      url: `${baseUrl}/api/v1/auth/token?grant_type=password`,
      status: 401,
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-memex-key": publishableKey ?? "",
        },
        body: JSON.stringify({
          email: "nobody@example.test",
          password: "not-a-real-password",
        }),
      },
    });
    // A wrong API key also answers 401, before it reads an account.
    if (!refusal.includes("invalid_email_or_password")) {
      throw new Error(`The sign-in was refused for another reason: ${refusal}`);
    }
    await namespaceTool("down", namespace);
    const stillAnswers = await fetch(`${baseUrl}/healthz`).then(
      () => true,
      () => false,
    );
    if (stillAnswers) {
      throw new Error("The server still answers after it was stopped.");
    }
    console.log("The built server started, answered and stopped.");
  });
}

const FULL_APP_SHARD =
  /^(?:client-[1-8]\/8|server-unit(?:-[1-3]\/3)?|mobile-provider|backend-(?:[1-4]\/4|[1-5]\/5)|[12]\/2)$/;
const isAppShard = (name) =>
  selectedTests ? isSelectedShard(name) : FULL_APP_SHARD.test(name);
const SCRIPTS_SHARD = /^[12]\/2$/;
// Selected browser runs can use one to three shards. Local runs also support N/2.
const BROWSER_SHARD = selectedTests
  ? /^(?:1\/1|[12]\/2|[1-3]\/3)$/
  : /^(?:[12]\/2|[1-3]\/3)$/;

const [job, ...options] = process.argv.slice(2);
const shardOptions = options.filter((option) => option.startsWith("--shard="));
if (shardOptions.length > 1) {
  throw new Error(
    `Duplicate --shard option for "${job}": ${shardOptions.join(" ")}`,
  );
}
const shard = shardOptions[0]?.slice("--shard=".length);
const unknown = options.filter(
  (option) =>
    !(
      job === "app" &&
      option.startsWith("--shard=") &&
      isAppShard(option.slice("--shard=".length))
    ) &&
    !(
      job === "scripts" &&
      ((option === "--affected" && !shard) ||
        (option.startsWith("--shard=") &&
          SCRIPTS_SHARD.test(option.slice("--shard=".length))))
    ) &&
    !(
      job === "browser" &&
      (option === "--forbid-only" ||
        (option.startsWith("--shard=") &&
          BROWSER_SHARD.test(option.slice("--shard=".length))))
    ),
);
if (unknown.length > 0) {
  throw new Error(`Unknown option for "${job}": ${unknown.join(" ")}`);
}

const jobs = {
  hooks: runHookTests,
  scripts: () =>
    runScriptTests({ affected: options.includes("--affected"), shard }),
  app: () => runAppTests(shard),
  browser: () =>
    runBrowserTests({ forbidOnly: options.includes("--forbid-only"), shard }),
  "live-start": runLiveStart,
};
if (!jobs[job]) {
  throw new Error(
    `Unknown test job "${job}". Use ${Object.keys(jobs).join(", ")}.`,
  );
}
if (["app", "scripts", "browser", "live-start"].includes(job)) {
  process.env.MEMEX_TEST_QUEUED_AT ??= String(Date.now());
  scheduleScript(`test-${job}`);
  phase("test queue " + job, Number(process.env.MEMEX_TEST_QUEUED_AT))();
  process.on("exit", phase("tests " + job));
  await withStallWatch(() => jobs[job](), `run-tests ${job}`);
} else {
  await jobs[job]();
}
