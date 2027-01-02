import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  ensureExtensionBuild,
  extensionBuildHash,
} from "../testing/e2e/extension/build-cache.ts";
import { resolveExtensionNamespace } from "../testing/e2e/extension/namespace.ts";
import { canReuseRunningNamespace } from "../testing/e2e/extension/prepare-reuse.ts";
import {
  buildInputHash,
  buildParts,
  canonicalBuildPackageManifest,
  namespacePartInputHash,
} from "../testing/e2e/scripts/build-inputs.ts";
import {
  pruneParts,
  stagePart,
} from "../testing/e2e/scripts/namespace-build.mjs";
import { primaryCheckoutExtensionCache } from "../testing/e2e/scripts/primary-checkout.mjs";
import { git } from "./pr-ship-fixture.ts";

const source = (file: string) =>
  readFileSync(join(import.meta.dirname, "..", file), "utf8");
const manifest = source("package.json");
const parts = ["runtime", "web"] as const;
const extension = resolveExtensionNamespace({
  E2E_EXTENSION_PORT_OFFSET: "8500",
});

function temporaryFolder(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "build-inputs-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

function write(file: string, value: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
}

function repository(t: TestContext) {
  const root = temporaryFolder(t);
  git(root, "init", "--quiet");
  write(join(root, "package.json"), manifest);
  write(
    join(root, "client/public/runtime-config.js"),
    source("client/public/runtime-config.js"),
  );
  git(root, "add", ".");
  git(root, "commit", "-m", "Build inputs");
  return root;
}

for (const part of parts) {
  test(`${part} ignores command-line scripts and key ordering but tracks build inputs`, () => {
    const expected = canonicalBuildPackageManifest(manifest, part);
    const original = JSON.parse(manifest);
    const project = (value: unknown) =>
      canonicalBuildPackageManifest(JSON.stringify(value), part);
    const scripts = { ...original.scripts };
    delete scripts["test:e2e:extension:fast"];
    delete scripts["test:e2e:extension"];
    delete scripts[part === "web" ? "prepare:functions" : "build:ext"];
    assert.equal(
      project({
        ...original,
        scripts: Object.fromEntries(Object.entries(scripts).toReversed()),
        dependencies: Object.fromEntries(
          Object.entries(original.dependencies).toReversed(),
        ),
      }),
      expected,
    );
    for (const key of [
      "dependencies",
      "devDependencies",
      "packageManager",
      "engines",
      "devEngines",
      "type",
    ]) {
      assert.notEqual(
        project({ ...original, [key]: undefined }),
        expected,
        key,
      );
    }
    const relevant =
      part === "web"
        ? ["build:self-hosted:web", "build:web", "build:ext"]
        : [
            "build:self-hosted:runtime",
            "gen:self-hosted-function-options",
            "prepare:functions",
            "build:functions",
            "build:backend",
          ];
    for (const key of relevant) {
      assert.notEqual(
        project({ ...original, scripts: { ...scripts, [key]: undefined } }),
        expected,
        key,
      );
    }
  });

  test(`${part} hashes a clean checkout and its commit alike and reads the requested manifest`, async (t) => {
    const repoRoot = repository(t);
    const hash = (treeish?: string) =>
      buildInputHash({
        repoRoot,
        prefix: process.version,
        paths: buildParts[part].paths,
        treeish,
      });
    const clean = await hash();
    assert.equal(await hash("HEAD"), clean);
    const changed = JSON.parse(manifest);
    delete changed.scripts["test:e2e:extension"];
    write(join(repoRoot, "package.json"), JSON.stringify(changed));
    assert.equal(await hash(), clean);
    delete changed.dependencies;
    write(join(repoRoot, "package.json"), JSON.stringify(changed));
    assert.notEqual(await hash(), clean);
    assert.equal(await hash("HEAD"), clean);
  });
}

test("a retained primary web build can be reused until it is pruned", async (t) => {
  const root = repository(t);
  const primary = join(root, "primary");
  const partsRoot = join(primary, "parts");
  const hash = await namespacePartInputHash(root, "web");
  const dir = `web-${hash}`;
  const retained = join(partsRoot, dir);
  const config = source("client/public/runtime-config.js");
  write(join(retained, "runtime-config.js"), config);
  write(join(retained, "assets/runtime-config.js"), config);
  write(
    join(retained, "index.html"),
    source("client/touchpoints/self-hosting/web/index.template.html").replace(
      "{{ENTRY}}",
      "/assets/runtime-config.js",
    ),
  );
  write(
    `${retained}.meta.json`,
    JSON.stringify({ name: "web", hash, builtAt: Date.now() }),
  );
  rmSync(join(root, "client/public/runtime-config.js"));
  const next = await namespacePartInputHash(root, "web");
  const current = { dir: `web-${next}`, hash: next };
  const state = { parts: { web: current } };
  mkdirSync(join(partsRoot, current.dir));
  const activeMeta = join(partsRoot, `${current.dir}.meta.json`);
  write(
    activeMeta,
    JSON.stringify({ name: "web", hash: next, builtAt: Date.now() }),
  );
  write(join(primary, "state.json"), JSON.stringify(state));
  const staging = join(root, "staging");
  const stage = () =>
    stagePart({
      name: "web",
      hash,
      primary,
      staging,
      slots: join(root, "slots"),
      buildLocally: async () => mkdirSync(staging),
    });

  await pruneParts({ root: partsRoot, state, keepOld: 1 });
  assert.equal(await stage(), true);
  assert.equal(
    readFileSync(join(staging, "runtime-config.js"), "utf8"),
    config,
  );

  rmSync(join(retained, "assets/runtime-config.js"));
  assert.equal(await stage(), false);
  assert.equal(existsSync(join(staging, "index.html")), false);
  write(join(retained, "assets/runtime-config.js"), config);
  write(`${retained}.meta.json`, "{");
  assert.equal(await stage(), false);

  await pruneParts({ root: partsRoot, state, keepOld: 0 });
  assert.equal(existsSync(retained), false);
  assert.equal(existsSync(`${retained}.meta.json`), false);
  assert.equal(existsSync(activeMeta), true);
});

test("a linked checkout copies the exact extension build and its provenance", async (t) => {
  const primary = repository(t);
  const repoRoot = join(temporaryFolder(t), "linked");
  git(primary, "worktree", "add", "--detach", repoRoot, "HEAD");
  assert.equal(primaryCheckoutExtensionCache(primary), null);
  const cache = primaryCheckoutExtensionCache(repoRoot);
  assert.equal(cache, join(primary, ".cache/e2e/_build/ext"));
  const target = {
    serverOrigin: extension.serverOrigin,
    publishableKey: randomUUID(),
  };
  const hash = await extensionBuildHash({ repoRoot, target });
  for (const other of [
    { ...target, publishableKey: randomUUID() },
    { ...target, serverOrigin: extension.gatewayOrigin },
  ]) {
    assert.notEqual(
      await extensionBuildHash({ repoRoot, target: other }),
      hash,
    );
  }
  const dir = join(cache, hash);
  const original = source("client/touchpoints/extension/manifest.json");
  const record = JSON.stringify({ head: git(primary, "rev-parse", "HEAD") });
  write(join(dir, "manifest.json"), original);
  write(`${dir}.json`, record);
  const result = await ensureExtensionBuild({
    cacheRepoRoot: repoRoot,
    sourceRoot: repoRoot,
    target,
    hash,
    log: () => {},
    onSpawn: () => assert.fail("unexpected extension build"),
  });
  assert.equal(result.reused, true);
  assert.equal(result.dir, join(repoRoot, ".cache/e2e/_build/ext", hash));
  assert.equal(readFileSync(`${result.dir}.json`, "utf8"), record);
  const copy = join(result.dir, "manifest.json");
  assert.equal(readFileSync(copy, "utf8"), original);
  write(copy, "");
  assert.equal(readFileSync(join(dir, "manifest.json"), "utf8"), original);
});

test("only a healthy namespace serving both current parts bypasses startup", async (t) => {
  const repoRoot = repository(t);
  const home = join(repoRoot, ".cache/e2e/extension");
  const root = join(repoRoot, ".cache/e2e/_build");
  const { portOffset } = extension;
  let status = 200;
  let readyStatus = 200;
  let publicOrigin: string;
  const server = createServer((request, response) => {
    if (request.url === "/readyz") {
      response.writeHead(readyStatus);
      response.end(JSON.stringify({ ok: readyStatus === 200 }));
      return;
    }
    response.writeHead(
      request.url === "/.well-known/mem?schemaVersion=2" ? status : 404,
    );
    response.end(JSON.stringify({ publicOrigin }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    if (server.listening) server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const serverOrigin = `http://${address.address}:${address.port}`;
  publicOrigin = serverOrigin;
  const namespace = { home, repoRoot, portOffset, serverOrigin };
  const reusable = () => canReuseRunningNamespace(namespace);
  assert.equal(await reusable(), false);
  const installed: Record<string, string> = {};
  const built: Record<string, { dir: string; hash: string }> = {};
  for (const name of parts) {
    mkdirSync(join(home, name), { recursive: true });
    const hash = await namespacePartInputHash(repoRoot, name);
    installed[name] = `${name}-${hash}`;
    built[name] = { dir: installed[name], hash };
  }
  write(join(root, "state.json"), JSON.stringify({ parts: built }));
  write(
    join(home, "namespace.json"),
    JSON.stringify({ portOffset, parts: installed, baseUrl: serverOrigin }),
  );
  assert.equal(await reusable(), true);
  assert.equal(
    await canReuseRunningNamespace({
      ...namespace,
      portOffset: portOffset + 100,
    }),
    false,
  );

  for (const file of ["server/src/runtime.ts", "client/src/web.ts"]) {
    write(join(repoRoot, file), source("client/public/runtime-config.js"));
    assert.equal(await reusable(), false, file);
    rmSync(join(repoRoot, file));
  }
  assert.equal(await reusable(), true);
  write(
    join(root, "state.json"),
    JSON.stringify({ parts: { runtime: built.runtime } }),
  );
  assert.equal(await reusable(), false);
  write(
    join(root, "parts", `${installed.web}.meta.json`),
    JSON.stringify({ name: "web", hash: built.web.hash, builtAt: Date.now() }),
  );
  assert.equal(await reusable(), true);
  publicOrigin = extension.serverOrigin;
  assert.equal(await reusable(), false);
  publicOrigin = serverOrigin;
  readyStatus = 503;
  assert.equal(await reusable(), false);
  readyStatus = 200;
  status = 503;
  assert.equal(await reusable(), false);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(await reusable(), false);
});
