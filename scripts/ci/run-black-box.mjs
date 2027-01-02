/* oxlint-disable no-console */
// Runs one group of the scheduled black box suite on a test backend of its own:
//
//   node scripts/ci/run-black-box.mjs <group>
//
// black-box-groups.mjs lists the groups. STRIPE_SECRET_KEY (test mode) comes
// from the environment. Without it the group still runs, and the scenarios that
// need it fail. The reports and the use
// of the computer go to testing/e2e/.artifacts/groups/<group>/.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { extensionSocialReplaySettings } from "../../testing/e2e/fake-openrouter/key.ts";
import { installServiceDependencies } from "../../testing/e2e/scripts/service-dependencies.mjs";
import { prepareUploadFiles } from "../../testing/e2e/scripts/upload-files.mjs";
import {
  backendFiles,
  blackBoxGroups,
  extensionGroupEnv,
  extensionParts,
  webGroup,
} from "./black-box-groups.mjs";
import { readGroup } from "./black-box-results.mjs";
import { namespaceTool, repoRoot, run, withStack } from "./stack.mjs";

const group = process.argv[2];
if (!blackBoxGroups.includes(group)) {
  throw new Error(`Give a group: ${blackBoxGroups.join(", ")}.`);
}

const parts = extensionParts.get(group);
const web = webGroup(group);
const folders = web?.folders.split(" ") ?? [];

const ADMIN = "e2e-admin@example.com";

/** Takes the key out of the environment, so that no build can read it. */
function takeKeys() {
  const stripe = process.env.STRIPE_SECRET_KEY?.trim();
  delete process.env.STRIPE_SECRET_KEY;
  if (stripe && !/^(sk|rk)_test_/.test(stripe)) {
    throw new Error("STRIPE_SECRET_KEY is not a test mode key.");
  }
  return { stripe };
}

