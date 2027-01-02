import { replaceEnvironmentValues } from "../client/touchpoints/self-hosting/ops/environment-text.mjs";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import {
  confirmedTag,
  selectCandidate,
  reconcileLedger,
} from "./deploy/release/native-candidate.mjs";
import test from "node:test";
import {
  verifyTag,
  verifyArchive,
  checkAdvance,
  liveDocument,
  verifyLive,
  readStable,
} from "./deploy/release/self-hosted.mjs";

const bytes = Buffer.from("the tested tarball");
const url = "https://cdn.example.org/memex-2026.1.1.1.tar.gz";
const release = {
  runtime: "native",
  version: "2026.1.1.1",
  artifacts: ["linux-amd64", "linux-arm64"].map((platform) => ({
    platform,
    url,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  })),
};
const upload = {
  release,
  bytes,
};

test("the pinned release key authenticates a stable native channel", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "pem", type: "spki" });
  function signed(channel: string) {
    const data = Buffer.from(JSON.stringify({ channel, releases: [release] }));
    return {
      algorithm: "Ed25519",
      keyId: "stable",
      payload: data.toString("base64url"),
      signature: sign(null, data, privateKey).toString("base64url"),
    };
  }
  const doc = signed("stable");
  assert.deepEqual(readStable(doc, "stable", key), [release]);
  assert.throws(
    () =>
      readStable({ ...doc, payload: signed("beta").payload }, "stable", key),
    /Untrusted/,
  );
  assert.throws(
    () => readStable(signed("beta"), "stable", key),
    /stable native/,
  );
  assert.throws(() => readStable(doc, "another", key), /Untrusted/);
});

test("verify the public GitHub download without credentials", async () => {
  await verifyArchive({
    ...upload,
    request: async (input, init) => {
      assert.equal(String(input), url);
      assert.equal(init?.headers, undefined);
      return new Response(bytes);
    },
  });
  await assert.rejects(
    verifyArchive({
      ...upload,
      bytes: Buffer.from("changed"),
      request: async () => assert.fail(),
    }),
    /Invalid native/,
  );
  await assert.rejects(
    verifyArchive({ ...upload, request: async () => new Response("changed") }),
    /download failed/,
  );
});

test("retries must match the live release or extend its full history", () => {
  const newer = { ...release, version: "2026.1.1.2" };
  checkAdvance([release], [release]);
  checkAdvance([newer, release], [release]);
  assert.throws(() => checkAdvance([newer], [release]), /Stale/);
  assert.throws(() => checkAdvance([release], [newer]), /Stale/);
});

test("recover a live channel before its first ledger write without accepting a missing established channel", async () => {
  const existing = { signature: "existing" };
  assert.deepEqual(
    await liveDocument(async () => Response.json(existing), true),
    existing,
  );
  const missing = async () => new Response(null, { status: 404 });
  assert.equal(await liveDocument(missing, true), null);
  await assert.rejects(liveDocument(missing, false), /404/);
  await assert.rejects(
    liveDocument(async () => new Response(null, { status: 503 }), true),
    /503/,
  );
});

