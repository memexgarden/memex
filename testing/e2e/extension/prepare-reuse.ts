import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { namespacePartInputHash } from "../scripts/build-inputs.ts";
import { namespacePublishableKey } from "./build-cache.ts";
import type { ExtensionNamespace } from "./namespace.ts";

const parts = ["runtime", "web"] as const;
type Part = (typeof parts)[number];

interface NamespaceInfo {
  portOffset: number;
  baseUrl: string;
  parts: Partial<Record<Part, string>>;
}

interface BuildState {
  parts: Partial<Record<Part, { dir: string; hash: string }>>;
}

async function installedHash(
  root: string,
  state: BuildState,
  name: Part,
  dir: string,
): Promise<string | undefined> {
  const active = state.parts[name];
  if (active?.dir === dir) return active.hash;
  // A later build can advance state.json without changing the running stack.
  const record = JSON.parse(
    await readFile(join(root, "parts", `${dir}.meta.json`), "utf8"),
  ) as { name: string; hash: string };
  return record.name === name ? record.hash : undefined;
}

export async function canReuseRunningNamespace({
  repoRoot,
  home,
  portOffset,
  serverOrigin,
}: Pick<
  ExtensionNamespace,
  "repoRoot" | "home" | "portOffset" | "serverOrigin"
>): Promise<boolean> {
  try {
    const file = join(home, "namespace.json");
    const info = JSON.parse(await readFile(file, "utf8")) as NamespaceInfo;
    if (info.portOffset !== portOffset || info.baseUrl !== serverOrigin)
      return false;
    const updated = (await stat(file)).mtimeMs;
    for (const input of [
      join(home, ".env"),
      join(home, "provider-keys.env"),
      join(repoRoot, "testing/e2e/scripts/namespace-overrides.mjs"),
      join(repoRoot, "testing/e2e/scripts/backend-namespace.mjs"),
      join(repoRoot, "server/launcher/cli.mjs"),
    ]) {
      if (existsSync(input) && (await stat(input)).mtimeMs > updated)
        return false;
    }

    const response = await fetch(
      `${serverOrigin}/.well-known/mem?schemaVersion=2`,
      {
        signal: AbortSignal.timeout(3_000),
        redirect: "error",
      },
    );
    if (response.status !== 200) return false;
    const discovery = (await response.json()) as {
      publicOrigin: string;
      publishableKey?: string;
    };
    if (discovery.publicOrigin !== serverOrigin) return false;
    // A stopped namespace in another checkout can have the same port offset.
    if (
      discovery.publishableKey !== undefined &&
      discovery.publishableKey !==
        (await namespacePublishableKey(repoRoot, home, portOffset))
    )
      return false;

    const ready = await fetch(`${serverOrigin}/readyz`, {
      signal: AbortSignal.timeout(3_000),
      redirect: "error",
    });
    if (ready.status !== 200) return false;

    const root = join(repoRoot, ".cache/e2e/_build");
    const state = JSON.parse(
      await readFile(join(root, "state.json"), "utf8"),
    ) as BuildState;
    const matches = await Promise.all(
      parts.map(async (name) => {
        const dir = info.parts[name];
        if (
          !dir ||
          basename(dir) !== dir ||
          !dir.startsWith(`${name}-`) ||
          dir.includes(".building-") ||
          !existsSync(join(home, name))
        )
          return false;
        const hash = await installedHash(root, state, name, dir);
        return (
          Boolean(hash) &&
          hash === (await namespacePartInputHash(repoRoot, name))
        );
      }),
    );
    return matches.every(Boolean);
  } catch {
    // Missing files, failed probes and unreadable inputs all require normal startup.
    return false;
  }
}