/** The secret that the Stripe tool signs forwarded events with. */
function stripeWebhookSecret(stripe) {
  // Only the backend tests use the tool. Others sign their own calls.
  if (!stripe || group !== "backend") {
    return `whsec_${randomBytes(24).toString("hex")}`;
  }
  const secret = execFileSync("stripe", ["listen", "--print-secret"], {
    encoding: "utf8",
    env: { ...process.env, STRIPE_API_KEY: stripe },
  }).trim();
  // Hides it in the log of the run.
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${secret}`);
  return secret;
}

function providerKeys({ stripe }) {
  return [
    // CI starts the stack before the extension runner selects its namespace.
    ...(parts ? extensionSocialReplaySettings : []),
    `E2E_ADMIN_EMAIL=${ADMIN}`,
    `MEMEX_ADMIN_EMAILS=${ADMIN}`,
    `STRIPE_WEBHOOK_SECRET=${stripeWebhookSecret(stripe)}`,
    ...(stripe ? [`STRIPE_SECRET_KEY=${stripe}`] : []),
    "",
  ].join("\n");
}

function watchComputer() {
  const started = Date.now();
  const disk = () => {
    const { blocks, bfree, bsize } = statfsSync(repoRoot);
    return (blocks - bfree) * bsize;
  };
  const diskAtStart = disk();
  let peakMemory = 0;
  let peakDisk = 0;
  const sample = () => {
    peakMemory = Math.max(peakMemory, os.totalmem() - os.freemem());
    peakDisk = Math.max(peakDisk, disk());
  };
  sample();
  const timer = setInterval(sample, 5_000);
  return () => {
    clearInterval(timer);
    sample();
    const gb = (bytes) => Math.round(bytes / 1e7) / 100;
    return {
      runner: `${os.platform()} ${os.arch()}, ${os.availableParallelism()} cores, ${gb(os.totalmem())} GB`,
      seconds: Math.round((Date.now() - started) / 1000),
      peakMemoryGb: gb(peakMemory),
      peakDiskGb: gb(peakDisk),
      addedDiskGb: gb(peakDisk - diskAtStart),
    };
  };
}

const outDir = `testing/e2e/.artifacts/groups/${group}`;

// Two browsers and a backend share four cores, so the default limit of five
// seconds is too short for a page to show. A page that shows within a second
// needs over four while the other worker imports several links.
const assertionLimit = ["--assertion-timeout", "20000"];

function runGroup({ namespace, portOffset, baseUrl }) {
  if (parts) {
    return run("pnpm", ["run", "test:e2e:extension", ...assertionLimit], {
      env: extensionGroupEnv({
        namespace,
        portOffset,
        baseUrl,
        parts,
        outputDir: path.join(repoRoot, outDir, "extension"),
      }),
    });
  }
  if (group === "backend") {
    return run(
      "pnpm",
      [
        "--filter",
        "server",
        "exec",
        "vitest",
        "run",
        "--reporter=default",
        "--reporter=json",
        `--outputFile=${path.join(repoRoot, outDir, "vitest.json")}`,
        ...backendFiles.map((file) => path.relative("server", file)),
      ],
      { env: { MEMEX_TEST_NAMESPACE: namespace } },
    );
  }
  if (!web) throw new Error(`Missing web group: ${group}`);
  return namespaceTool(
    "run",
    namespace,
    "--as-is",
    "--workers",
    String(web.workers),
    ...assertionLimit,
    "--output",
    `${outDir}/web`,
    ...folders.map((name) => `testing/e2e/scenarios/${name}/`),
  );
}

const TEXT_REPORT = /\.(json|xml|md|txt|log|html)$/;

/**
 * Takes the keys out of the text reports and deletes any other file with a
 * key, because the reports leave the runner. A test types a key into the app,
 * so the report of a passed group can have one.
 */
function removeKeysFromReports(keys) {
  const values = Object.values(keys).filter(Boolean);
  let deleted = 0;
  for (const entry of readdirSync(path.join(repoRoot, outDir), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const bytes = readFileSync(file);
    if (!values.some((value) => bytes.includes(value))) continue;
    if (TEXT_REPORT.test(entry.name)) {
      let text = bytes.toString("utf8");
      for (const value of values) text = text.replaceAll(value, "[key]");
      writeFileSync(file, text);
      continue;
    }
    rmSync(file);
    deleted += 1;
    console.error(`Deleted ${path.relative(repoRoot, file)}: it had a key.`);
  }
  return deleted;
}

const keys = takeKeys();
if (folders.includes("user-data-migration")) {
  // The page for data from the first Memex shows its form only in a build with
  // these values. The test does not sign in there.
  process.env.VITE_V1_FIREBASE_API_KEY = "not-a-key";
  process.env.VITE_V1_FIREBASE_AUTH_DOMAIN = "example.com";
  process.env.VITE_V1_FIREBASE_PROJECT_ID = "worldbrain-1057";
}
rmSync(path.join(repoRoot, outDir), { recursive: true, force: true });
mkdirSync(path.join(repoRoot, outDir), { recursive: true });
const computer = watchComputer();
let passed = false;
try {
  await installServiceDependencies();
  await prepareUploadFiles();
  await withStack(runGroup, {
    providerKeys: providerKeys(keys),
    seed: web?.seed ?? false,
    demoSearch: folders.includes("prompt-templates"),
    optional: false,
    web: group !== "backend",
  });
  // A missing report or an empty selection must not count as a pass.
  const { runs } = readGroup(path.join(repoRoot, outDir));
  const executed = runs.map(({ summary }) => summary.executed ?? 0);
  if (executed.length < (parts?.length ?? 1) || executed.includes(0)) {
    throw new Error(`A part of the group ${group} has no report or no test.`);
  }
  console.log(`${group}: ${executed.join(" + ")} tests ran.`);
  passed = true;
} finally {
  if (removeKeysFromReports(keys) > 0) {
    passed = false;
    process.exitCode = 1;
  }
  writeFileSync(
    path.join(repoRoot, outDir, "computer.json"),
    `${JSON.stringify({ passed, ...computer() }, null, 2)}\n`,
  );
}
