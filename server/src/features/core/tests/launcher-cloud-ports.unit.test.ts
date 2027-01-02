import path from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

const OVERRIDES = path.resolve(
  __dirname,
  "../../../../launcher/service-overrides.mjs",
);

type Service = Record<string, unknown> & {
  port: number;
  ready: () => Effect.Effect<boolean>;
};

async function applyCloudOverrides(
  services: Record<string, Service>,
  env: Record<string, string> = {},
) {
  const { applyRuntimeModeOverrides } = (await import(
    /* @vite-ignore */ OVERRIDES
  )) as {
    applyRuntimeModeOverrides: (
      registry: Map<string, Service>,
      config: Record<string, unknown>,
    ) => Effect.Effect<Map<string, Service>, unknown>;
  };
  const home = "/memex-test";
  return Effect.runPromise(
    applyRuntimeModeOverrides(new Map(Object.entries(services)), {
      mode: "railway",
      env,
      repoRoot: home,
      cacheDir: home,
      dataDir: home,
      stateDir: home,
      pgDataDir: home,
      pgHost: "127.0.0.1",
      ports: { postgres: 54322, server: 3210 },
      credentials: {},
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it("checks Postgres on the port that it listens on", async () => {
  vi.stubEnv("POSTGRES_PORT", "6000");
  const ready = vi.fn(() => Effect.succeed(true));

  const services = await applyCloudOverrides({
    postgres: {
      name: "postgres",
      port: 54322,
      dependsOn: [],
      args: ["-p", "54322"],
      env: {},
      ready,
    },
  });
  const postgres = services.get("postgres")!;
  await Effect.runPromise(postgres.ready());

  expect(postgres.port).toBe(6000);
  expect(ready).toHaveBeenCalledWith({
    ports: { postgres: 6000, server: 3210 },
  });
});

it("gives the public proxy the port of its site address", async () => {
  vi.stubEnv("PORT", "8080");
  const portFor = async (env?: Record<string, string>) =>
    (await applyCloudOverrides({}, env)).get("public-proxy")!.port;

  expect(await portFor()).toBe(8080);
  expect(await portFor({ MEMEX_CADDY_SITE_ADDRESS: "memex.example" })).toBe(
    443,
  );
});
