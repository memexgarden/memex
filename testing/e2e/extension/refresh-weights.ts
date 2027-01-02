/**
 * Refresh extension E2E shard weights from e2e report.json files.
 *
 * Usage:
 *   pnpm exec tsx testing/e2e/extension/refresh-weights.ts --namespace <ns> [--merge] [--target local|ci] [--write]
 *   pnpm exec tsx testing/e2e/extension/refresh-weights.ts <report-or-dir>... [--merge] [--target local|ci] [--write]
 *
 * Defaults to dry-run preview against testing/e2e/extension/weights.local.json.
 * Pass --write to save changes, and --target ci only when refreshing CI weights.
 */
import {
  existsSync,
  globSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  DEFAULT_WEIGHT_SECONDS,
  type ExtensionWeightsMode,
  splitFiles,
} from "./namespace.ts";

interface E2eReportAttempt {
  durationMs?: number;
}

interface E2eReportResult {
  file: string;
  selected?: boolean;
  status: string;
  attempts?: E2eReportAttempt[];
}

interface E2eReport {
  run?: {
    results?: E2eReportResult[];
  };
}

interface ExtractedReportSeconds {
  seconds: Record<string, number>;
  excluded: Record<string, string[]>;
}

interface WeightsDocument {
  refresh: string;
  seconds: Record<string, number>;
}

interface WeightChange {
  file: string;
  before: number | undefined;
  after: number | undefined;
  delta: number | undefined;
}

interface BuildWeightsOptions {
  existing: WeightsDocument;
  measured: Record<string, number>;
  scenarioFiles: string[];
  merge?: boolean;
  refresh?: string;
}

interface BuildWeightsResult {
  document: WeightsDocument;
  changes: WeightChange[];
  pruned: string[];
  missing: string[];
}

interface RefreshCliOptions {
  namespace?: string;
  inputs: string[];
  target: ExtensionWeightsMode;
  merge: boolean;
  write: boolean;
  repoRoot?: string;
  cwd?: string;
  extensionDir?: string;
  scenarioFiles?: string[];
}

interface RefreshRunResult {
  target: ExtensionWeightsMode;
  targetPath: string;
  reportPaths: string[];
  extracted: ExtractedReportSeconds;
  built: BuildWeightsResult;
  comparison: string;
  output: string;
  wrote: boolean;
}

const DEFAULT_REFRESH_COMMENT: Record<ExtensionWeightsMode, string> = {
  local:
    "Run pnpm exec tsx testing/e2e/extension/refresh-weights.ts --namespace <ns> --write (or pass report.json paths) after a passing local extension E2E run.",
  ci: "Sum run.results[].attempts[].durationMs by file across all report.json parts of each full CI run, then take the mean seconds per file over the latest three runs.",
};

const roundTenths = (value: number) => Math.round(value * 10) / 10;

