/* oxlint-disable no-console -- The command reports its choice in the terminal. */
// Decides whether the self-hosted release test runs, as a step of the `plan`
// job in .github/workflows/ci.yml:
//
//   node scripts/ci/self-hosted-test/plan.mjs --base HEAD^1
//
// The job runs it before the install, so it imports only Node modules and files
// of this repository.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildInputHash } from "../../../testing/e2e/scripts/build-inputs.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

/**
 * Only the setup of a self-hosted server and this test. The app, the extension
 * and the other server code have their own tests, so their changes do not
 * start this one.
 */
export const INPUTS = [
  // The installer, the CLI, the launcher and the services of an installation.
  "client/touchpoints/self-hosting",
  "scripts/build-tools/website-installer.ts",
  "server/launcher",
  ":(exclude)server/launcher/bench-machine*",
  ":(exclude)server/launcher/migrate-from-compose*",
  "server/services/railway",
  "server/src/features/self-hosting",
  // The build and the release of its package.
  "scripts/build-tools/*self-host*.mjs",
  "scripts/build-tools/bundle-launcher.mjs",
  "scripts/build-tools/bundle-migration-runner.mjs",
  "scripts/deploy/release/self-hosted.mjs",
  "scripts/deploy/release/self-hosted-inputs.mjs",
  ".github/workflows/release-self-hosted.yml",
  // The test itself.
  ".github/actions/self-hosted-test-setup",
  ".github/workflows/self-hosted-test.yml",
  "scripts/ci/self-hosted-test",
  "testing/e2e/self-hosted.config.ts",
  // Only this test creates the first administrator of a server.
  "testing/e2e/page-objects/sign-up-page-object.ts",
  ":(exclude,glob)**/*.md",
];

const STEPS = ["testing/e2e/self-hosted", "scripts/website-installer.test.ts"];

const git = (cwd, ...args) => {
  const { status, stdout } = spawnSync("git", args, { cwd, encoding: "utf8" });
  return status === 0 ? stdout.trim() : undefined;
};

const hashInputs = async (root, commit) => {
  const hash = createHash("sha256");
  hash.update(
    await buildInputHash({
      repoRoot: root,
      prefix: "self-hosted test\0",
      paths: INPUTS,
      treeish: commit,
      env: {},
    }),
  );
  // Include the tests omitted by buildInputHash.
  for (const step of STEPS) {
    hash.update(step + "\0");
    hash.update(
      git(root, "rev-parse", "-q", "--verify", `${commit}:${step}`) ?? "",
    );
  }
  return hash.digest("hex");
};

/**
 * The upgrade key covers both commits. It is empty when HEAD has the same inputs as
 * `base`. It compares commits, so an uncommitted change does not count.
 */
export async function planSelfHostedTest({ root = repoRoot, base }) {
  const [before, after] = [base, "HEAD"].map((ref) => {
    const commit = git(root, "rev-parse", "-q", "--verify", `${ref}^{commit}`);
    // The job must fail then, and not select or skip the test.
    if (!commit) throw new Error(`There is no commit ${ref}.`);
    return hashInputs(root, commit);
  });
  const key = await after;
  const baseKey = await before;
  if (baseKey === key) return "";
  const pair = createHash("sha256").update(baseKey).update(key).digest("hex");
  return `self-hosted-passed-${pair}`;
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const { values } = parseArgs({ options: { base: { type: "string" } } });
  if (!values.base) throw new Error("Give --base <ref>.");
  const key = await planSelfHostedTest({ base: values.base });
  console.log(key ? `Self-hosted Memex changed: ${key}` : "No change.");
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `key=${key}\n`);
  }
}
