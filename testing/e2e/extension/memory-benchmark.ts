/**
 * `pnpm run benchmark:extension-memory [--rounds <n>] [--update] [--skip-build]`
 *
 * Measures the memory that the extension adds to a tab, and compares it with
 * testing/e2e/benchmarks/extension-memory.baseline.json. A round takes about a
 * minute. `--update` measures three rounds and saves the numbers there. It reports and never fails for a higher number: the
 * person who changes the in-page UI decides.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { takeExtensionNamespace } from "./namespace.ts";
import type { TabMemory } from "./tab-memory.ts";

interface PageMemory {
  rest: TabMemory;
  open: TabMemory;
  closed: TabMemory;
  firstUseMs: number;
}
interface MemoryReport {
  rounds: number;
  bareTab: TabMemory;
  background: number;
  pages: Record<string, PageMemory>;
}

const { values } = parseArgs({
  options: {
    rounds: { type: "string" },
    update: { type: "boolean", default: false },
    "skip-build": { type: "boolean", default: false },
  },
});
const namespace = await takeExtensionNamespace();
const root = namespace.repoRoot;
const baselineFile = resolve(
  root,
  "testing/e2e/benchmarks/extension-memory.baseline.json",
);
const outputDir = resolve(root, ".cache/extension-memory");
const reportFile = resolve(outputDir, "report.json");
mkdirSync(outputDir, { recursive: true });

function run(args: string[], env: Record<string, string> = {}): number {
  const { status } = spawnSync("pnpm", ["exec", ...args], {
    cwd: root,
    stdio: "inherit",
    // The memory of the real YouTube counts, not that of its stand-in.
    env: { ...process.env, E2E_LIVE_YOUTUBE: "1", ...env },
  });
  return status ?? 1;
}

const prepared = run([
  "tsx",
  "testing/e2e/extension/prepare.ts",
  ...(values["skip-build"] ? ["--skip-build"] : []),
]);
const measured =
  prepared ||
  run(
    [
      "e2e",
      "run",
      "--config",
      "testing/e2e/extension-memory.config.ts",
      "--assertion-timeout",
      "20000",
    ],
    {
      E2E_EXTENSION_PROFILE: "shared",
      E2E_EXTENSION_PROFILE_SUFFIX: "memory",
      E2E_OUTPUT: ".artifacts/extension-memory",
      EXTENSION_MEMORY_REPORT: reportFile,
      EXTENSION_MEMORY_ROUNDS: values.rounds ?? (values.update ? "3" : "1"),
    },
  );
if (process.env.E2E_EXTENSION_KEEP_BACKEND !== "1") {
  spawnSync(
    "node",
    ["testing/e2e/scripts/backend-namespace.mjs", "down", namespace.name],
    { cwd: root, stdio: "inherit" },
  );
}
if (measured !== 0) process.exit(measured);

const readReport = (file: string) =>
  JSON.parse(readFileSync(file, "utf8")) as MemoryReport;
const before = existsSync(baselineFile) ? readReport(baselineFile) : null;
const after = readReport(reportFile);

const mb = (bytes: number) => (bytes / 1_000_000).toFixed(2);
const change = (old: number | undefined, now: number) =>
  old === undefined
    ? `${mb(now)} (new)`
    : `${mb(old)} → ${mb(now)} (Δ ${now >= old ? "+" : ""}${mb(now - old)})`;
const rows = Object.entries(after.pages).map(([name, page]) => {
  const old = before?.pages[name];
  return `| ${[
    name,
    change(old?.rest.jsHeap, page.rest.jsHeap),
    change(old?.open.jsHeap, page.open.jsHeap),
    change(old?.closed.jsHeap, page.closed.jsHeap),
    change(old?.rest.footprint, page.rest.footprint),
    change(old?.open.footprint, page.open.footprint),
    `${old?.firstUseMs ?? "–"} → ${page.firstUseMs}`,
  ].join(" | ")} |`;
});
const table = [
  `Memory that Memex adds to a tab, in MB (baseline → now), ${after.rounds} round(s).`,
  "JavaScript is exact to about 0.05 MB. The tab memory, as Chrome's Task Manager shows it, varies by a few MB.",
  "",
  "| Page | JavaScript at rest | sidebar open | sidebar closed again | tab memory at rest | sidebar open | first use, ms |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...rows,
  "",
  `Background of the extension: ${change(before?.background, after.background)}. Tab without Memex: ${mb(after.bareTab.jsHeap)} JavaScript, ${mb(after.bareTab.footprint)} tab memory.`,
].join("\n");
writeFileSync(resolve(outputDir, "report.md"), `${table}\n`);
process.stdout.write(`\n${table}\n`);
if (values.update) {
  writeFileSync(baselineFile, `${JSON.stringify(after, null, 2)}\n`);
  process.stdout.write(`\nSaved as the baseline.\n`);
}
