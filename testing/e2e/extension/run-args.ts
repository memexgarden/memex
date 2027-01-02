import { parseArgs } from "node:util";

export const DEFAULT_FAST_FAIL_LIMIT = 2;

const RECORDING_MODES = [
  "off",
  "on",
  "retain-on-failure",
  "on-first-retry",
  "on-all-retries",
] as const;

type RecordingMode = (typeof RECORDING_MODES)[number];

/**
 * Every `e2e run` option that takes a value as its next argument, so
 * space-separated values such as `--max-failures 2` or `--video off` are not
 * treated as positional scenario filters (`filtered = true`).
 */
const E2E_STRING_OPTIONS = [
  "assertion-timeout",
  "action-timeout",
  "max-failures",
  "max-duration",
  "retries",
  "workers",
  "repeat-each",
  "video",
  "trace",
  "output",
  "reporter",
  "grep",
  "grep-invert",
  "tag",
  "tag-mode",
  "exclude-tag",
  "changed-since",
  "target",
  "agent",
  "cache-dir",
  "timings",
  "shard",
  "config",
] as const;

const E2E_STRING_OPTION_SET = new Set<string>(
  E2E_STRING_OPTIONS.map((name) => `--${name}`),
);

const OPTIONAL_VALUE_OPTIONS = new Set(["--video", "--trace"]);

const FILTER_OPTION_KEYS = [
  "grep",
  "grep-invert",
  "tag",
  "exclude-tag",
  "last-failed",
  "changed-since",
] as const;

interface ParsedExtensionRunArgs {
  skipBuild: boolean;
  prepareArgs: string[];
  e2eArgs: string[];
  filtered: boolean;
  fastFail: boolean;
  maxFailures: number | undefined;
}

function isCiEnv(env: NodeJS.ProcessEnv): boolean {
  const value = env.CI?.trim().toLowerCase();
  return Boolean(value && value !== "0" && value !== "false");
}

function parsePositiveInteger(raw: string, name: string): number {
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function parseEnvFastFail(env: NodeJS.ProcessEnv): boolean {
  const raw = env.E2E_EXTENSION_FAST_FAIL?.trim().toLowerCase();
  if (!raw || raw === "0" || raw === "false") return false;
  if (raw === "1" || raw === "true") return true;
  throw new Error(
    `E2E_EXTENSION_FAST_FAIL must be "1" or "0", got "${env.E2E_EXTENSION_FAST_FAIL}"`,
  );
}

function recordingMode(
  env: NodeJS.ProcessEnv,
  name: "E2E_EXTENSION_VIDEO" | "E2E_EXTENSION_TRACE",
): RecordingMode {
  const raw = env[name]?.trim();
  if (!raw) return "retain-on-failure";
  const mode = RECORDING_MODES.find((value) => value === raw);
  if (mode) return mode;
  throw new Error(
    `${name} must be one of ${RECORDING_MODES.join(", ")}, got "${raw}"`,
  );
}

export function resolveExtensionVideoMode(
  env: NodeJS.ProcessEnv = process.env,
) {
  return recordingMode(env, "E2E_EXTENSION_VIDEO");
}

export function resolveExtensionTraceMode(
  env: NodeJS.ProcessEnv = process.env,
) {
  return recordingMode(env, "E2E_EXTENSION_TRACE");
}

function insertBeforeDoubleDash(target: string[], extra: string[]): void {
  const separator = target.indexOf("--");
  if (separator === -1) {
    target.push(...extra);
  } else {
    target.splice(separator, 0, ...extra);
  }
}

/**
 * Normalizes bare `--video` / `--trace` flags that precede another flag so
 * `node:util` `parseArgs` does not swallow the next flag as their value.
 */
function argsForFilterCheck(e2eArgs: readonly string[]): string[] {
  const normalized: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < e2eArgs.length; i += 1) {
    const arg = e2eArgs[i]!;
    if (afterDoubleDash) {
      normalized.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      normalized.push(arg);
      continue;
    }
    if (OPTIONAL_VALUE_OPTIONS.has(arg)) {
      const next = e2eArgs[i + 1];
      if (next === undefined || next.startsWith("-")) {
        normalized.push(`${arg}=on`);
        continue;
      }
      normalized.push(arg, next);
      i += 1;
      continue;
    }
    normalized.push(arg);
  }
  return normalized;
}

function inspectE2eArgs(e2eArgs: readonly string[]) {
  const options: Record<string, { type: "string" }> = {};
  for (const name of E2E_STRING_OPTIONS) {
    options[name] = { type: "string" };
  }
  const { positionals, values } = parseArgs({
    args: argsForFilterCheck(e2eArgs),
    strict: false,
    allowPositionals: true,
    options,
  });
  const hasFilter = FILTER_OPTION_KEYS.some((key) => key in values);
  return { positionals, values, hasFilter };
}

