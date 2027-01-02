/**
 * `pnpm run test:live-youtube [e2e run args...]`
 *
 * Starts a test backend, installs the extension and looks at the real
 * YouTube. The findings go to testing/e2e/.artifacts/live-youtube-findings.jsonl.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { browserUserAgent } from "../../../scripts/ci/black-box-groups.mjs";
import { takeExtensionNamespace } from "../extension/namespace.ts";
import { findingsFile } from "./findings.ts";

process.env.E2E_EXTENSION_USER_AGENT ??= browserUserAgent;
process.env.E2E_EXTENSION_PROFILE = "shared";
process.env.E2E_LIVE_YOUTUBE = "1";
const namespace = await takeExtensionNamespace();
rmSync(findingsFile, { force: true });

const run = (command: string, ...args: string[]) =>
  spawnSync(command, args, { cwd: namespace.repoRoot, stdio: "inherit" })
    .status ?? 1;

let exitCode = run("pnpm", "exec", "tsx", "testing/e2e/extension/prepare.ts");
if (exitCode === 0)
  exitCode = run(
    "pnpm",
    "exec",
    "e2e",
    "run",
    "--config",
    "testing/e2e/live-youtube.config.ts",
    ...process.argv.slice(2),
  );
const down = run(
  "node",
  "testing/e2e/scripts/backend-namespace.mjs",
  "down",
  namespace.name,
);
process.exit(exitCode || down);
