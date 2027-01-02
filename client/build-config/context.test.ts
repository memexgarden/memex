import { beforeEach, expect, it, vi } from "vitest";
import { HOSTED_MEMEX_PUBLISHABLE_KEY } from "@app/common/features/core/utils/hosted-publishable-key";
import { resolveBuildContext } from "./context";

beforeEach(() => {
  for (const name of [
    "BUILD_TARGET",
    "MEMEX_PUBLIC_ORIGIN",
    "MEMEX_WEB_APP_ORIGIN",
    "MEMEX_WEB_PORT",
    "VITE_MEMEX_PUBLIC_ORIGIN",
    "VITE_MEMEX_PUBLISHABLE_KEY",
    "VITE_MEMEX_WEB_APP_ORIGIN",
  ]) {
    vi.stubEnv(name, "");
  }
});

const releaseBuild = (touchpoint: "extension" | "obsidian" | "web") => {
  vi.stubEnv(
    "BUILD_TARGET",
    touchpoint === "extension" ? "background" : touchpoint,
  );
  return resolveBuildContext({
    mode: "production",
    command: "build",
    touchpoint,
  });
};

it.each(["extension", "obsidian"] as const)(
  "puts the hosted key in a %s release that gets no key",
  async (touchpoint) => {
    expect((await releaseBuild(touchpoint)).publishableKey).toBe(
      HOSTED_MEMEX_PUBLISHABLE_KEY,
    );
  },
);

it("leaves the key of a web release to its server", async () => {
  expect((await releaseBuild("web")).publishableKey).toBe("");
});

it.each(["", "  "])(
  "stops an Obsidian build for another server that gets the key '%s'",
  async (key) => {
    vi.stubEnv("MEMEX_PUBLIC_ORIGIN", "https://memex.example.com");
    vi.stubEnv("VITE_MEMEX_PUBLISHABLE_KEY", key);
    await expect(releaseBuild("obsidian")).rejects.toThrow(
      "needs VITE_MEMEX_PUBLISHABLE_KEY",
    );
  },
);

it("uses the key that an Obsidian build gets for another server", async () => {
  vi.stubEnv("MEMEX_PUBLIC_ORIGIN", "https://memex.example.com");
  vi.stubEnv("VITE_MEMEX_PUBLISHABLE_KEY", "other-server-key");
  expect((await releaseBuild("obsidian")).publishableKey).toBe(
    "other-server-key",
  );
});

const watchedExtension = (mode: string) =>
  resolveBuildContext({
    mode,
    command: "build",
    touchpoint: "extension",
    target: "background",
    isLocalDevRuntime: true,
    isExtensionDevWatch: true,
    loadLocalBackendEnvironment: async () => ({
      VITE_MEMEX_PUBLISHABLE_KEY: "local-key",
    }),
  });

it("opens the pages of the hosted server from a watched production extension", async () => {
  const context = await watchedExtension("production");
  expect(context.publicOrigin).toBe("https://memex.garden");
  expect(context.webAppOrigin).toBe("https://memex.garden");
});

it("opens the local web app from a watched development extension", async () => {
  expect((await watchedExtension("development")).webAppOrigin).toBe(
    "http://localhost:3002",
  );
});

it("opens the web app that a watched production extension is told to use", async () => {
  vi.stubEnv("MEMEX_WEB_APP_ORIGIN", "http://localhost:3005");
  expect((await watchedExtension("production")).webAppOrigin).toBe(
    "http://localhost:3005",
  );
});
