/* oxlint-disable no-console */
// An isolated local backend (a namespace of testing/e2e/scripts/
// backend-namespace.mjs) for one CI job or one local ship step. By default it
// starts with no provider key and an empty database. It is deleted afterwards.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unansweredRequests } from "../../testing/e2e/scripts/unanswered-requests.mjs";
import { takeTestServer } from "../dev/machine-lock.mjs";

export const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const namespace = process.env.MEMEX_CI_NAMESPACE?.trim() || "ci";
// 7000 puts the highest ports above the range that Linux gives to outgoing
// connections (32768-60999), so none of them takes a port of the stack.
// The stacks of several checkouts can run together on one computer.
const configuredOffset = process.env.MEMEX_CI_PORT_OFFSET?.trim();
const portOffsets = configuredOffset
  ? [configuredOffset]
  : ["7000", "7100", "7200", "7300", "7400"];
const home = path.join(repoRoot, ".cache/e2e", namespace);

export function run(command, args, { env, cwd = repoRoot } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("close", (code, signal) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              `${command} ${args.slice(0, 4).join(" ")} ended with ${signal ?? `exit code ${code}`}.`,
            ),
          ),
    );
  });
}

export const namespaceTool = (...args) =>
  run(process.execPath, ["testing/e2e/scripts/backend-namespace.mjs", ...args]);

function printLogs() {
  const infoFile = path.join(home, "namespace.json");
  if (!existsSync(infoFile)) return;
  const { logsDir } = JSON.parse(readFileSync(infoFile, "utf8"));
  if (!existsSync(logsDir)) return;
  for (const name of readdirSync(logsDir)) {
    if (!name.endsWith(".log")) continue;
    const lines = readFileSync(path.join(logsDir, name), "utf8").split("\n");
    console.log(`--- ${name}\n${lines.slice(-40).join("\n")}`);
  }
}

/** A test that needs an answer which the fake OpenRouter lacks must fail. */
function checkAnswers(logsDir) {
  const requests = unansweredRequests(logsDir);
  if (requests.length === 0) return;
  throw new Error(
    `The fake OpenRouter had no answer for ${requests.length} request(s):\n${[...new Set(requests)].join("\n")}`,
  );
}

/**
 * The first request starts the background workers. They answer 503 until each
 * runner is ready.
 */
export async function startWorkers(origin) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const { status } = await fetch(`${origin}/ping`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (status === 200) return;
    if (status !== 503 || Date.now() > deadline) {
      throw new Error(`The background workers answered ${status} to /ping.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * @param {{providerKeys?: string, seed?: boolean | string[], demoSearch?: boolean, optional?: boolean}} [options]
 */
export function namespaceStartupFlags({
  providerKeys,
  seed,
  demoSearch = providerKeys !== undefined,
  optional = providerKeys !== undefined,
} = {}) {
  const flags = [];
  if (Array.isArray(seed)) {
    if (!seed.length) flags.push("--no-seed");
    for (const name of seed) flags.push("--preset", name);
  } else if (seed === true) {
    flags.push("--seed");
  } else if (seed === false || providerKeys === undefined) {
    flags.push("--no-seed");
  }
  if (!demoSearch) flags.push("--no-demo-search");
  if (!optional) flags.push("--no-optional");
  return flags;
}

/** Builds what changed, starts the backend, runs `use`, and deletes it. */
export async function withStack(use, options = {}) {
  const { providerKeys, web = true, workers = false } = options;
  const server = await takeTestServer(home, () => portOffsets);
  const { portOffset } = server;
  // Ctrl-C also reaches the running child, so the cleanup below still runs.
  const keepAlive = () => {};
  process.on("SIGINT", keepAlive);
  process.on("SIGTERM", keepAlive);
  try {
    // `up` downloads the pinned programs that this folder does not have.
    mkdirSync(path.join(repoRoot, ".cache/native-backend/programs"), {
      recursive: true,
    });
    const parts = web ? [] : ["--no-web"];
    await namespaceTool("build", ...parts);
    // What an interrupted run left behind.
    if (existsSync(home)) await namespaceTool("destroy", namespace);
    if (providerKeys !== undefined) {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      writeFileSync(path.join(home, "provider-keys.env"), providerKeys, {
        mode: 0o600,
      });
    }
    await namespaceTool(
      "up",
      namespace,
      "--port-offset",
      portOffset,
      ...parts,
      ...namespaceStartupFlags(options),
    );
    const { baseUrl, logsDir, ports } = JSON.parse(
      readFileSync(path.join(home, "namespace.json"), "utf8"),
    );
    if (workers) await startWorkers(`http://127.0.0.1:${ports.workers}`);
    await use({ namespace, home, baseUrl, portOffset });
    checkAnswers(logsDir);
  } catch (error) {
    // The cleanup deletes the logs, and nobody can look at a CI runner.
    if (process.env.CI) printLogs();
    throw error;
  } finally {
    if (existsSync(home)) await namespaceTool("destroy", namespace);
    server.release();
    process.off("SIGINT", keepAlive);
    process.off("SIGTERM", keepAlive);
  }
}
