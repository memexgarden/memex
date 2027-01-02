import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import {
  readReleaseTrust,
  selectSignedRelease,
} from "../server/launcher/admin-release.mjs";
import { tsImport } from "tsx/esm/api";

const root = resolve(import.meta.dirname, "..");
const { buildWebsiteInstaller } = await tsImport(
  "./build-tools/website-installer.ts",
  {
    parentURL: import.meta.url,
    tsconfig: resolve(root, "scripts/build-tools/tsconfig.website-seo.json"),
  },
);

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "memex-website-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function localRelease(cwd: string) {
  // Isolate the release command's output and use the actual bundle builder
  // and manifest signer. No upload URLs or external credentials are passed.
  const tools = join(cwd, "scripts/build-tools");
  mkdirSync(tools, { recursive: true });
  for (const dir of ["config", "server"]) {
    symlinkSync(join(root, dir), join(cwd, dir));
  }
  for (const file of [
    "build-self-hosting-bundle.mjs",
    "sign-self-hosted-document.mjs",
  ]) {
    symlinkSync(join(root, "scripts/build-tools", file), join(tools, file));
  }
  const release = "release-self-hosted.mjs";
  copyFileSync(
    join(root, "scripts/build-tools", release),
    join(tools, release),
  );

  const { version } = JSON.parse(
    readFileSync(join(cwd, "config/release-version.json"), "utf8"),
  );
  const file = `memex-self-hosted-${version}.tar.gz`;
  const bundleUrl = `https://releases.memex.garden/self-hosted/${file}`;
  const publicFile = join(cwd, "public.pem");
  const privateFile = join(cwd, "private.pem");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(publicFile, publicKey.export({ type: "spki", format: "pem" }));
  writeFileSync(
    privateFile,
    privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  const keyId = "memex-website-test";
  execFileSync(
    process.execPath,
    [join(tools, release), "--push", "--local-only", "--skip-runtime-build"],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        MEMEX_MIN_EXTENSION_VERSION: version,
        MEMEX_RECOMMENDED_EXTENSION_VERSION: version,
        MEMEX_SCHEMA_VERSION: "0",
        MEMEX_RELEASE_MANIFEST_URL:
          "https://releases.memex.garden/self-hosted/stable.json",
        MEMEX_RELEASE_PUBLIC_KEY_FILE: publicFile,
        MEMEX_RELEASE_KEY_ID: keyId,
        MEMEX_SIGNING_KEY_ID: keyId,
        MEMEX_SIGNING_PRIVATE_KEY_FILE: privateFile,
        MEMEX_BUNDLE_DOWNLOAD_URL: bundleUrl,
        MEMEX_RELEASE_NOTES_URL: "https://memex.garden/",
      },
    },
  );
  const output = join(cwd, "dist/release/self-hosting");
  const payload = JSON.parse(
    readFileSync(join(output, "release-manifest-payload.json"), "utf8"),
  );
  assert.equal(payload.releases[0]?.maxExtensionVersion, null);
  const selfHosting = "client/touchpoints/self-hosting";
  mkdirSync(join(cwd, selfHosting), { recursive: true });
  copyFileSync(
    join(root, selfHosting, "bootstrap.sh"),
    join(cwd, selfHosting, "bootstrap.sh"),
  );
  copyFileSync(
    join(output, "website-release.json"),
    join(cwd, selfHosting, "website-release.json"),
  );
  return {
    archive: join(output, file),
    bundleUrl,
    pin: join(cwd, selfHosting, "website-release.json"),
  };
}

