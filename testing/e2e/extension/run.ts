/**
 * `pnpm run test:e2e:extension [--skip-build] [e2e run args...]`
 *
 * Provisions the namespace once (prepare.ts), then runs the parts of the suite
 * side by side against that one backend. Each part has its own browser profile,
 * account and report. By default that is one part of `fresh-install` and
 * E2E_EXTENSION_SHARDS parts (4) of `signed-in`. To run chosen parts:
 *
 *   E2E_EXTENSION_PARTS=fresh-1of2,shared-3of4 pnpm run test:e2e:extension
 *
 * Whole files go to the parts, longest first, by the times in weights.json.
 * Files and `--grep` narrow each part, so a part can then have no tests. With
 * E2E_OUTPUT, the report of a part goes to `<E2E_OUTPUT>-<part>/`.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import {
  extensionParts,
  resolveExtensionNamespace,
  takeExtensionNamespace,
} from "./namespace.ts";

const parts = extensionParts(process.env);
const namespace = await takeExtensionNamespace();
const args = process.argv.slice(2);
const prepareArgs = args.filter((arg) => arg === "--skip-build");
const e2eArgs = args.filter((arg) => arg !== "--skip-build");
// A timeout alone (the CI invocation) must still fail on an empty selection.
const { positionals, values } = parseArgs({
  args: e2eArgs,
  strict: false,
  allowPositionals: true,
  options: {
    "assertion-timeout": { type: "string" },
    "action-timeout": { type: "string" },
  },
});
const filtered =
  positionals.length > 0 ||
  [
    "grep",
    "grep-invert",
    "tag",
    "exclude-tag",
    "last-failed",
    "changed-since",
  ].some((key) => key in values);
const children = new Set<ChildProcess>();
// pnpm does not pass a signal on to the runner it starts, so each run gets
// its own process group and a cancel signals the whole group; the runners
// then stop their browsers before this command exits.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) {
      try {
        process.kill(-child.pid!, signal);
      } catch {
        // That run has exited already.
      }
    }
    const exit = () => process.exit(130);
    if (children.size === 0) exit();
    for (const child of children)
      child.on("exit", () => children.size || exit());
  });
}

function run(
  command: string,
  commandArgs: string[],
  env: Record<string, string> = {},
  label?: string,
): Promise<number> {
  const prefix = label ? `[${label}] ` : "";
  process.stdout.write(
    `[extension-e2e] ${prefix}${command} ${commandArgs.join(" ")}\n`,
  );
  const child = spawn(command, commandArgs, {
    cwd: namespace.repoRoot,
    // Runs side by side: prefix every line with the run it came from.
    stdio: label ? ["ignore", "pipe", "pipe"] : "inherit",
    // Its own process group, so a cancel reaches the runner (see above).
    detached: true,
    env: { ...process.env, ...env },
  });
  children.add(child);
  if (label) {
    for (const [stream, out] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const) {
      createInterface({ input: stream! }).on("line", (line) =>
        out.write(`${prefix}${line}\n`),
      );
    }
  }
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      children.delete(child);
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

const prepared = await run("pnpm", [
  "exec",
  "tsx",
  "testing/e2e/extension/prepare.ts",
  ...prepareArgs,
]);
if (prepared !== 0) {
  process.exit(prepared);
}

const runs = parts.map(({ name, mode, index, total }) => {
  const env = {
    E2E_EXTENSION_PARTS: name,
    E2E_EXTENSION_PROFILE: mode,
    E2E_EXTENSION_SHARD: total === 1 ? "" : `${index}/${total}`,
  };
  const profile = resolveExtensionNamespace({ ...process.env, ...env });
  const output = process.env.E2E_OUTPUT
    ? `${process.env.E2E_OUTPUT}-${name}`
    : `.artifacts/extension-${profile.name}-${profile.profileName}`;
  return {
    label: name,
    env: { ...env, E2E_OUTPUT: output },
    output: resolve(namespace.repoRoot, "testing/e2e", output),
  };
});

const started = Date.now();
const codes = await Promise.all(
  runs.map((suite) =>
    run(
      "pnpm",
      [
        "exec",
        "e2e",
        "run",
        "--config",
        "testing/e2e/extension-part.config.ts",
        ...(filtered ? ["--pass-with-no-tests"] : []),
        ...e2eArgs,
      ],
      suite.env,
      suite.label,
    ),
  ),
);
let exitCode = codes.find((code) => code !== 0) ?? 0;

// One summary over the separate reports (the runner has no report merge).
process.stdout.write(
  `\n[extension-e2e] ${runs.length} runs in ${Math.round((Date.now() - started) / 1000)} s\n`,
);
for (const [index, suite] of runs.entries()) {
  const reportFile = resolve(suite.output, "report.json");
  let counts = "no report";
  if (existsSync(reportFile)) {
    const report = JSON.parse(readFileSync(reportFile, "utf8")) as {
      run: {
        startedAt: string;
        finishedAt: string;
        summary: Record<string, number>;
      };
    };
    const { summary } = report.run;
    const seconds = Math.round(
      (Date.parse(report.run.finishedAt) - Date.parse(report.run.startedAt)) /
        1000,
    );
    counts = `${summary.selected ?? 0} selected: ${["passed", "failed", "flaky", "skipped", "interrupted"].map((key) => `${summary[key] ?? 0} ${key}`).join(", ")} in ${seconds} s`;
  }
  process.stdout.write(
    `[extension-e2e]   ${suite.label.padEnd(12)} exit ${codes[index]}  ${counts}  ${suite.output}/summary.md\n`,
  );
}

// docs/agents/e2e-testing.md, "Isolation": the command tears down what it started.
// `down` keeps the data, so the next run starts it again in ~15 s.
if (process.env.E2E_EXTENSION_KEEP_BACKEND !== "1") {
  const down = await run("node", [
    "testing/e2e/scripts/backend-namespace.mjs",
    "down",
    namespace.name,
  ]);
  exitCode ||= down;
}
process.exit(exitCode);
