import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";

const CONFIG_URL = new URL("../../../../launcher/config.mjs", import.meta.url)
  .href;
const OVERRIDES_URL = new URL(
  "../../../../launcher/service-overrides.mjs",
  import.meta.url,
).href;
const PREPARE_URL = new URL("../../../../launcher/prepare.mjs", import.meta.url)
  .href;
const SERVICES_URL = new URL(
  "../../../../launcher/services.mjs",
  import.meta.url,
).href;

interface LauncherConfig {
  externalPostgres: boolean;
  externalQdrant: boolean;
  externalServices: string[];
  sharedRuntimeEnv: Record<string, string>;
}

interface LauncherService {
  dependsOn: string[];
  env: Record<string, string>;
}

async function loadRegistry(envContent: string, mode: "local" | "self-hosted") {
  const [
    { loadLauncherConfig },
    { applyRuntimeModeOverrides },
    { buildServiceRegistry },
  ] = await Promise.all([
    import(/* @vite-ignore */ CONFIG_URL) as Promise<{
      loadLauncherConfig: (options: {
        mode: "local" | "self-hosted";
        homeDir: string;
        envFile: string;
      }) => Promise<LauncherConfig>;
    }>,
    import(/* @vite-ignore */ OVERRIDES_URL) as Promise<{
      applyRuntimeModeOverrides: (
        registry: Map<string, LauncherService>,
        config: LauncherConfig,
      ) => Effect.Effect<Map<string, LauncherService>>;
    }>,
    import(/* @vite-ignore */ SERVICES_URL) as Promise<{
      buildServiceRegistry: (
        config: LauncherConfig,
      ) => Effect.Effect<Map<string, LauncherService>>;
    }>,
  ]);
  const homeDir = await mkdtemp(path.join(tmpdir(), "memex-ext-svc-"));
  onTestFinished(() => rm(homeDir, { recursive: true, force: true }));
  const envFile = path.join(homeDir, "memex.env");
  await writeFile(
    envFile,
    [
      `JWT_SECRET=${"a".repeat(48)}`,
      "SERVICE_ROLE_KEY=test-service-role-key",
      "ANON_KEY=test-anon-key",
      "POSTGRES_PASSWORD=test-postgres-password",
      "QDRANT_API_KEY=test-qdrant-api-key",
      "MEMEX_PUBLIC_ORIGIN=https://memex.example.com",
      envContent,
    ].join("\n"),
  );
  const config = await loadLauncherConfig({
    mode,
    homeDir,
    envFile,
  });
  const registry = await Effect.runPromise(
    Effect.flatMap(buildServiceRegistry(config), (base) =>
      applyRuntimeModeOverrides(base, config),
    ),
  );
  return { config, registry };
}

it("omits external postgres and qdrant from the self-hosted launcher registry", async () => {
  const { config, registry } = await loadRegistry(
    [
      "POSTGRES_HOST=postgres",
      "POSTGRES_PORT=5432",
      "QDRANT_URL=http://qdrant:6333",
    ].join("\n"),
    "self-hosted",
  );

  expect(config.externalPostgres).toBe(true);
  expect(config.externalQdrant).toBe(true);
  expect(config.externalServices).toEqual(["postgres", "qdrant"]);
  expect(config.sharedRuntimeEnv.QDRANT_PRIVATE_HTTP_HOST).toBe("qdrant");
  expect(registry.has("postgres")).toBe(false);
  expect(registry.has("qdrant")).toBe(false);
  expect(registry.has("core")).toBe(true);
  expect(registry.has("rest")).toBe(true);
  expect(registry.has("realtime")).toBe(true);
  expect(registry.has("gateway")).toBe(true);
  for (const service of registry.values()) {
    expect(service.dependsOn).not.toContain("postgres");
    expect(service.dependsOn).not.toContain("qdrant");
  }
  expect(registry.get("rest")?.env.PGRST_DB_URI).toContain("@postgres:5432/");
  expect(registry.get("realtime")?.env.DB_HOST).toBe("postgres");
  expect(registry.get("core")?.env.MEMEX_AUTH_PGHOST).toBe("postgres");
});

it("keeps local postgres and qdrant in self-hosted loopback mode", async () => {
  const { config, registry } = await loadRegistry("", "self-hosted");

  expect(config.externalPostgres).toBe(false);
  expect(config.externalQdrant).toBe(false);
  expect(config.externalServices).toEqual([]);
  expect(registry.has("postgres")).toBe(true);
  expect(registry.has("qdrant")).toBe(true);
});

it("forwards a custom migrationsDir when preparing against remote Postgres", async () => {
  const [{ loadLauncherConfig }, { prepareStack }] = await Promise.all([
    import(/* @vite-ignore */ CONFIG_URL) as Promise<{
      loadLauncherConfig: (options: {
        mode: "self-hosted";
        homeDir: string;
        envFile: string;
        repoRoot: string;
      }) => Promise<Record<string, unknown>>;
    }>,
    import(/* @vite-ignore */ PREPARE_URL) as Promise<{
      prepareStack: (options: {
        config: Record<string, unknown>;
        migrationsDir: string;
        skipRealtime: boolean;
        log: (line: string) => void;
      }) => Effect.Effect<void>;
    }>,
  ]);
  const root = await mkdtemp(path.join(tmpdir(), "memex-remote-prepare-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const fakeRepo = path.join(root, "repo");
  const homeDir = path.join(root, "home");
  const customMigrationsDir = path.join(root, "custom-migrations");
  const capturedPath = path.join(root, "captured-migrations-dir.txt");
  await mkdir(path.join(fakeRepo, "server/scripts/database"), {
    recursive: true,
  });
  await mkdir(homeDir, { recursive: true });
  await mkdir(customMigrationsDir, { recursive: true });
  await writeFile(
    path.join(fakeRepo, "server/scripts/database/migrate.mjs"),
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(capturedPath)}, process.env.MEMEX_MIGRATIONS_DIR ?? "");
`,
  );
  const envFile = path.join(homeDir, "memex.env");
  await writeFile(
    envFile,
    [
      `JWT_SECRET=${"a".repeat(48)}`,
      "SERVICE_ROLE_KEY=test-service-role-key",
      "ANON_KEY=test-anon-key",
      "POSTGRES_HOST=postgres",
      "POSTGRES_PORT=5432",
      "POSTGRES_PASSWORD=test-postgres-password",
      "QDRANT_URL=http://qdrant:6333",
      "QDRANT_API_KEY=test-qdrant-api-key",
      "MEMEX_PUBLIC_ORIGIN=https://memex.example.com",
    ].join("\n"),
  );
  const config = await loadLauncherConfig({
    mode: "self-hosted",
    homeDir,
    envFile,
    repoRoot: fakeRepo,
  });
  await Effect.runPromise(
    prepareStack({
      config,
      migrationsDir: customMigrationsDir,
      skipRealtime: true,
      log: () => undefined,
    }),
  );
  expect(await readFile(capturedPath, "utf8")).toBe(customMigrationsDir);
});

it("never marks local development services as external", async () => {
  const { config, registry } = await loadRegistry(
    "POSTGRES_HOST=postgres\nQDRANT_URL=http://qdrant:6333",
    "local",
  );

  expect(config.externalPostgres).toBe(false);
  expect(config.externalQdrant).toBe(false);
  expect(registry.has("postgres")).toBe(true);
  expect(registry.has("qdrant")).toBe(true);
});
