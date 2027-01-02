import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import profiles from "../../../../launcher/performance-profiles.json" with { type: "json" };
import { PerformanceSettingsStorage } from "../storage/performance-settings-storage";
import { loadSelfHostedServerConfig } from "./config";
import { createPerformanceRuntime } from "./performance-runtime";

const eco = Object.fromEntries(
  profiles.settings.map(({ id, values }) => [id, values.eco]),
);
const setting = profiles.settings.find(
  ({ values }) => values.eco !== values.normal,
)!;
const custom = { ...eco, [setting.id]: setting.values.normal };

async function setup(environment: NodeJS.ProcessEnv) {
  const root = await mkdtemp(path.join(tmpdir(), "memex-performance-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const config = loadSelfHostedServerConfig({
    MEMEX_INSTANCE_ID: "11111111-1111-4111-8111-111111111111",
    MEMEX_PUBLIC_ORIGIN: "http://127.0.0.1:1",
    MEMEX_SERVER_VERSION: "1.0.0",
    MEMEX_MIN_EXTENSION_VERSION: "1.0.0",
    MEMEX_PUBLISHABLE_KEY: "mx_publishable_test_key",
    MEMEX_API_URL: "http://127.0.0.1:1",
    MEMEX_SERVICE_ROLE_KEY: "test-service-role-key",
    PROVIDER_RUNTIME_URL: "http://127.0.0.1:1",
    MEMEX_TRANSCRIPTION_RUNTIME_URL: "http://127.0.0.1:1",
    MEMEX_STATE_ROOT: root,
    ...environment,
  });
  const storage = new PerformanceSettingsStorage({
    settingsFilePath: path.join(root, "performance-settings.json"),
    operationsDirectory: config.operationsDirectory,
  });
  const runtime = createPerformanceRuntime({ config, storage });
  return {
    root,
    status: () => Effect.runPromise(runtime.getStatus()),
    apply: (preset: string, values: typeof eco) =>
      Effect.runPromise(runtime.apply("admin@example.com", { preset, values })),
  };
}

it("rejects Custom before saving or queuing anything on systemd", async () => {
  const { root, apply, status } = await setup({
    MEMEX_PERFORMANCE_PRESETS_ONLY: "true",
  });
  await expect(apply("custom", custom)).rejects.toMatchObject({
    statusCode: 400,
  });
  await expect(apply("custom", eco)).rejects.toMatchObject({ statusCode: 400 });
  await expect(apply("eco", custom)).rejects.toHaveProperty("issues");
  expect(await readdir(root)).toEqual([]);
  expect((await status()).catalogue.presetsOnly).toBe(true);
  const result = await apply("eco", eco);
  expect(result.current).toMatchObject({ preset: "eco", values: eco });
  expect(result.pending).not.toBeNull();
});

it("keeps custom limits available outside the systemd service", async () => {
  const { apply, status } = await setup({});
  expect((await status()).catalogue.presetsOnly).not.toBe(true);
  const result = await apply("custom", custom);
  expect(result.current).toMatchObject({ preset: "custom", values: custom });
  expect(result.pending).not.toBeNull();
});

it("excludes external postgres and qdrant from restarts and rejects external-only changes in Docker", async () => {
  const { apply, status } = await setup({
    MEMEX_DOCKER_INGRESS: "proxy",
    POSTGRES_HOST: "postgres",
    QDRANT_URL: "http://qdrant:6333",
  });
  const initial = await status();
  expect(initial.catalogue.externalServices).toEqual(["postgres", "qdrant"]);

  const applied = await apply("eco", eco);
  expect(applied.pending?.restartServices).not.toContain("postgres");
  expect(applied.pending?.restartServices).not.toContain("qdrant");

  // Wait for no pending op by simulating only an external-service change.
  const externalOnlySetting = profiles.settings.find(
    (entry) =>
      entry.restartServices.length === 1 &&
      entry.restartServices[0] === "postgres" &&
      entry.values.eco !== entry.values.normal,
  )!;
  const setup2 = await setup({
    MEMEX_DOCKER_INGRESS: "proxy",
    POSTGRES_HOST: "postgres",
    QDRANT_URL: "http://qdrant:6333",
  });
  await setup2.apply("eco", eco);
  const opsDir = path.join(setup2.root, "operations");
  for (const name of await readdir(opsDir)) {
    await rm(path.join(opsDir, name));
  }
  await expect(
    setup2.apply("custom", {
      ...eco,
      [externalOnlySetting.id]: externalOnlySetting.values.normal,
    }),
  ).rejects.toMatchObject({ statusCode: 400 });
});