test("the Linux updater verifies a published manifest against the installed bundle", (t) => {
  const website = scratch(t);
  const { pin, archive, bundleUrl } = localRelease(website);
  const { document } = JSON.parse(readFileSync(pin, "utf8"));
  const root = join(website, "dist/release/self-hosting/bundle");
  const installed = readReleaseTrust(root);
  const trust = { ...installed, version: "0.0.0" };
  const { release, artifact } = selectSignedRelease(document, trust);
  assert.equal(release.version, installed.version);
  writeFileSync(
    join(root, "secrets/memex-release-public-key.pem"),
    installed.publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  );
  const der = readReleaseTrust(root);
  assert.deepEqual(
    selectSignedRelease(document, { ...der, version: trust.version }).artifact,
    artifact,
  );
  assert.equal(artifact.url, bundleUrl);
  assert.equal(
    artifact.sha256,
    createHash("sha256").update(readFileSync(archive)).digest("hex"),
  );
  assert.throws(() => selectSignedRelease(document, installed), /No newer/);
  if (process.getuid?.() !== 0) {
    // The operator can pipe the published file straight to the unprivileged worker.
    const result = spawnSync(
      process.execPath,
      ["client/touchpoints/self-hosting/ops/runner.mjs", "admin-update", "-"],
      {
        input: JSON.stringify(document),
        encoding: "utf8",
        env: { MEMEX_INSTALL_DIR: root, MEMEX_STATE_ROOT: website },
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Error: No newer Memex release for [^\n]+\n$/);
    assert.equal(existsSync(join(website, "last-update.json")), false);
  }
  assert.throws(() => selectSignedRelease(release, trust), /signed Memex/);
  assert.throws(
    () =>
      selectSignedRelease(
        { ...document, payload: document.payload.slice(1) },
        trust,
      ),
    /signature/,
  );
  assert.throws(
    () =>
      selectSignedRelease(document, {
        ...trust,
        publicKey: generateKeyPairSync("ed25519").publicKey,
      }),
    /signature/,
  );
});

test("unconfigured websites return a shell error before touching the server", async (t) => {
  const result = spawnSync("/bin/sh", [], {
    cwd: scratch(t),
    env: { PATH: "" },
    encoding: "utf8",
    input: await buildWebsiteInstaller(scratch(t)),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no published self-hosted release/i);
});

test("website-only builds reuse the signed live manifest and reject HTML or a different key", async (t) => {
  const website = scratch(t);
  const { pin } = localRelease(website);
  const expected = await buildWebsiteInstaller(website);
  const { keyId, publicKey, document } = JSON.parse(readFileSync(pin, "utf8"));
  rmSync(pin);
  const stage = resolve(root, "scripts/deploy/release/self-hosted.mjs");
  const fixture = join(website, "fixture.mjs");
  writeFileSync(
    fixture,
    `globalThis.fetch = async (url) => {
    if(url !== "https://memex.garden/self-hosted-stable.json") throw new Error("Unexpected request");
    return new Response(process.env.FIXTURE);
  };`,
  );
  const run = (response: string, key: string) =>
    spawnSync(process.execPath, ["--import", fixture, stage, "stage"], {
      cwd: website,
      encoding: "utf8",
      env: {
        MEMEX_RELEASE_PUBLIC_KEY: key,
        MEMEX_RELEASE_KEY_ID: keyId,
        MEMEX_NEW_BUNDLE: "false",
        FIXTURE: response,
      },
    });
  assert.notEqual(run("<html>", publicKey).status, 0);
  const other = generateKeyPairSync("ed25519")
    .publicKey.export({ type: "spki", format: "pem" })
    .toString();
  assert.notEqual(run(JSON.stringify(document), other).status, 0);
  assert.equal(existsSync(pin), false);
  const result = run(JSON.stringify(document), publicKey);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await buildWebsiteInstaller(website), expected);
});

test("install.sh verifies the signed release and runs its native installer outside a checkout", async (t) => {
  const website = scratch(t);
  const { archive, bundleUrl, pin } = localRelease(website);
  const script = await buildWebsiteInstaller(website);
  const cwd = scratch(t);
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  // Only POSIX tools and the download fixture are available. No Node,
  // package manager or privileged command can be called from this shell.
  for (const name of [
    "sh",
    "id",
    "dirname",
    "mkdir",
    "mktemp",
    "cp",
    "chmod",
    "ln",
    "tar",
    "gzip",
    "grep",
    "rm",
    "cat",
  ]) {
    const source = execFileSync("sh", ["-c", `command -v ${name}`], {
      encoding: "utf8",
    }).trim();
    symlinkSync(source, join(bin, name));
  }
  const tool = (name: string, command: string) =>
    writeFileSync(join(bin, name), "#!/bin/sh\nset -eu\n" + command + "\n", {
      mode: 0o755,
    });
  tool(
    "uname",
    `case "$1" in
      -s) echo "\${PLATFORM% *}" ;;
      -m) echo "\${PLATFORM#* }" ;;
      -sm) echo "$PLATFORM" ;;
    esac`,
  );
  tool(
    "sudo",
    `case "\${1:-}" in
      -n) shift; [ "\${1:-}" = "true" ] && exit 0 ;;
      -v) exit 0 ;;
    esac
    exec "$@"`,
  );
  const meminfo = join(cwd, "meminfo");
  writeFileSync(meminfo, "MemTotal: 2097152 kB\nSwapTotal: 0 kB\n");
  tool(
    "curl",
    `while [ "$#" -gt 0 ]; do
    case "$1" in
        "$BUNDLE_URL") source=$ARCHIVE; break ;;
        https://memex.garden/install.sh) source=$WEBSITE_INSTALLER; break ;;
    esac
    shift
done
[ "$#" -eq 3 ] && [ "$2" = "-o" ] || exit 22
cp "$source" "$3"`,
  );
  const current = join(cwd, "current");
  const run = (platform: string, input = script, args: string[] = []) =>
    spawnSync("sh", args, {
      cwd,
      env: {
        PATH: bin,
        TMPDIR: cwd,
        PLATFORM: platform,
        MEMEX_INSTALL_DIR: current,
        MEMEX_MEMINFO_FILE: meminfo,
        MEMEX_TTY_DEVICE: "/dev/null",
        BUNDLE_URL: bundleUrl,
        ARCHIVE: archive,
      },
      encoding: "utf8",
      input,
    });

  const unsupported = run("Darwin arm64");
  assert.notEqual(unsupported.status, 0);
  assert.match(unsupported.stderr, /Debian or Ubuntu/);
  const truncated = run("Linux x86_64", script.slice(0, -2));
  assert.notEqual(truncated.status, 0);
  assert.deepEqual(readdirSync(cwd).sort(), ["bin", "meminfo"]);

  const missingChecksum = run("Linux x86_64", script, ["-s", "--", "--help"]);
  assert.notEqual(missingChecksum.status, 0);
  assert.match(missingChecksum.stderr, /sha256sum/);
  symlinkSync(
    execFileSync("sh", ["-c", "command -v sha256sum"], {
      encoding: "utf8",
    }).trim(),
    join(bin, "sha256sum"),
  );

  const preview = run("Linux x86_64", script, ["-s", "--", "--help"]);
  assert.equal(preview.status, 0, preview.stderr);
  const source = join(root, "client/touchpoints/self-hosting/install.sh");
  const help = execFileSync("sh", [source, "--help"], { encoding: "utf8" });
  assert.ok(preview.stdout.endsWith(help));
  assert.deepEqual(readdirSync(cwd).sort(), ["bin", "meminfo"]);

  const missingApt = run("Linux x86_64");
  assert.notEqual(missingApt.status, 0);
  assert.match(missingApt.stderr, /Debian and Ubuntu/);
  assert.deepEqual(readdirSync(cwd).sort(), ["bin", "meminfo"]);

  // Provide a fake apt-get that stops install.sh before any system changes.
  tool("apt-get", 'echo "fake apt-get reached" >&2; exit 1');

  // Run the script cloud-init writes on the machine, serving the website
  // download and the signed archive from the same isolated release.
  const cloudConfig = readFileSync(
    join(root, "client/touchpoints/self-hosting/installers/cloud-init.yaml"),
    "utf8",
  );
  const invocation = cloudConfig
    .split("content: |\n")[1]
    ?.split("\nruncmd:")[0];
  assert.ok(invocation);
  const cloud = scratch(t);
  const cloudRoot = join(cloud, "current");
  const websiteInstaller = join(website, "install.sh");
  writeFileSync(websiteInstaller, script);
  const cloudInstall = spawnSync("sh", [], {
    cwd: cloud,
    env: {
      PATH: bin,
      TMPDIR: cloud,
      PLATFORM: "Linux x86_64",
      MEMEX_MEMINFO_FILE: meminfo,
      MEMEX_TTY_DEVICE: "/dev/null",
      BUNDLE_URL: bundleUrl,
      ARCHIVE: archive,
      WEBSITE_INSTALLER: websiteInstaller,
      MEMEX_INSTALL_DIR: cloudRoot,
    },
    encoding: "utf8",
    input: `umask 077\n${invocation}`,
  });
  assert.match(cloudInstall.stderr, /fake apt-get reached/);
  assert.ok(lstatSync(cloudRoot).isSymbolicLink());
  assert.equal(lstatSync(join(cloud, "releases")).mode & 0o005, 0o005);
  assert.equal(
    lstatSync(join(cloudRoot, "server/launcher/cli.mjs")).mode & 0o004,
    0o004,
  );
  assert.deepEqual(
    readFileSync(join(cloudRoot, "install.sh")),
    readFileSync(source),
  );
  assert.deepEqual(readdirSync(cloud).sort(), ["current", "releases"]);

  const installed = run("Linux aarch64");
  assert.notEqual(installed.status, 0);
  assert.match(installed.stderr, /fake apt-get reached/);
  assert.ok(lstatSync(current).isSymbolicLink());
  assert.deepEqual(
    readFileSync(join(current, "install.sh")),
    readFileSync(source),
  );
  assert.ok(existsSync(join(current, "server/launcher/cli.mjs")));
  assert.deepEqual(readdirSync(cwd).sort(), [
    "bin",
    "current",
    "meminfo",
    "releases",
  ]);
  const repeat = run("Linux aarch64");
  assert.notEqual(repeat.status, 0);
  assert.match(repeat.stderr, /already exists/);
  assert.equal(readdirSync(join(cwd, "releases")).length, 1);

  rmSync(current);
  const customDir = "chosen directory/current";
  const custom = run("Linux x86_64", script, [
    "-s",
    "--",
    "--no-browser",
    "--install-dir",
    `${customDir}///`,
    "--no-start",
  ]);
  assert.match(custom.stderr, /fake apt-get reached/);
  assert.equal(existsSync(current), false);
  assert.ok(lstatSync(join(cwd, customDir)).isSymbolicLink());
  assert.deepEqual(
    readFileSync(join(cwd, customDir, "install.sh")),
    readFileSync(source),
  );
  assert.ok(existsSync(join(cwd, customDir, "server/launcher/cli.mjs")));

  for (const options of [
    ["--install-dir"],
    ["--install-dir", "one", "--install-dir", "two"],
    ["--release-url", bundleUrl],
    [
      "--release-sha256",
      createHash("sha256").update(readFileSync(source)).digest("hex"),
    ],
  ]) {
    const invalid = run("Linux x86_64", script, ["-s", "--", ...options]);
    assert.equal(invalid.status, 64, invalid.stderr);
    assert.equal(existsSync(current), false);
  }

  appendFileSync(archive, "!");
  const corrupt = run("Linux x86_64");
  assert.notEqual(corrupt.status, 0);
  assert.match(corrupt.stderr, /checksum mismatch/);
  assert.equal(existsSync(current), false);
  assert.equal(readdirSync(join(cwd, "releases")).length, 1);

  const previous = process.env.MEMEX_RELEASE_MANIFEST_FILE;
  try {
    process.env.MEMEX_RELEASE_MANIFEST_FILE = join(
      website,
      "other-manifest.json",
    );
    assert.equal(await buildWebsiteInstaller(website), script);
  } finally {
    if (previous === undefined) delete process.env.MEMEX_RELEASE_MANIFEST_FILE;
    else process.env.MEMEX_RELEASE_MANIFEST_FILE = previous;
  }
  const release = JSON.parse(readFileSync(pin, "utf8"));
  writeFileSync(pin, JSON.stringify({ ...release, keyId: "another-key" }));
  await assert.rejects(buildWebsiteInstaller(website), /does not match/);
  release.document.payload = Buffer.from("{}").toString("base64url");
  writeFileSync(pin, JSON.stringify(release));
  await assert.rejects(buildWebsiteInstaller(website), /signature is invalid/);
});

test("failed installer staging excludes only web from builds, dispatch and ledger", (t) => {
  const cwd = scratch(t);
  const stage = resolve(root, "scripts/deploy/release/self-hosted.mjs");
  for (const remaining of [{ "backend-auth": "hash" }, {}]) {
    const file = join(cwd, `env-${Object.keys(remaining).length}`);
    execFileSync(process.execPath, [stage, "defer-web"], {
      cwd,
      env: {
        BACKEND_TARGETS: JSON.stringify({ web: "web-hash", ...remaining }),
        GITHUB_ENV: file,
      },
    });
    assert.equal(
      readFileSync(file, "utf8"),
      `BACKEND_TARGETS=${JSON.stringify(remaining)}\nBACKEND_TARGET_IDS=${Object.keys(remaining).join(",")}\n`,
    );
  }
});
