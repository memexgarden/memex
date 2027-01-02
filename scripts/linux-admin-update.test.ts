import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { Effect } from "effect";
import { stageArchive } from "../server/launcher/linux-admin.mjs";
import { persistOperation } from "../server/launcher/restore-files.mjs";

async function fixture(t: TestContext, contents: Buffer | string) {
  const home = mkdtempSync(path.join(tmpdir(), "memex-update-"));
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.end(contents);
  });
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { home, requests, origin: `http://127.0.0.1:${address.port}` };
}

test(
  "the worker resumes an installed update after readiness without downloading it again",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const { version } = JSON.parse(
      readFileSync("config/release-version.json", "utf8"),
    );
    const { home, requests, origin } = await fixture(
      t,
      JSON.stringify({ serverVersion: version }),
    );
    const status = path.join(home, "last-update.json");
    const file = path.join(home, "operations", "update-request.json");
    const release = { version, releaseManifestUrl: origin + "/manifest" };
    const { publicKey } = generateKeyPairSync("ed25519");
    mkdirSync(path.join(home, "secrets"));
    writeFileSync(
      path.join(home, "secrets/memex-release-public-key.pem"),
      publicKey.export({ type: "spki", format: "pem" }),
    );
    await persistOperation(home, path.join(home, "release.json"), release);
    await persistOperation(home, status, {
      state: "running",
      toVersion: version,
    });
    await persistOperation(home, file, { release });
    await promisify(execFile)(
      process.execPath,
      [
        "client/touchpoints/self-hosting/ops/runner.mjs",
        "process-admin-requests",
      ],
      {
        env: {
          MEMEX_INSTALL_DIR: home,
          MEMEX_STATE_ROOT: home,
          MEMEX_INTERNAL_READINESS_URL: origin + "/readyz",
        },
        timeout: 30_000,
      },
    );
    assert.deepEqual(requests, ["/readyz", "/.well-known/mem?schemaVersion=2"]);
    const completed = JSON.parse(readFileSync(status, "utf8"));
    assert.equal(completed.state, "complete");
    assert.equal(completed.version, version);
    assert.deepEqual(readdirSync(path.dirname(file)), [
      "update-request.json.complete",
    ]);
    assert.deepEqual(JSON.parse(readFileSync(file + ".complete", "utf8")), {
      release,
    });
  },
);

test("an archive with the wrong digest leaves no staging directory", async (t) => {
  const contents = readFileSync("server/launcher/manifest.json");
  const { home, origin } = await fixture(t, contents);
  const artifact = {
    url: origin + "/bundle.tar.gz",
    sha256: createHash("sha256")
      .update(readFileSync("config/release-version.json"))
      .digest("hex"),
  };
  const current = path.join(home, "current");
  writeFileSync(current, contents);
  await assert.rejects(
    Effect.runPromise(
      Effect.scoped(
        stageArchive({ parent: home, stage: { activated: false }, artifact }),
      ),
    ),
    /SHA-256 mismatch/,
  );
  assert.deepEqual(readdirSync(home), ["current"]);
  assert.deepEqual(readFileSync(current), contents);
});
