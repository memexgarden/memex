import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { takeTestServer } from "../../../scripts/dev/machine-lock.mjs";

/**
 * Where one extension test namespace lives: a backend namespace of
 * `pnpm run e2e:ns` (testing/e2e/scripts/backend-namespace.mjs) plus the
 * extension build and the browser profile of this harness. Everything a run
 * writes sits under `.cache/e2e/<namespace>/`, never in the development
 * outputs.
 *
 * `E2E_EXTENSION_NAMESPACE` and `E2E_EXTENSION_PORT_OFFSET` select it
 * (default: `extension` on the offset that it already has;
 * `takeExtensionNamespace` gives free ports to a new one).
 * `E2E_EXTENSION_DIR` loads another build than the namespace's own, and
 * `E2E_EXTENSION_PROFILE_SUFFIX` gives a run its own profile, so two builds can run against one namespace at once
 * (`pnpm run ui:evidence`).
 */
export interface ExtensionNamespace {
  name: string;
  portOffset: number;
  repoRoot: string;
  home: string;
  extensionDir: string;
  profileDir: string;
  /**
   * Names this run's profile, its Chrome pid/log files and its default
   * output folder: `fresh`, `shared`, or either with `-<i>of<N>` for part i of
   * N (`E2E_EXTENSION_SHARD=i/N`, set by run.ts),
   * then `-<E2E_EXTENSION_PROFILE_SUFFIX>` when set. Each shard has its own
   * profile and so its own signed-in account.
   */
  profileName: string;
  /** The part this process runs, when the suite is split. */
  shard?: { index: number; total: number };
  /**
   * `fresh`: every attempt starts from a newly installed extension (the
   * profile is wiped before each browser launch). `shared`: every attempt
   * reuses one profile, so a sign-in carries over like for a person.
   */
  profileMode: "fresh" | "shared";
  /** The self-hosted server: web app, `/api/*` and discovery on one origin. */
  serverOrigin: string;
  /** The backend gateway behind the server (REST, auth, storage). */
  gatewayOrigin: string;
  /** Rules of Chrome's `--host-resolver-rules` besides those of the replayed pages. */
  hostRules?: string[];
  /** Hashes of certificate keys that the browser trusts besides the replay server's. */
  certificatePins?: string[];
}

/** The fixed ID the manifest `key` gives every build of the extension. */
export const MEMEX_EXTENSION_ID = "jafcdndekgfbdajgmkiogbjackacckdp";

const DEFAULT_NAMESPACE = "extension";
const DEFAULT_PORT_OFFSET = 1900;
// Away from the offsets of the full run and of `scripts/ci/stack.mjs`. The same
// service at 1000 more would meet another one (3000 and 4000).
const NEW_PORT_OFFSETS = [8500, 8600, 8700, 8800, 8900];
// Launcher default ports (server/launcher/config.mjs DEFAULT_PORTS).
const SERVER_PORT = 3210;
const GATEWAY_PORT = 54321;

/** The offset of an existing namespace, which it keeps until `destroy`. */
function recordedPortOffset(home: string): number | undefined {
  const file = resolve(home, "namespace.json");
  if (!existsSync(file)) return undefined;
  return (JSON.parse(readFileSync(file, "utf8")) as { portOffset: number })
    .portOffset;
}

/** Offsets for a new namespace. One in this checkout keeps its own for later. */
function newPortOffsets(home: string): number[] {
  const parent = dirname(home);
  const taken = existsSync(parent)
    ? readdirSync(parent).map((name) =>
        recordedPortOffset(resolve(parent, name)),
      )
    : [];
  const free = NEW_PORT_OFFSETS.filter((offset) => !taken.includes(offset));
  if (free.length === 0) {
    throw new Error(
      "The namespaces of this checkout use each port offset of the extension tests. Destroy one, or set E2E_EXTENSION_PORT_OFFSET.",
    );
  }
  return free;
}

