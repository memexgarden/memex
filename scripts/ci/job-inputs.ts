// The input keys of the hosted jobs in `.github/workflows/ci.yml`. It narrows
// the keys of the template's `ci-inputs.ts`: the app tests get one key per
// suite, and the browser tests and live start leave out tests that they never
// load. A file that no rule below names stays in every key. A file that a rule
// leaves out goes back into the key when code of the job names it.
//
// The `plan` job runs this file before the install, so it can import only
// built-in Node modules and files of this repository.
import { revisionOrder } from "../../server/scripts/database/migration-plan.mjs";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cacheKeysFromHashes,
  hashJobInputs,
  type HostedOnlyJobName,
  loadProjectCiInputs,
  matchesJobInput,
  type ProjectCiInputs,
  readGitEntries,
  type StageEntry,
} from "../ci-inputs.ts";
import { browserScenarios } from "./browser-scenarios.mjs";
import { createReferenceReader } from "./input-references.ts";

export const APP_SUITES = [
  "client",
  "server-unit",
  "backend",
  "mobile-provider",
] as const;
export const SELECTED_MARKER_JOBS = [...APP_SUITES, "browser"] as const;
export const HOSTED_JOBS = [...SELECTED_MARKER_JOBS, "live-start"] as const;

export type HostedJob = (typeof HOSTED_JOBS)[number];
type ReadFile = (file: string) => string;

const TEMPLATE_JOB = {
  client: "appTests",
  "server-unit": "appTests",
  backend: "appTests",
  "mobile-provider": "appTests",
  browser: "browser",
  "live-start": "liveStart",
} as const satisfies Record<HostedJob, HostedOnlyJobName>;

const TEST_FILE = /\.test\.tsx?$/;
// Code that only tests load, unless the walk below finds another user.
const SERVER_TEST_HELPER =
  /^server\/(?:src|services\/railway\/provider-runtime\/src)\/(?:.*\/)?(?:test-[^/]+|tests\/[^/]+)\.ts$/;
const CLIENT_TESTS =
  /^client\/(?:build-config|src|touchpoints\/(?:web|extension|in-page-runtimes|obsidian|bookmarklet))\//;
const MOBILE_PROVIDER_TESTS =
  /^(?:client\/touchpoints\/mobile|common\/src|server\/services\/railway\/provider-runtime\/src)\//;
// The same rule as in run-tests.mjs, which selects the files of both suites.
const USES_STACK = /\b(createTestBackend|resolveTestStack|startPostgres)\b/;

const MOBILE_APP = ["client/touchpoints/mobile/"];
// The server suites run the server, the self-hosting tools and the SDK.
const CLIENT_APPS = [
  ...MOBILE_APP,
  "client/build-config/",
  "client/public/",
  "client/src/features/",
  "client/touchpoints/extension/",
  "client/touchpoints/in-page-runtimes/",
  "client/touchpoints/obsidian/",
  "client/touchpoints/web/",
  "client/vite-plugins/",
];
const LEFT_OUT: Record<HostedJob, readonly string[]> = {
  client: MOBILE_APP,
  "server-unit": CLIENT_APPS,
  backend: CLIENT_APPS,
  "mobile-provider": [],
  browser: [
    "testing/e2e/black-box-coverage.json",
    "testing/e2e/coverage-plan/",
    "testing/e2e/extension/",
    "testing/e2e/extension.config.ts",
    "testing/e2e/extension-part.config.ts",
    "testing/e2e/mobile/",
    "testing/e2e/mobile.config.ts",
    "testing/e2e/openhands/",
    "testing/e2e/openhands_tools/",
    "testing/e2e/page-objects/mobile/",
    "testing/e2e/self-hosted/",
    "testing/e2e/self-hosted.config.ts",
  ],
  "live-start": [],
};
// Each names the setup files of its own suite.
const VITEST: Record<HostedJob, readonly string[]> = {
  client: ["client/vitest.config.ts"],
  "server-unit": ["server/vitest.config.ts"],
  backend: ["server/vitest.config.ts"],
  "mobile-provider": [
    "client/touchpoints/mobile/vitest.config.ts",
    "common/vitest.config.ts",
    "server/services/railway/provider-runtime/vitest.config.ts",
  ],
  browser: [],
  "live-start": [],
};
// This names the folder of the mobile app to leave it out of a style scan.
const SKIPS_MOBILE_APP = "client/build-config/plugins/chunk-utilities.ts";
// Where the code of a job starts. The walk follows it into other folders.
const SERVER_CODE =
  /^(?:server|common\/src|client\/touchpoints\/(?:self-hosting|sdk))\//;
const APP_CODE = /^(?:client|server|common)\//;
const SELECTED_SCENARIOS = new Set(browserScenarios.map(({ file }) => file));

const isIn = (rules: readonly string[], file: string) =>
  rules.some((rule) => file.startsWith(rule));

/** The suite that runs a test file, or undefined for each other file. */
export function suiteOfTest(file: string, read: ReadFile) {
  if (!TEST_FILE.test(file)) return undefined;
  if (CLIENT_TESTS.test(file)) return "client";
  if (MOBILE_PROVIDER_TESTS.test(file)) return "mobile-provider";
  if (file.startsWith("server/src/")) {
    return USES_STACK.test(read(file)) ? "backend" : "server-unit";
  }
  return undefined;
}

