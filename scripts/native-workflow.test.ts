import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import {
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test, { type TestContext } from "node:test";
import { parse } from "yaml";
import { RELEASE_TARGET_IDS } from "./deploy/release/targets.mjs";

const hash = "abcdef";
const digest = "a".repeat(64);
const tag = "self-hosted-2026.1.1.1-100-1-" + hash;
const repository = "org/repo";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const payload = Buffer.from(
  JSON.stringify({
    channel: "stable",
    releases: [
      {
        runtime: "native",
        version: "2026.1.1.1",
        artifacts: [
          {
            platform: "linux-amd64",
            sha256: digest,
            url: `https://github.com/${repository}/releases/download/${tag}/bundle.tar.gz`,
          },
        ],
      },
    ],
  }),
);
const document = {
  algorithm: "Ed25519",
  keyId: "stable",
  payload: payload.toString("base64url"),
  signature: sign(null, payload, privateKey).toString("base64url"),
};

function workflow(name: string) {
  return readFileSync(
    new URL("../.github/workflows/" + name + ".yml", import.meta.url),
    "utf8",
  );
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "memex-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string) => join(dir, name);
  const responses = {
    ["/repos/org/repo/releases?per_page=100"]: [{ tag_name: tag }],
    ["/repos/org/repo/actions/runs/100"]: {
      path: ".github/workflows/release.yml",
      head_branch: "main",
      head_repository: { full_name: repository },
    },
    ["/repos/org/repo/actions/runs/100/jobs?per_page=100"]: {
      jobs: ["ubuntu-24.04", "ubuntu-24.04-arm"].map((runner) => ({
        name: "prepare-native / self-hosted / Install " + runner + " " + digest,
        conclusion: "success",
      })),
    },
    ["/org/repo/releases/download/" + tag + "/release-manifest.json"]: document,
    ["/self-hosted-stable.json"]: document,
  };
  writeFileSync(
    file("http.mjs"),
    `
    import {appendFileSync} from "node:fs";
    const responses=${JSON.stringify(responses)};
    globalThis.fetch=async (url,options)=>{
      const {pathname,search}=new URL(url);
      if(options?.method==="POST" && pathname.startsWith("/repos/org/repo/deployments")){
        appendFileSync(process.env.RUNNER_TEMP+"/posts",options.body+"\\n");
        return Response.json({id:42});
      }
      if(pathname==="/self-hosted-stable.json" && process.env.LIVE_STATUS)return new Response(null,{status:Number(process.env.LIVE_STATUS)});
      if(!(pathname+search in responses))throw Error("Unexpected request "+url);
      return Response.json(responses[pathname+search]);
    };
  `,
  );
  function run(
    script: string,
    extra: Record<string, string> = {},
    nativeHash = hash,
  ) {
    writeFileSync(
      file("hashes"),
      JSON.stringify(
        Object.fromEntries(
          RELEASE_TARGET_IDS.map((id) => [
            id,
            id === "self-hosted" ? nativeHash : "changed",
          ]),
        ),
      ),
    );
    writeFileSync(file("ledger"), "{}");
    writeFileSync(file("outputs"), "");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        NODE_OPTIONS: '--import="' + file("http.mjs") + '"',
        RUNNER_TEMP: dir,
        HASHES_FILE: file("hashes"),
        LEDGER_FILE: file("ledger"),
        GITHUB_REPOSITORY: repository,
        GITHUB_TOKEN: "fixture",
        GITHUB_OUTPUT: file("outputs"),
        MEMEX_RELEASE_PUBLIC_KEY: String(
          publicKey.export({ format: "pem", type: "spki" }),
        ),
        MEMEX_RELEASE_KEY_ID: "stable",
        PRODUCT_SHA: "1".repeat(40),
        MEMEX_NATIVE_TAG: tag,
        MEMEX_SELF_HOSTED_ENABLED: "true",
        REHEARSAL: "false",
        ...extra,
      },
    });
    return {
      status: result.status,
      logs: result.stderr + result.stdout,
      outputs: readFileSync(file("outputs"), "utf8"),
    };
  }
  return { run, file };
}

