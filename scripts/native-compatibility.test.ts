import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hashSpec } from "./deploy/staging-components.mjs";
import { selectCandidate } from "./deploy/release/native-candidate.mjs";
import { TARGET_SPECS } from "./deploy/release/target-hashes.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const hash = (target: "self-hosted" | "web") =>
  hashSpec(root, target, TARGET_SPECS[target], { ref: "HEAD" });

for (const name of [
  "MEMEX_SCHEMA_VERSION",
  "MEMEX_MIN_EXTENSION_VERSION",
  "MEMEX_RECOMMENDED_EXTENSION_VERSION",
]) {
  test(`${name} invalidates only the native candidate`, async (t) => {
    const original = process.env[name];
    t.after(() => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
    process.env[name] = "1";
    const previous = await hash("self-hosted");
    const web = await hash("web");
    process.env[name] = "2";
    const next = await hash("self-hosted");
    assert.notEqual(next, previous);
    assert.equal(await hash("web"), web);
    const candidate = await selectCandidate({
      hash: next,
      repository: "WorldBrain/memex-v2",
      keyId: "stable",
      publicKey: "",
      current: [],
      api: async () => [{ tag_name: `self-hosted-2026.1.1-1-1-${previous}` }],
      request: async () => assert.fail("stale manifest requested"),
    });
    assert.equal(candidate, "");
  });
}