function normalizeExtensionScenarioFile(rawFile: string): string | undefined {
  const normalized = rawFile.replaceAll("\\", "/").replace(/^\.\//, "");
  let candidate = normalized;
  if (candidate.startsWith("testing/e2e/")) {
    candidate = candidate.slice("testing/e2e/".length);
  } else {
    const marker = candidate.indexOf("/scenarios/extension/");
    if (marker >= 0) {
      candidate = candidate.slice(marker + 1);
    }
  }
  if (
    !candidate.startsWith("scenarios/extension/") ||
    !candidate.endsWith(".e2e.ts")
  ) {
    return undefined;
  }
  return candidate;
}

export function extractReportFileSeconds(
  reports: E2eReport[],
): ExtractedReportSeconds {
  const perReportMs = new Map<string, number[]>();
  const badStatuses = new Map<string, Set<string>>();

  for (const report of reports) {
    const reportTotals = new Map<string, number>();
    for (const result of report.run?.results ?? []) {
      if (result.selected === false) continue;
      const file = normalizeExtensionScenarioFile(result.file);
      if (!file) continue;

      const attempts = result.attempts ?? [];
      if (result.status !== "passed" || attempts.length === 0) {
        let statuses = badStatuses.get(file);
        if (!statuses) {
          statuses = new Set();
          badStatuses.set(file, statuses);
        }
        statuses.add(
          result.status !== "passed" ? result.status : "no-attempts",
        );
        continue;
      }

      let resultMs = 0;
      for (const attempt of attempts) {
        if (
          typeof attempt.durationMs === "number" &&
          Number.isFinite(attempt.durationMs) &&
          attempt.durationMs > 0
        ) {
          resultMs += attempt.durationMs;
        }
      }
      reportTotals.set(file, (reportTotals.get(file) ?? 0) + resultMs);
    }

    for (const [file, totalMs] of reportTotals) {
      let totals = perReportMs.get(file);
      if (!totals) {
        totals = [];
        perReportMs.set(file, totals);
      }
      totals.push(totalMs);
    }
  }

  const excluded: Record<string, string[]> = {};
  for (const file of [...badStatuses.keys()].sort()) {
    excluded[file] = [...badStatuses.get(file)!].sort();
  }

  const seconds: Record<string, number> = {};
  for (const file of [...perReportMs.keys()].sort()) {
    if (badStatuses.has(file)) continue;
    const totals = perReportMs.get(file)!;
    const meanMs =
      totals.reduce((sum, duration) => sum + duration, 0) / totals.length;
    seconds[file] = Math.round(meanMs / 100) / 10;
  }

  return { seconds, excluded };
}

export function buildWeightsDocument(
  options: BuildWeightsOptions,
): BuildWeightsResult {
  const merge = options.merge ?? false;
  const scenarioSet = new Set(options.scenarioFiles);
  const existingSeconds = options.existing.seconds;
  const nextEntries = new Map<string, number>();
  let pruned: string[] = [];

  if (merge) {
    for (const [file, value] of Object.entries(existingSeconds)) {
      nextEntries.set(file, value);
    }
    for (const [file, value] of Object.entries(options.measured)) {
      if (scenarioSet.size === 0 || scenarioSet.has(file)) {
        nextEntries.set(file, value);
      }
    }
  } else {
    pruned = Object.keys(existingSeconds)
      .filter((file) => !scenarioSet.has(file))
      .sort();
    for (const file of options.scenarioFiles) {
      if (file in options.measured) {
        nextEntries.set(file, options.measured[file]!);
      }
    }
  }

  const missing = options.scenarioFiles
    .filter((file) => !(file in options.measured))
    .sort();

  const seconds: Record<string, number> = {};
  for (const file of [...nextEntries.keys()].sort()) {
    seconds[file] = nextEntries.get(file)!;
  }

  const allFiles = [
    ...new Set([...Object.keys(existingSeconds), ...Object.keys(seconds)]),
  ].sort();
  const changes: WeightChange[] = [];
  for (const file of allFiles) {
    const before = existingSeconds[file];
    const after = seconds[file];
    if (before === after) continue;
    const delta =
      before !== undefined && after !== undefined
        ? roundTenths(after - before)
        : undefined;
    changes.push({ file, before, after, delta });
  }

  return {
    document: {
      refresh: options.refresh ?? options.existing.refresh,
      seconds,
    },
    changes,
    pruned,
    missing,
  };
}

function formatSigned(value: number, unit: string): string {
  const rounded = roundTenths(value);
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)}${unit}`;
}

export function formatShardComparison(
  beforeSeconds: Record<string, number>,
  afterSeconds: Record<string, number>,
  scenarioFiles: string[],
  shardCounts: number[] = [4, 5],
): string {
  const sharedFiles = scenarioFiles.filter((file) =>
    file.startsWith("scenarios/extension/signed-in/"),
  );
  const filesToSplit = sharedFiles.length > 0 ? sharedFiles : scenarioFiles;

  const actualSeconds = (files: string[]) =>
    roundTenths(
      files.reduce(
        (sum, file) => sum + (afterSeconds[file] ?? DEFAULT_WEIGHT_SECONDS),
        0,
      ),
    );

  const sections: string[] = [];
  for (const count of shardCounts) {
    if (count < 1 || count > filesToSplit.length) continue;
    const beforeParts = splitFiles(filesToSplit, count, beforeSeconds);
    const afterParts = splitFiles(filesToSplit, count, afterSeconds);
    const beforeTimes = beforeParts.map((part) => actualSeconds(part.files));
    const afterTimes = afterParts.map((part) => actualSeconds(part.files));

    const beforeMin = Math.min(...beforeTimes);
    const beforeMax = Math.max(...beforeTimes);
    const afterMin = Math.min(...afterTimes);
    const afterMax = Math.max(...afterTimes);
    const beforeSpread =
      beforeMin > 0 ? ((beforeMax - beforeMin) / beforeMin) * 100 : 0;
    const afterSpread =
      afterMin > 0 ? ((afterMax - afterMin) / afterMin) * 100 : 0;

    const lines = [`Shared shards (${count}):`];
    for (let index = 0; index < count; index++) {
      const before = beforeTimes[index]!;
      const after = afterTimes[index]!;
      lines.push(
        `  shared-${index + 1}of${count}: ${before.toFixed(1)}s -> ${after.toFixed(1)}s (Δ ${formatSigned(after - before, "s")})`,
      );
    }
    lines.push(
      `  max: ${beforeMax.toFixed(1)}s -> ${afterMax.toFixed(1)}s (Δ ${formatSigned(afterMax - beforeMax, "s")})`,
    );
    lines.push(
      `  spread: ${beforeSpread.toFixed(1)}% -> ${afterSpread.toFixed(1)}% (Δ ${formatSigned(afterSpread - beforeSpread, "pp")})`,
    );
    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n");
}

export function weightsTargetPath(
  target: ExtensionWeightsMode,
  extensionDir: string = import.meta.dirname,
): string {
  if (target === "local") return resolve(extensionDir, "weights.local.json");
  if (target === "ci") return resolve(extensionDir, "weights.json");
  throw new Error(`--target must be "local" or "ci", got "${String(target)}"`);
}

function findReportsInDirectory(directory: string): string[] {
  const direct = join(directory, "report.json");
  if (existsSync(direct) && statSync(direct).isFile()) {
    return [direct];
  }
  const found: string[] = [];
  for (const entry of readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile() && entry.name === "report.json") {
      found.push(join(entry.parentPath, entry.name));
    }
  }
  return found.sort();
}

export function collectReportPaths(options: {
  namespace?: string;
  inputs: string[];
  repoRoot: string;
  cwd: string;
}): string[] {
  const collected = new Set<string>();

  if (options.namespace) {
    const pattern = `testing/e2e/.artifacts/extension-${options.namespace}-*/report.json`;
    const prefix = `extension-${options.namespace}-`;
    const totals = new Map<string, number>();
    for (const match of globSync(pattern, { cwd: options.repoRoot }).sort()) {
      const profile = basename(dirname(match)).slice(prefix.length);
      // An unsplit profile has no shard number. A profile suffix can follow either form.
      const parsed = /^(fresh|shared)(?:-\d+of(\d+))?(?:-|$)/.exec(profile);
      if (!parsed) continue;
      const mode = parsed[1]!;
      const total = Number(parsed[2] ?? 1);
      const previous = totals.get(mode);
      if (previous !== undefined && previous !== total) {
        throw new Error(
          `Conflicting shard totals for ${mode} in namespace "${options.namespace}" (${previous} and ${total}). Pass explicit report directories or clean old artifacts before using --namespace.`,
        );
      }
      totals.set(mode, total);
      collected.add(resolve(options.repoRoot, match));
    }
    if (!collected.size) {
      throw new Error(`No report files matched "${pattern}".`);
    }
  }

  for (const input of options.inputs) {
    const resolved = resolve(options.cwd, input);
    if (!existsSync(resolved)) {
      throw new Error(`Report path does not exist: ${input}`);
    }
    const stats = statSync(resolved);
    if (stats.isFile()) {
      collected.add(resolved);
    } else if (stats.isDirectory()) {
      const nested = findReportsInDirectory(resolved);
      if (nested.length === 0) {
        throw new Error(`No report.json found under directory: ${input}`);
      }
      for (const reportPath of nested) {
        collected.add(reportPath);
      }
    }
  }

  if (collected.size === 0) {
    throw new Error(
      "Pass --namespace <ns> or one or more report.json file/directory paths.",
    );
  }
  return [...collected].sort();
}

function readWeightsDocument(
  filePath: string,
  target: ExtensionWeightsMode,
): WeightsDocument {
  if (!existsSync(filePath)) {
    return { refresh: DEFAULT_REFRESH_COMMENT[target], seconds: {} };
  }
  return JSON.parse(readFileSync(filePath, "utf8")) as WeightsDocument;
}

export function runRefreshWeights(
  options: RefreshCliOptions,
): RefreshRunResult {
  const extensionDir = options.extensionDir ?? import.meta.dirname;
  const repoRoot = options.repoRoot ?? resolve(extensionDir, "../../..");
  const cwd = options.cwd ?? process.cwd();
  const targetPath = weightsTargetPath(options.target, extensionDir);
  const reportPaths = collectReportPaths({
    namespace: options.namespace,
    inputs: options.inputs,
    repoRoot,
    cwd,
  });

  const reports = reportPaths.map(
    (reportPath) => JSON.parse(readFileSync(reportPath, "utf8")) as E2eReport,
  );
  const extracted = extractReportFileSeconds(reports);
  const scenarioFiles =
    options.scenarioFiles ??
    globSync("scenarios/extension/**/*.e2e.ts", {
      cwd: resolve(extensionDir, ".."),
    }).sort();

  const existing = readWeightsDocument(targetPath, options.target);
  const ciFallback =
    options.target === "local"
      ? readWeightsDocument(weightsTargetPath("ci", extensionDir), "ci").seconds
      : {};

  const built = buildWeightsDocument({
    existing,
    measured: extracted.seconds,
    scenarioFiles,
    merge: options.merge,
  });

  if (!options.merge && built.missing.length > 0) {
    const excludedNote =
      Object.keys(extracted.excluded).length > 0
        ? ` Excluded files without passing timings: ${Object.entries(
            extracted.excluded,
          )
            .map(([file, statuses]) => `${file} (${statuses.join(", ")})`)
            .join("; ")}.`
        : "";
    throw new Error(
      `Missing passing timings for ${built.missing.length} scenario file(s): ${built.missing.join(", ")}.${excludedNote} Pass --merge to update only measured passing files.`,
    );
  }

  const beforeEffective =
    options.target === "local"
      ? { ...ciFallback, ...existing.seconds }
      : existing.seconds;
  const afterEffective =
    options.target === "local"
      ? { ...ciFallback, ...built.document.seconds }
      : built.document.seconds;
  const comparison = formatShardComparison(
    beforeEffective,
    afterEffective,
    scenarioFiles,
    [4, 5],
  );

  let wrote = false;
  if (options.write) {
    writeFileSync(
      targetPath,
      `${JSON.stringify(built.document, null, 2)}\n`,
      "utf8",
    );
    wrote = true;
  }

  const lines: string[] = [
    `${wrote ? "Wrote" : "Dry run for"} ${options.target} weights: ${targetPath}`,
    `Reports read: ${reportPaths.length} (${Object.keys(extracted.seconds).length} passing files measured)`,
  ];

  const excludedEntries = Object.entries(extracted.excluded);
  if (excludedEntries.length > 0) {
    lines.push("", "Excluded (selected results without passing timings):");
    for (const [file, statuses] of excludedEntries) {
      lines.push(`  ! ${file}: ${statuses.join(", ")}`);
    }
  }

  if (built.changes.length === 0) {
    lines.push("", "File changes: none");
  } else {
    lines.push("", `File changes (${built.changes.length}):`);
    for (const change of built.changes) {
      if (change.before === undefined && change.after !== undefined) {
        lines.push(`  + ${change.file}: ${change.after.toFixed(1)}s`);
      } else if (change.before !== undefined && change.after === undefined) {
        lines.push(`  - ${change.file}: ${change.before.toFixed(1)}s (pruned)`);
      } else if (change.before !== undefined && change.after !== undefined) {
        lines.push(
          `  ~ ${change.file}: ${change.before.toFixed(1)}s -> ${change.after.toFixed(1)}s (Δ ${formatSigned(change.delta ?? 0, "s")})`,
        );
      }
    }
  }

  if (comparison) {
    lines.push("", comparison);
  }

  if (!wrote) {
    lines.push("", "Re-run with --write to save.");
  }

  return {
    target: options.target,
    targetPath,
    reportPaths,
    extracted,
    built,
    comparison,
    output: `${lines.join("\n")}\n`,
    wrote,
  };
}

function parseCliArgs(argv: string[]): RefreshCliOptions | "help" {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      namespace: { type: "string" },
      target: { type: "string", default: "local" },
      merge: { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return "help";
  const target = values.target;
  if (target !== "local" && target !== "ci") {
    throw new Error(`--target must be "local" or "ci", got "${target}"`);
  }
  return {
    namespace: values.namespace?.trim() || undefined,
    inputs: positionals,
    target,
    merge: values.merge,
    write: values.write,
  };
}

function usageText(): string {
  return [
    "Usage:",
    "  pnpm exec tsx testing/e2e/extension/refresh-weights.ts --namespace <ns> [--merge] [--target local|ci] [--write]",
    "  pnpm exec tsx testing/e2e/extension/refresh-weights.ts <report-or-dir>... [--merge] [--target local|ci] [--write]",
    "",
    "Options:",
    "  --namespace <ns>      Read testing/e2e/.artifacts/extension-<ns>-*/report.json",
    "  --target <local|ci>   Target weights file (default: local -> weights.local.json)",
    "  --merge               Update only measured passing files on top of existing weights",
    "  --write               Write changes to the target file (default: dry-run preview)",
    "  -h, --help            Show this help",
    "",
  ].join("\n");
}

function main(argv: string[]): void {
  const parsed = parseCliArgs(argv);
  if (parsed === "help") {
    process.stdout.write(usageText());
    return;
  }
  const result = runRefreshWeights(parsed);
  process.stdout.write(result.output);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) ===
    resolve(dirname(fileURLToPath(import.meta.url)), "refresh-weights.ts")
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`refresh-weights: ${message}\n`);
    process.exitCode = 1;
  }
}