test("native workflow uses tested archives while the deployment record is pending", (t) => {
  const { run } = fixture(t);
  const script = workflow("release-native")
    .split('echo "previous=')[1]
    .split("\n")
    .slice(1)
    .join("\n")
    .split("\n  self-hosted:")[0];
  const pending = run(script);
  assert.equal(pending.status, 0, pending.logs);
  assert.match(pending.outputs, /self_hosted_has_targets=false/);
  const deferred = run(script, { PREPARED_HASH: hash });
  assert.notEqual(deferred.status, 0);
  assert.match(
    deferred.logs,
    /Expected the tested native candidate to be published/,
  );
  const changed = run(script, {}, "ffff");
  assert.equal(changed.status, 0, changed.logs);
  assert.match(changed.outputs, /self_hosted_has_targets=true/);
  const lost = run(script, { PREPARED_HASH: "ffff" }, "ffff");
  assert.notEqual(lost.status, 0);
  assert.match(
    lost.logs,
    /Expected the tested native candidate to be published/,
  );
});

test("website cannot drop a live installer after a failed first ledger write", (t) => {
  const { run } = fixture(t);
  const workflowText = workflow("release-pipeline");
  const script = workflowText.slice(
    workflowText.indexOf('          if [ "$MEMEX_SELF_HOSTED_ENABLED"'),
    workflowText.indexOf("  suite:"),
  );
  const disabled = { MEMEX_SELF_HOSTED_ENABLED: "false" };
  const live = run(script, disabled);
  assert.notEqual(live.status, 0);
  assert.match(live.logs, /Cannot disable a live/);
  const absent = run(script, { ...disabled, LIVE_STATUS: "404" });
  assert.equal(absent.status, 0, absent.logs);
  const outage = run(script, { LIVE_STATUS: "503" });
  assert.equal(outage.status, 0, outage.logs);
  assert.match(outage.outputs, /self_hosted_has_targets=false/);
  assert.match(outage.outputs, /extension_has_targets=true/);
});