function isLeftOut(job: HostedJob, file: string, read: ReadFile): boolean {
  const suite = suiteOfTest(file, read);
  if (suite) return suite !== job;
  if (file.startsWith("testing/e2e/scenarios/") && file.endsWith(".e2e.ts")) {
    return job === "browser" && !SELECTED_SCENARIOS.has(file);
  }
  return SERVER_TEST_HELPER.test(file) || isIn(LEFT_OUT[job], file);
}

function isCodeOf(job: HostedJob, file: string): boolean {
  if (file.endsWith("/vitest.config.ts")) return VITEST[job].includes(file);
  // Follow the launchers that the hosted jobs use. The full local runner
  // also names tests and apps that those jobs never run.
  if (file.startsWith("testing/e2e/pglite/")) return true;
  if (job === "browser" && SELECTED_SCENARIOS.has(file)) return true;
  if (file === "scripts/ci/stack.mjs") {
    return job === "backend" || job === "browser" || job === "live-start";
  }
  if (job === "server-unit" || job === "backend") return SERVER_CODE.test(file);
  return APP_CODE.test(file);
}

export function hostedJobInputs(
  tracked: readonly string[],
  project: ProjectCiInputs,
  read: ReadFile,
): Record<HostedJob, Set<string>> {
  const referencesOf = createReferenceReader(tracked, read);
  const isFile = new Set(tracked);
  const inputsOf = (job: HostedJob) => {
    const inputs = new Set<string>();
    const leftOut = new Set<string>();
    for (const file of tracked) {
      if (!matchesJobInput(TEMPLATE_JOB[job], file, project)) continue;
      (isLeftOut(job, file, read) ? leftOut : inputs).add(file);
    }
    const add = (file: string) => {
      if (leftOut.delete(file)) inputs.add(file);
      if (seen.has(file)) return;
      seen.add(file);
      queue.push(file);
    };
    const queue = [...inputs].filter((file) => isCodeOf(job, file));
    const seen = new Set(queue);
    for (let from = queue.pop(); from; from = queue.pop()) {
      for (const name of referencesOf(from)) {
        // The server configuration names tests only to run them one at a time.
        if (from.endsWith("/vitest.config.ts") && TEST_FILE.test(name)) {
          continue;
        }
        if (isFile.has(name)) {
          add(name);
          continue;
        }
        // A folder above the left-out ones is only the root of other paths.
        const folder = `${name}/`;
        if (from === SKIPS_MOBILE_APP || !isIn(LEFT_OUT[job], folder)) continue;
        for (const file of leftOut) {
          if (file.startsWith(folder) && !TEST_FILE.test(file)) add(file);
        }
      }
    }
    return inputs;
  };
  const result = Object.fromEntries(
    HOSTED_JOBS.map((job) => [job, inputsOf(job)]),
  ) as Record<HostedJob, Set<string>>;
  // A file that no suite claims must not skip all of them.
  for (const file of tracked) {
    if (
      matchesJobInput("appTests", file, project) &&
      !APP_SUITES.some((suite) => result[suite].has(file))
    ) {
      for (const suite of APP_SUITES) result[suite].add(file);
    }
  }
  return result;
}

function hashHostedJobs(
  order: string,
  entries: readonly StageEntry[],
  project: ProjectCiInputs,
  read: ReadFile,
): Record<HostedJob, string> {
  const inputs = hostedJobInputs(
    entries.map(({ file }) => file),
    project,
    read,
  );
  return Object.fromEntries(
    HOSTED_JOBS.map((job) => {
      const hash = createHash("sha256").update(order);
      for (const { mode, sha, file } of entries) {
        if (inputs[job].has(file)) hash.update(`${mode} ${sha}\t${file}\n`);
      }
      return [job, hash.digest("hex")];
    }),
  ) as Record<HostedJob, string>;
}

export function hostedMarkerKeys(
  order: string,
  entries: readonly StageEntry[],
  project: ProjectCiInputs,
  read: ReadFile,
): Record<HostedJob, string> {
  const hashes = hashHostedJobs(order, entries, project, read);
  return Object.fromEntries(
    HOSTED_JOBS.map((job) => [job, `${job}-passed-${hashes[job]}`]),
  ) as Record<HostedJob, string>;
}

/** The outputs of the plan step, from the files in the Git index. The script tests keep the template's key. */
function hostedKeys(root: string): Record<string, string> {
  const entries = readGitEntries(root);
  const project = loadProjectCiInputs(root);
  const order = JSON.stringify(revisionOrder(root, "HEAD"));
  const hashes = hashHostedJobs(order, entries, project, (file) =>
    readFileSync(path.join(root, file), "utf8"),
  );
  return {
    "migration-order": order,
    "scripts-key": cacheKeysFromHashes(hashJobInputs(entries, project))[
      "scripts-key"
    ],
    ...Object.fromEntries(
      HOSTED_JOBS.map((job) => [`${job}-key`, `${job}-passed-${hashes[job]}`]),
    ),
    ...Object.fromEntries(
      SELECTED_MARKER_JOBS.map((job) => [
        `${job}-selected-key`,
        `${job}-selected-${hashes[job]}`,
      ]),
    ),
  };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const lines = Object.entries(hostedKeys(process.cwd()))
    .map(([name, key]) => `${name}=${key}\n`)
    .join("");
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, lines);
  } else {
    process.stdout.write(lines);
  }
}