/**
 * Takes the namespace for this command and the processes that it starts, and
 * waits while another run uses it or its ports. A new namespace gets ports that
 * no other checkout uses now.
 */
export async function takeExtensionNamespace(): Promise<ExtensionNamespace> {
  const env = process.env;
  const { home } = resolveExtensionNamespace();
  const { portOffset } = await takeTestServer(home, () => {
    const known =
      Number(env.E2E_EXTENSION_PORT_OFFSET?.trim() || 0) ||
      recordedPortOffset(home);
    return known ? [known] : newPortOffsets(home);
  });
  env.E2E_EXTENSION_PORT_OFFSET = String(portOffset);
  return resolveExtensionNamespace();
}

export function resolveExtensionNamespace(
  env: NodeJS.ProcessEnv = process.env,
): ExtensionNamespace {
  const name = env.E2E_EXTENSION_NAMESPACE?.trim() || DEFAULT_NAMESPACE;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(
      `E2E_EXTENSION_NAMESPACE must be lowercase letters, digits and dashes, got "${name}"`,
    );
  }
  // The runner and its workers may run from testing/e2e; anchor on this file.
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const home = resolve(repoRoot, ".cache/e2e", name);
  const portOffset = Number(
    env.E2E_EXTENSION_PORT_OFFSET?.trim() ||
      (recordedPortOffset(home) ?? DEFAULT_PORT_OFFSET),
  );
  if (!Number.isInteger(portOffset) || portOffset < 200 || portOffset % 100) {
    throw new Error(
      "E2E_EXTENSION_PORT_OFFSET must be a multiple of 100, at least 200: lower offsets are the development stack",
    );
  }
  const profileMode = env.E2E_EXTENSION_PROFILE?.trim() || "shared";
  if (profileMode !== "fresh" && profileMode !== "shared") {
    throw new Error(
      `E2E_EXTENSION_PROFILE must be "fresh" or "shared", got "${profileMode}"`,
    );
  }
  const shardText = env.E2E_EXTENSION_SHARD?.trim();
  let shard: ExtensionNamespace["shard"];
  if (shardText) {
    const match = /^(\d+)\/(\d+)$/.exec(shardText);
    const index = Number(match?.[1]);
    const total = Number(match?.[2]);
    if (!match || index < 1 || index > total) {
      throw new Error(
        `E2E_EXTENSION_SHARD must be "<index>/<total>", such as 2/4, got "${shardText}"`,
      );
    }
    shard = { index, total };
  }
  const profileSuffix = env.E2E_EXTENSION_PROFILE_SUFFIX?.trim();
  if (profileSuffix && !/^[a-z0-9][a-z0-9-]*$/.test(profileSuffix)) {
    throw new Error(
      `E2E_EXTENSION_PROFILE_SUFFIX must be lowercase letters, digits and dashes, got "${profileSuffix}"`,
    );
  }
  const profileName = [
    shard ? `${profileMode}-${shard.index}of${shard.total}` : profileMode,
    profileSuffix,
  ]
    .filter(Boolean)
    .join("-");
  return {
    name,
    portOffset,
    repoRoot,
    home,
    extensionDir: env.E2E_EXTENSION_DIR?.trim()
      ? resolve(env.E2E_EXTENSION_DIR.trim())
      : resolve(home, "extension"),
    profileDir: resolve(home, `chrome-profile-${profileName}`),
    profileName,
    shard,
    profileMode,
    serverOrigin: `http://localhost:${SERVER_PORT + portOffset}`,
    gatewayOrigin: `http://127.0.0.1:${GATEWAY_PORT + portOffset}`,
  };
}

export type ExtensionWeightsMode = "local" | "ci";

export const DEFAULT_WEIGHT_SECONDS = 35;