test("finalization writes a deployment only on success with a matching live tag", (t) => {
  const { run, file } = fixture(t);
  const job = parse(workflow("release")).jobs["record-native"];
  const condition = job.if.replace(/^\$\{\{|\}\}$/g, "").trim();
  function record(result: string, liveTag = tag, docker = "skipped") {
    const enabled = runInNewContext(
      condition.replace("needs.finalize-native", "needs.finalize"),
      {
        cancelled: () => result === "cancelled",
        needs: { finalize: { result }, docker: { result: docker } },
      },
      { timeout: 100 },
    );
    if (enabled)
      return run(job.steps.at(-1).run, { MEMEX_NATIVE_TAG: liveTag });
  }
  for (const status of ["failure", "skipped", "cancelled"]) {
    record(status);
    assert.equal(existsSync(file("posts")), false);
  }
  for (const docker of ["failure", "cancelled"]) {
    record("success", tag, docker);
    assert.equal(existsSync(file("posts")), false);
  }
  assert.match(record("success", "different")?.logs ?? "", /does not match/);
  assert.equal(existsSync(file("posts")), false);
  const success = record("success", tag, "success");
  assert.equal(success?.status, 0, success?.logs);
  const posts = readFileSync(file("posts"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(posts[0].environment, "release/self-hosted");
  assert.equal(posts[0].payload.hash, hash);
  assert.equal(posts[1].state, "success");
});

test("the release installs under the same protected directory as the Linux systemd test", () => {
  const linuxTest = readFileSync(
    new URL("./ci/self-hosted-test/linux.sh", import.meta.url),
    "utf8",
  );
  const installDir = linuxTest.match(
    /^install_dir=\${MEMEX_INSTALL_DIR:-([^}]+)}/m,
  )?.[1];
  assert.ok(installDir);
  const job = parse(workflow("release-self-hosted")).jobs.install;
  const script: string = job.steps.find((step: { run?: string }) =>
    step.run?.includes("sudo ./install.sh"),
  ).run;
  const directory = script.match(/^cd (\S+)$/m)?.[1];
  assert.equal(directory, installDir);
  assert.doesNotMatch(directory, /^\/opt\//);
});

function signingInputs(caller: "release-native" | "release-pipeline") {
  const job = parse(workflow(caller)).jobs["self-hosted"];
  const mode = job.with.rehearsal;
  assert.equal(mode, caller === "release-pipeline");
  assert.equal(job.uses, "./.github/workflows/release-self-hosted.yml");
  const signer = parse(workflow("release-self-hosted"));
  const build = signer.jobs.package;
  const step = build.steps.find(
    (item: { name?: string }) => item.name === "Sign the verified candidate",
  );
  assert.equal(
    build.environment,
    "${{ inputs.rehearsal && 'self-hosted-rehearsal' || 'self-hosted-signing' }}",
  );
  assert.equal(build.env.REHEARSAL, "${{ inputs.rehearsal }}");
  assert.equal(
    step.env.PRIVATE_KEY,
    "${{ !inputs.rehearsal && secrets.MEMEX_SIGNING_PRIVATE_KEY || '' }}",
  );
  assert.equal(
    signer.on.workflow_call.secrets.MEMEX_SIGNING_PRIVATE_KEY.required,
    false,
  );
  if (mode) {
    assert.equal(job.secrets, undefined);
    return { REHEARSAL: "true", PRIVATE_KEY: "" };
  }
  const prepare = parse(workflow("release")).jobs["prepare-native"];
  assert.equal(prepare.uses, "./.github/workflows/release-native.yml");
  const key = {
    MEMEX_SIGNING_PRIVATE_KEY: "${{ secrets.MEMEX_SIGNING_PRIVATE_KEY }}",
  };
  assert.deepEqual(prepare.secrets, key);
  assert.deepEqual(job.secrets, key);
  assert.equal(
    parse(workflow(caller)).on.workflow_call.secrets.MEMEX_SIGNING_PRIVATE_KEY
      .required,
    true,
  );
  return {
    REHEARSAL: "false",
    PRIVATE_KEY: String(privateKey.export({ format: "pem", type: "pkcs8" })),
  };
}

test("the production signing step requires a key and produces a verifiable manifest", (t) => {
  const { file, run } = fixture(t);
  const script = parse(workflow("release-self-hosted")).jobs.package.steps.find(
    (item: { name?: string }) => item.name === "Sign the verified candidate",
  ).run;
  const command = `
    cd "$RUNNER_TEMP"
    mkdir -p candidate
    ${script}
  `;
  symlinkSync(
    join(import.meta.dirname, "..", "scripts"),
    file("scripts"),
    "dir",
  );
  mkdirSync(file("dist/release/self-hosting"), { recursive: true });
  writeFileSync(
    file("dist/release/self-hosting/release-manifest-payload.json"),
    payload,
  );
  const manifest = file("candidate/release-manifest.json");
  assert.notEqual(run(command).status, 0);
  assert.equal(existsSync(manifest), false);
  const result = run(command, signingInputs("release-native"));
  assert.equal(result.status, 0, result.logs);
  assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")), document);
  assert.equal(existsSync(file("release.key")), false);

  const temporary = generateKeyPairSync("ed25519");
  writeFileSync(
    file("release.key"),
    temporary.privateKey.export({ format: "pem", type: "pkcs8" }),
  );
  const rehearsal = run(command, signingInputs("release-pipeline"));
  assert.equal(rehearsal.status, 0, rehearsal.logs);
  const signed = JSON.parse(readFileSync(manifest, "utf8"));
  assert.equal(signed.keyId, "rehearsal");
  assert.ok(
    verify(
      null,
      payload,
      temporary.publicKey,
      Buffer.from(signed.signature, "base64url"),
    ),
  );
  assert.equal(existsSync(file("release.key")), false);
});
