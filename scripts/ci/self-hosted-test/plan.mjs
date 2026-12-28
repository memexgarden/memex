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
import { TARGET_SPECS } from "../../deploy/release/target-hashes.mjs";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

const inputsOf = ({ paths, packageFields }) => [...paths, ...packageFields];

/** Apart, because an excluded path of one group belongs to another group. */
export const INPUTS = {
  // The same files that make the release workflow publish a new package.
  package: inputsOf(TARGET_SPECS["self-hosted"]),
  extension: inputsOf(TARGET_SPECS.extension),
  // The installer, the CLI, the Railway services and the test itself.
  operations: [
    ".github/actions/ci-plan",
    ".github/actions/self-hosted-test-setup",
    "testing/e2e/captures",
    ".github/actions/playwright-cache",
    ".github/actions/setup-ci-deps",
    ".github/workflows/ci.yml",
    ".github/workflows/self-hosted-test.yml",
    "client/touchpoints/self-hosting",
    "scripts/build-tools/website-installer.ts",
    "scripts/ci/self-hosted-test",
    "server/services/railway",
    "testing/e2e/extension",
    "testing/e2e/page-objects",
    "testing/e2e/page-recordings.ts",
    "testing/e2e/self-hosted.config.ts",
    ":(exclude,glob)**/*.md",
  ],
};

const STEPS = ["testing/e2e/self-hosted", "scripts/website-installer.test.ts"];

const git = (cwd, ...args) => {
  const { status, stdout } = spawnSync("git", args, { cwd, encoding: "utf8" });
  return status === 0 ? stdout.trim() : undefined;
};

const hashInputs = async (root, commit) => {
  const hash = createHash("sha256");
  for (const [name, paths] of Object.entries(INPUTS)) {
    const prefix = `self-hosted test ${name}\0`;
    hash.update(
      await buildInputHash({
        repoRoot: root,
        prefix,
        paths,
        treeish: commit,
        env: {},
      }),
    );
  }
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