const ciWeights = JSON.parse(
  readFileSync(new URL("./weights.json", import.meta.url), "utf8"),
) as {
  seconds: Record<string, number>;
};
const localWeightsUrl = new URL("./weights.local.json", import.meta.url);
const localWeights = existsSync(localWeightsUrl)
  ? (JSON.parse(readFileSync(localWeightsUrl, "utf8")) as {
      seconds: Record<string, number>;
    })
  : { seconds: {} as Record<string, number> };

export function resolveExtensionWeightsMode(
  env: NodeJS.ProcessEnv = process.env,
): ExtensionWeightsMode {
  const configured = env.E2E_EXTENSION_WEIGHTS?.trim();
  if (configured) {
    if (configured === "local" || configured === "ci") {
      return configured;
    }
    throw new Error(
      `E2E_EXTENSION_WEIGHTS must be "local" or "ci", got "${configured}"`,
    );
  }
  return env.CI && env.CI !== "0" && env.CI !== "false" ? "ci" : "local";
}

export function extensionWeights(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, number> {
  if (resolveExtensionWeightsMode(env) === "ci") {
    return { ...ciWeights.seconds };
  }
  return { ...ciWeights.seconds, ...localWeights.seconds };
}

const folders = { fresh: "fresh-install", shared: "signed-in" };
type Mode = keyof typeof folders;

export function splitFiles(
  files: string[],
  total: number,
  seconds: Record<string, number> = ciWeights.seconds,
) {
  if (!Number.isInteger(total) || total < 1 || total > files.length) {
    throw new Error(
      `Cannot split ${files.length} files into ${total} nonempty parts`,
    );
  }
  const parts = Array.from({ length: total }, () => ({
    seconds: 0,
    files: [] as string[],
  }));
  // The three CI runs averaged about 35 seconds per scenario file.
  const duration = (file: string) => seconds[file] ?? DEFAULT_WEIGHT_SECONDS;
  // Stable ties across hosts, including files added since the last CI run.
  for (const file of files
    .toSorted()
    .sort((a, b) => duration(b) - duration(a))) {
    const lightest = parts.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
    lightest.files.push(file);
    lightest.seconds += duration(file);
  }
  return parts;
}

export function extensionParts(env: NodeJS.ProcessEnv) {
  const seconds = extensionWeights(env);
  const layouts = new Map<Mode, ReturnType<typeof splitFiles>>();
  function layout(mode: Mode, total: number) {
    const existing = layouts.get(mode);
    if (existing) {
      if (existing.length !== total)
        throw new Error(`Conflicting totals for ${mode}`);
      return existing;
    }
    const files = globSync(`scenarios/extension/${folders[mode]}/**/*.e2e.ts`, {
      cwd: resolve(import.meta.dirname, ".."),
    });
    const parts = splitFiles(files, total, seconds);
    layouts.set(mode, parts);
    return parts;
  }

  function partNames(mode: Mode, variable: string, fallback: number) {
    const raw = env[variable]?.trim() || String(fallback);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      throw new Error(`${variable} must be a positive integer, got "${raw}"`);
    }
    return layout(mode, Number(raw)).map((_, i) => `${mode}-${i + 1}of${raw}`);
  }

  const requested = env.E2E_EXTENSION_PARTS?.split(",").map((name) =>
    name.trim(),
  );
  const names = requested ?? [
    ...partNames("fresh", "E2E_EXTENSION_FRESH_SHARDS", 1),
    ...partNames("shared", "E2E_EXTENSION_SHARDS", 4),
  ];
  if (new Set(names).size !== names.length)
    throw new Error("Duplicate E2E_EXTENSION_PARTS");
  return names.map((name) => {
    const match = /^(fresh|shared)-([1-9]\d*)of([1-9]\d*)$/.exec(name);
    if (!match || Number(match[2]) > Number(match[3])) {
      throw new Error(`Invalid E2E_EXTENSION_PARTS entry "${name}"`);
    }
    const mode = match[1] as Mode;
    const index = Number(match[2]);
    const total = Number(match[3]);
    return {
      name,
      mode,
      index,
      total,
      ...layout(mode, total)[index - 1],
    };
  });
}