test("an edited release flag alone cannot authorize a signed candidate", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const repository = "org/repo";
  const tag = "self-hosted-2026.1.1.1-100-1-abcdef";
  const record = {
    ...release,
    artifacts: release.artifacts.map((item) => ({
      ...item,
      url: `https://github.com/${repository}/releases/download/${tag}/bundle.tar.gz`,
    })),
  };
  const data = Buffer.from(
    JSON.stringify({ channel: "stable", releases: [record] }),
  );
  const document = {
    algorithm: "Ed25519",
    keyId: "stable",
    payload: data.toString("base64url"),
    signature: sign(null, data, privateKey).toString("base64url"),
  };
  const evidence = (
    digest: string,
    current: (typeof release)[] | null = null,
    armResult = "success",
  ) => ({
    tag,
    hash: "abcdef",
    repository,
    document,
    keyId: "stable",
    publicKey: publicKey.export({ format: "pem", type: "spki" }),
    current,
    api: async (path: string) =>
      path.startsWith("releases?")
        ? [{ tag_name: tag }]
        : path.endsWith("/jobs?per_page=100")
          ? {
              jobs: [
                {
                  name: `prepare-native / self-hosted / Install ubuntu-24.04 ${digest}`,
                  conclusion: "success",
                },
                {
                  name: `prepare-native / self-hosted / Install ubuntu-24.04-arm ${digest}`,
                  conclusion: armResult,
                },
              ],
            }
          : {
              path: ".github/workflows/release.yml",
              head_branch: "main",
              head_repository: { full_name: repository },
            },
  });

  const confirm = (
    digest: string,
    current: (typeof release)[] | null = null,
    arm = "success",
  ) => confirmedTag(evidence(digest, current, arm));
  const options = evidence(release.artifacts[0].sha256);
  assert.throws(() => verifyTag(record, repository, "other"), /does not match/);
  verifyTag(record, repository, tag);
  const old = { "self-hosted": { hash: "ffff" } };
  reconcileLedger(old, [record]);
  assert.notEqual(old["self-hosted"].hash, "ffff");
  const live = { "self-hosted": { hash: "abcdef" } };
  reconcileLedger(live, [record]);
  assert.equal(live["self-hosted"].hash, "abcdef");
  for (const invalid of [null, {}, { payload: "unsigned" }]) {
    assert.equal(await confirmedTag({ ...options, document: invalid }), false);
  }
  assert.equal(
    await selectCandidate({
      ...options,
      request: async () => new Response(null, { status: 404 }),
    }),
    "",
  );
  await assert.rejects(
    selectCandidate({
      ...options,
      request: async () => new Response(null, { status: 503 }),
    }),
    /503/,
  );
  assert.equal(await confirm("wrong"), false);
  assert.equal(
    await confirm(release.artifacts[0].sha256, null, "failure"),
    false,
  );
  assert.equal(await confirm(release.artifacts[0].sha256), true);
  assert.equal(
    await confirm(release.artifacts[0].sha256, [
      { ...release, version: "2026.1.2.1" },
    ]),
    false,
  );
});
test("malformed JSON values never count as a missing first release", async () => {
  for (const value of [false, null, 0])
    await assert.rejects(
      liveDocument(async () => Response.json(value), true),
      /Invalid stable/,
    );
});

test("the live check waits until the site serves the new release", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signed = (version: string) => {
    const releases = [{ ...release, runtime: "native", version }];
    const data = Buffer.from(JSON.stringify({ channel: "stable", releases }));
    return {
      algorithm: "Ed25519",
      keyId: "stable",
      payload: data.toString("base64url"),
      signature: sign(null, data, privateKey).toString("base64url"),
    };
  };
  const [before, after] = [signed("2026.1.1.0"), signed("2026.1.1.1")];
  /** The site shows the next of these states each time the channel is read. */
  const check = async (states: [object, string][], attempts = 4) => {
    let state = states[0]!;
    let reads = 0;
    const waits: number[] = [];
    await verifyLive({
      signature: after.signature,
      installer: "new",
      keyId: "stable",
      publicKey: publicKey.export({ format: "pem", type: "spki" }),
      attempts,
      request: async (input) => {
        if (String(input).endsWith("/install.sh"))
          return new Response(state[1]);
        state = states[Math.min(reads++, states.length - 1)]!;
        return Response.json(state[0]);
      },
      wait: async (delay: number) => {
        waits.push(delay);
      },
    });
    return waits.length;
  };
  assert.equal(await check([[after, "new"]]), 0);
  assert.equal(
    await check([
      [before, "old"],
      [after, "old"],
      [after, "new"],
    ]),
    2,
  );
  await assert.rejects(check([[before, "new"]]), /did not update/);
  await assert.rejects(check([[after, "old"]]), /Live installer differs/);
  // An untrusted channel is no reason to wait.
  await assert.rejects(
    check([[{ ...after, keyId: "other" }, "new"]]),
    /Untrusted/,
  );
});

test("native updates preserve literal environment values and adjacent lines", () => {
  const value = "$$-$&-$`-$'-$1";
  const source = `# settings\nPOSTGRES_PASSWORD=${value}\nPOSTGRES_DB=postgres\n`;
  assert.equal(
    replaceEnvironmentValues(source, { POSTGRES_PASSWORD: value }),
    source,
  );
  for (const control of ["\n", "\r", "\0"]) {
    assert.throws(
      () =>
        replaceEnvironmentValues(source, {
          POSTGRES_PASSWORD: value + control,
        }),
      /control character/,
    );
  }
});