export function selectPartsForArgs<T extends { files: readonly string[] }>(
  parts: readonly T[],
  { e2eArgs }: ParsedExtensionRunArgs,
): readonly T[] {
  const { positionals, hasFilter } = inspectE2eArgs(e2eArgs);
  if (hasFilter || !positionals.length) return parts;
  const paths = positionals.map((arg) =>
    arg
      .replaceAll("\\", "/")
      .replace(/:\d+$/, "")
      .replace(/^\.\//, "")
      .replace(/^testing\/e2e\//, ""),
  );
  if (paths.some((path) => !path.endsWith(".e2e.ts") || /[*?[]/.test(path))) {
    return parts;
  }
  const selected = parts.filter(({ files }) =>
    files.some((rawFile) => {
      const file = rawFile.replaceAll("\\", "/");
      return paths.some(
        (path) =>
          path === file ||
          file.endsWith(`/${path}`) ||
          path.endsWith(`/${file}`),
      );
    }),
  );
  return selected.length ? selected : parts;
}

export function parseExtensionRunArgs(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedExtensionRunArgs {
  let skipBuild = false;
  let cliFastFail = false;
  let cliFastFailLimit: number | undefined;
  let afterDoubleDash = false;
  const e2eArgs: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (afterDoubleDash) {
      e2eArgs.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      e2eArgs.push(arg);
      continue;
    }
    if (arg === "--skip-build") {
      skipBuild = true;
      continue;
    }
    if (arg.startsWith("--skip-build=")) {
      throw new Error("--skip-build does not take a value");
    }
    if (arg === "--no-video" || arg === "--no-trace") {
      e2eArgs.push(arg === "--no-video" ? "--video" : "--trace", "off");
      continue;
    }
    if (arg.startsWith("--no-video=") || arg.startsWith("--no-trace=")) {
      throw new Error(`${arg.split("=")[0]} does not take a value`);
    }
    if (arg === "--fast-fail") {
      cliFastFail = true;
      cliFastFailLimit = undefined;
      continue;
    }
    if (arg.startsWith("--fast-fail=")) {
      cliFastFail = true;
      cliFastFailLimit = parsePositiveInteger(
        arg.slice("--fast-fail=".length),
        "--fast-fail",
      );
      continue;
    }
    if (OPTIONAL_VALUE_OPTIONS.has(arg)) {
      e2eArgs.push(arg);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        e2eArgs.push(next);
        i += 1;
      }
      continue;
    }
    if (E2E_STRING_OPTION_SET.has(arg)) {
      e2eArgs.push(arg);
      if (i + 1 < args.length) {
        e2eArgs.push(args[i + 1]!);
        i += 1;
      }
      continue;
    }
    e2eArgs.push(arg);
  }

  const ci = isCiEnv(env);
  const envFastFail = ci ? false : parseEnvFastFail(env);
  const rawEnvMaxFailures = ci
    ? undefined
    : env.E2E_EXTENSION_MAX_FAILURES?.trim();
  const envMaxFailures = rawEnvMaxFailures
    ? parsePositiveInteger(rawEnvMaxFailures, "E2E_EXTENSION_MAX_FAILURES")
    : undefined;
  const fastFail = cliFastFail || envFastFail || envMaxFailures !== undefined;

  const { positionals, values, hasFilter } = inspectE2eArgs(e2eArgs);
  let maxFailures: number | undefined;
  if (fastFail && !("max-failures" in values)) {
    maxFailures = cliFastFailLimit ?? envMaxFailures ?? DEFAULT_FAST_FAIL_LIMIT;
    insertBeforeDoubleDash(e2eArgs, ["--max-failures", String(maxFailures)]);
  } else if (typeof values["max-failures"] === "string") {
    const trimmed = values["max-failures"].trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      maxFailures = Number(trimmed);
    }
  }

  if (!("assertion-timeout" in values)) {
    insertBeforeDoubleDash(e2eArgs, ["--assertion-timeout", "20000"]);
  }
  if (
    !ci &&
    fastFail &&
    !("video" in values) &&
    !env.E2E_EXTENSION_VIDEO?.trim()
  ) {
    insertBeforeDoubleDash(e2eArgs, ["--video", "off"]);
  }

  return {
    skipBuild,
    prepareArgs: skipBuild ? ["--skip-build"] : [],
    e2eArgs,
    filtered: positionals.length > 0 || hasFilter,
    fastFail,
    maxFailures,
  };
}
