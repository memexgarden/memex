import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

// The release uploads only these folders to build the service, without tests.
const UPLOADED = [
  "common/",
  "server/launcher/",
  "server/services/railway/provider-runtime/",
];
const LEFT_OUT = /\/testing\/|\/(test-)?fixtures\/|\.test\.tsx?$/;

const ADAPTERS_DIR =
  "server/services/railway/provider-runtime/src/features/provider-adapters/adapters";
const AI_CLI_ADAPTERS: Record<string, string[]> = {
  "@anthropic-ai/claude-code": ["claude-code-adapter.ts"],
  "@moonshot-ai/kimi-code": ["kimi-acp-adapter.ts"],
  "@openai/codex": ["codex-capabilities.ts", "openrouter-codex-adapter.ts"],
  "@qwen-code/qwen-code": ["qwen-acp-adapter.ts"],
  "@xai-official/grok": ["grok-acp-adapter.ts"],
};
// Muse is downloaded as a standalone binary by install-muse-code.mjs, not npm.
const NON_NPM_ADAPTERS = new Set(["muse-session-adapter.ts"]);

test("the provider runtime build reads only files that the release uploads", () => {
  const { scripts } = JSON.parse(
    readFileSync(path.join(repoRoot, "package.json"), "utf8"),
  );
  const project = / --project (\S+)/.exec(
    scripts["railway:build:provider-runtime"],
  )?.[1];
  assert.ok(project, "the build must name its TypeScript project");

  const files = execFileSync(
    path.join(repoRoot, "node_modules/.bin/tsc"),
    ["--listFilesOnly", "--project", project],
    { cwd: repoRoot, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => file && !file.includes("/node_modules/"))
    .map((file) => path.relative(repoRoot, file).replaceAll(path.sep, "/"));

  assert.ok(files.some((file) => file.endsWith("src/server.ts")));
  assert.deepEqual(
    files.filter(
      (file) =>
        LEFT_OUT.test(file) ||
        !UPLOADED.some((folder) => file.startsWith(folder)),
    ),
    [],
  );
});

test("self-hosted runtime dependencies, provider runtime, and adapters pin the same AI CLI versions", () => {
  const providerPkg = JSON.parse(
    readFileSync(
      path.join(
        repoRoot,
        "server/services/railway/provider-runtime/package.json",
      ),
      "utf8",
    ),
  ) as { dependencies: Record<string, string> };
  const selfHostedPkg = JSON.parse(
    readFileSync(
      path.join(
        repoRoot,
        "client/touchpoints/self-hosting/runtime-dependencies/package.json",
      ),
      "utf8",
    ),
  ) as { dependencies: Record<string, string> };
  const selfHostedLock = parse(
    readFileSync(
      path.join(
        repoRoot,
        "client/touchpoints/self-hosting/runtime-dependencies/pnpm-lock.yaml",
      ),
      "utf8",
    ),
  ) as {
    importers: {
      ".": {
        dependencies: Record<string, { specifier: string; version: string }>;
      };
    };
  };
  const lockDeps = selfHostedLock.importers["."].dependencies;

  const expectedAdapterFiles = new Set(Object.values(AI_CLI_ADAPTERS).flat());
  const actualAdapterFiles = readdirSync(path.join(repoRoot, ADAPTERS_DIR))
    .filter(
      (file) =>
        file.endsWith(".ts") &&
        !file.endsWith(".test.ts") &&
        !NON_NPM_ADAPTERS.has(file),
    )
    .filter((file) =>
      /\bruntimeVersion:\s*"[^"]+"/.test(
        readFileSync(path.join(repoRoot, ADAPTERS_DIR, file), "utf8"),
      ),
    );
  assert.deepEqual(
    actualAdapterFiles.toSorted(),
    [...expectedAdapterFiles].toSorted(),
    "every npm-installed provider adapter declaring runtimeVersion must be checked",
  );

  for (const [pkg, adapterFiles] of Object.entries(AI_CLI_ADAPTERS)) {
    const providerVersion = providerPkg.dependencies[pkg];
    assert.ok(providerVersion, `provider-runtime must pin ${pkg}`);
    assert.equal(
      selfHostedPkg.dependencies[pkg],
      providerVersion,
      `self-hosted runtime-dependencies package.json must match provider-runtime for ${pkg}`,
    );
    assert.equal(
      lockDeps[pkg]?.specifier,
      providerVersion,
      `self-hosted runtime-dependencies pnpm-lock.yaml specifier must match for ${pkg}`,
    );
    assert.equal(
      lockDeps[pkg]?.version,
      providerVersion,
      `self-hosted runtime-dependencies pnpm-lock.yaml version must match for ${pkg}`,
    );
    for (const file of adapterFiles) {
      const source = readFileSync(
        path.join(repoRoot, ADAPTERS_DIR, file),
        "utf8",
      );
      const match = /\bruntimeVersion:\s*"([^"]+)"/.exec(source);
      assert.ok(match, `${file} must declare runtimeVersion`);
      assert.equal(
        match[1],
        providerVersion,
        `${file} runtimeVersion must match ${pkg}`,
      );
    }
  }
});
