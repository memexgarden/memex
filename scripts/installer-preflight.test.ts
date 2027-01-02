import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
const bootstrapPath = join(
  root,
  "client/touchpoints/self-hosting/bootstrap.sh",
);
const installPath = join(root, "client/touchpoints/self-hosting/install.sh");

function createSandbox(
  t: TestContext,
  options: {
    hasAptGet?: boolean;
    uid?: number;
    sudoMode?: "missing" | "nopasswd" | "password-ok" | "password-fail";
    memTotalKb?: number;
    swapTotalKb?: number;
    ttyDevice?: string;
    existingSwapFiles?: string[];
    fstabContent?: string;
  } = {},
) {
  const {
    hasAptGet = true,
    uid = 1000,
    sudoMode = "nopasswd",
    memTotalKb = 2_097_152,
    swapTotalKb = 0,
    ttyDevice = "/dev/null",
    existingSwapFiles = [],
    fstabContent = "",
  } = options;
  const dir = mkdtempSync(join(tmpdir(), "memex-preflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);

  for (const name of [
    "sh",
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
    "sha256sum",
  ]) {
    const source = execFileSync("sh", ["-c", `command -v ${name}`], {
      encoding: "utf8",
    }).trim();
    symlinkSync(source, join(bin, name));
  }

  const tool = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, {
      mode: 0o755,
    });

  const eventsFile = join(dir, "events.log");
  tool(
    "uname",
    `case "\${1:-}" in
      -s) echo "Linux" ;;
      -m) echo "x86_64" ;;
      -sm) echo "Linux x86_64" ;;
    esac`,
  );
  tool("id", `echo "${uid}"`);
  tool(
    "curl",
    `echo "curl:$*" >> "${eventsFile}"
    echo "fake curl reached" >&2
    exit 99`,
  );
  if (hasAptGet) {
    tool(
      "apt-get",
      `echo "apt-get:$*" >> "${eventsFile}"
      : > "${dir}/apt-created-file"
      echo "fake apt-get reached" >&2
      exit 98`,
    );
  }
  if (sudoMode !== "missing") {
    const nStatus = sudoMode === "nopasswd" ? 0 : 1;
    const vStatus = sudoMode === "password-fail" ? 1 : 0;
    tool(
      "sudo",
      `echo "sudo:$*" >> "${eventsFile}"
      case "\${1:-}" in
        -n) exit ${nStatus} ;;
        -v)
          [ -t 0 ] || { echo "sudo -v expected terminal stdin" >&2; exit 2; }
          exit ${vStatus}
          ;;
      esac
      exec "$@"`,
    );
  }

  const meminfoFile = join(dir, "meminfo");
  writeFileSync(
    meminfoFile,
    `MemTotal:       ${memTotalKb} kB\nMemFree:        100000 kB\nSwapTotal:      ${swapTotalKb} kB\n`,
  );
  const swapDir = join(dir, "swaproot");
  mkdirSync(swapDir);
  for (const name of existingSwapFiles) {
    writeFileSync(join(swapDir, name.replace(/^\/+/, "")), "");
  }
  const fstabFile = join(dir, "fstab");
  writeFileSync(fstabFile, fstabContent);
  const installRoot = join(dir, "opt/memex/current");
  const env: NodeJS.ProcessEnv = {
    PATH: bin,
    TMPDIR: dir,
    MEMEX_MEMINFO_FILE: meminfoFile,
    MEMEX_SWAP_DIR: swapDir,
    MEMEX_FSTAB_FILE: fstabFile,
    ...(ttyDevice ? { MEMEX_TTY_DEVICE: ttyDevice } : {}),
  };

  const runBootstrap = () =>
    spawnSync(
      "sh",
      [
        "-s",
        "--",
        "--bundle-url",
        "https://releases.memex.garden/self-hosted/memex-self-hosted-1.0.0.tar.gz",
        "--sha256",
        "0".repeat(64),
        "--native-version",
        "1.0.0",
        "--install-root",
        installRoot,
        "--",
      ],
      {
        cwd: dir,
        env,
        encoding: "utf8",
        input: readFileSync(bootstrapPath, "utf8"),
      },
    );

  const runInstall = () =>
    spawnSync("sh", [installPath, "--install-dir", installRoot], {
      cwd: dir,
      env,
      encoding: "utf8",
    });

  const events = () =>
    existsSync(eventsFile)
      ? readFileSync(eventsFile, "utf8").trim().split("\n").filter(Boolean)
      : [];

  return { dir, env, events, installRoot, runBootstrap, runInstall };
}

test("Linux package setup creates readable files under a private umask", (t) => {
  const { dir, env } = createSandbox(t, { uid: 0 });
  const result = spawnSync(
    "sh",
    ["-c", 'umask 077; exec sh "$1"', "sh", installPath],
    {
      cwd: dir,
      env,
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 98, result.stderr);
  assert.equal(statSync(join(dir, "apt-created-file")).mode & 0o777, 0o644);
});

test("bootstrap.sh and install.sh stop before download when apt-get is missing", (t) => {
  const box = createSandbox(t, { hasAptGet: false });

  const bootstrap = box.runBootstrap();
  assert.notEqual(bootstrap.status, 0);
  assert.match(bootstrap.stderr, /Debian and Ubuntu/);
  assert.match(bootstrap.stderr, /apt-get/);
  assert.deepEqual(box.events(), []);
  assert.equal(existsSync(join(box.dir, "opt")), false);
  assert.deepEqual(readdirSync(box.dir).sort(), [
    "bin",
    "fstab",
    "meminfo",
    "swaproot",
  ]);

  const resume = box.runInstall();
  assert.notEqual(resume.status, 0);
  assert.match(resume.stderr, /Debian and Ubuntu/);
  assert.deepEqual(box.events(), []);
});

test("bootstrap.sh and install.sh stop before download when RAM plus swap is under 1,400 MB", (t) => {
  // 512 MB VM without swap (kernel reports ~488 MB usable).
  const low = createSandbox(t, { memTotalKb: 500_000, swapTotalKb: 0 });
  const lowOutputs = [low.runBootstrap(), low.runInstall()];
  for (const result of lowOutputs) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /488 MB/);
    assert.match(result.stderr, /1,400 MB/);
    assert.match(result.stderr, /sudo fallocate -l 1G \/swapfile/);
    assert.match(result.stderr, /sudo chmod 600 \/swapfile/);
    assert.match(result.stderr, /sudo mkswap \/swapfile/);
    assert.match(result.stderr, /sudo swapon \/swapfile/);
    assert.match(result.stderr, /sudo tee -a \/etc\/fstab/);
    assert.deepEqual(low.events(), []);
  }
  assert.equal(lowOutputs[0].stderr, lowOutputs[1].stderr);
  assert.equal(existsSync(join(low.dir, "opt")), false);

  const vm1gb = createSandbox(t, { memTotalKb: 955 * 1024, swapTotalKb: 0 });
  assert.notEqual(vm1gb.runBootstrap().status, 0);
  assert.match(vm1gb.runInstall().stderr, /955 MB/);
  assert.deepEqual(vm1gb.events(), []);

  const justUnder = createSandbox(t, {
    memTotalKb: 1399 * 1024,
    swapTotalKb: 0,
  });
  assert.notEqual(justUnder.runBootstrap().status, 0);
  assert.deepEqual(justUnder.events(), []);

  const exact = createSandbox(t, { memTotalKb: 1400 * 1024, swapTotalKb: 0 });
  const exactResult = exact.runBootstrap();
  assert.equal(exactResult.status, 1);
  assert.ok(exact.events().some((line) => line.startsWith("curl:")));

  const withSwap = createSandbox(t, {
    memTotalKb: 512 * 1024,
    swapTotalKb: 1024 * 1024,
  });
  const swapBootstrap = withSwap.runBootstrap();
  assert.equal(swapBootstrap.status, 1);
  assert.ok(withSwap.events().some((line) => line.startsWith("curl:")));

  const swapResume = withSwap.runInstall();
  assert.equal(swapResume.status, 98);
  assert.match(swapResume.stderr, /fake apt-get reached/);
});

test("swap instructions omit sudo for root and avoid colliding swapfile names", (t) => {
  const rootExisting = createSandbox(t, {
    uid: 0,
    sudoMode: "missing",
    memTotalKb: 500_000,
    swapTotalKb: 0,
    existingSwapFiles: ["/swapfile"],
  });
  const rootOutputs = [rootExisting.runBootstrap(), rootExisting.runInstall()];
  for (const result of rootOutputs) {
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stderr, /\bsudo\b/);
    assert.match(result.stderr, /fallocate -l 1G \/swapfile-memex\b/);
    assert.match(
      result.stderr,
      /echo '\/swapfile-memex none swap sw 0 0' >> \/etc\/fstab/,
    );
  }
  assert.equal(rootOutputs[0].stderr, rootOutputs[1].stderr);

  const fstabExisting = createSandbox(t, {
    memTotalKb: 500_000,
    swapTotalKb: 0,
    existingSwapFiles: ["/swapfile-memex"],
    fstabContent: "/swapfile none swap sw 0 0\n",
  });
  const fstabResult = fstabExisting.runBootstrap();
  assert.notEqual(fstabResult.status, 0);
  assert.match(fstabResult.stderr, /sudo fallocate -l 1G \/swapfile-memex-2\b/);
});

test("standalone copy of install.sh runs outside a bundle and reaches apt-get", (t) => {
  const box = createSandbox(t);
  const soloDir = mkdtempSync(join(tmpdir(), "memex-solo-install-"));
  t.after(() => rmSync(soloDir, { recursive: true, force: true }));
  const soloInstall = join(soloDir, "install.sh");
  copyFileSync(installPath, soloInstall);

  const result = spawnSync(
    "sh",
    [soloInstall, "--install-dir", box.installRoot],
    {
      cwd: soloDir,
      env: box.env,
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 98, result.stderr);
  assert.match(result.stderr, /fake apt-get reached/);
  assert.deepEqual(readdirSync(soloDir), ["install.sh"]);
});

test("bootstrap.sh and install.sh verify root or sudo access before download", (t) => {
  const noSudo = createSandbox(t, { uid: 1000, sudoMode: "missing" });
  for (const result of [noSudo.runBootstrap(), noSudo.runInstall()]) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /as root/i);
    assert.match(result.stderr, /terminal/i);
    assert.deepEqual(noSudo.events(), []);
  }

  const noTty = createSandbox(t, {
    uid: 1000,
    sudoMode: "password-ok",
    ttyDevice: "/dev/null",
  });
  for (const result of [noTty.runBootstrap(), noTty.runInstall()]) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /terminal/i);
    assert.match(result.stderr, /as root/i);
  }
  assert.deepEqual(noTty.events(), ["sudo:-n true", "sudo:-n true"]);

  const asRoot = createSandbox(t, {
    uid: 0,
    sudoMode: "missing",
    ttyDevice: "/dev/null",
  });
  assert.equal(asRoot.runBootstrap().status, 1);
  assert.ok(asRoot.events().some((line) => line.startsWith("curl:")));
});

test("piped bootstrap.sh prompts with sudo -v over /dev/tty when a terminal is available", (t) => {
  const scriptBin = execFileSync("sh", ["-c", "command -v script"], {
    encoding: "utf8",
  }).trim();
  const okBox = createSandbox(t, {
    uid: 1000,
    sudoMode: "password-ok",
    ttyDevice: "",
  });
  const runner = join(okBox.dir, "pipe-run.sh");
  writeFileSync(
    runner,
    `#!/bin/sh
set -eu
cat "${bootstrapPath}" | sh -s -- \
  --bundle-url https://releases.memex.garden/self-hosted/memex-self-hosted-1.0.0.tar.gz \
  --sha256 ${"0".repeat(64)} \
  --native-version 1.0.0 \
  --install-root "${okBox.installRoot}" --
`,
    { mode: 0o755 },
  );
  const ptyArgs =
    process.platform === "darwin"
      ? ["-q", "/dev/null", "sh", runner]
      : ["-qec", `sh "${runner}"`, "/dev/null"];
  const okRun = spawnSync(scriptBin, ptyArgs, {
    cwd: okBox.dir,
    env: okBox.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(okRun.error, undefined);
  assert.notEqual(okRun.status, 0);
  const okEvents = okBox.events();
  assert.equal(okEvents[0], "sudo:-n true", okRun.stdout + okRun.stderr);
  assert.equal(okEvents[1], "sudo:-v", okRun.stdout + okRun.stderr);
  assert.ok(okEvents[2]?.startsWith("curl:"), okRun.stdout + okRun.stderr);

  const failBox = createSandbox(t, {
    uid: 1000,
    sudoMode: "password-fail",
    ttyDevice: "",
  });
  const failRunner = join(failBox.dir, "pipe-fail.sh");
  writeFileSync(
    failRunner,
    `#!/bin/sh
set -eu
cat "${bootstrapPath}" | sh -s -- \
  --bundle-url https://releases.memex.garden/self-hosted/memex-self-hosted-1.0.0.tar.gz \
  --sha256 ${"0".repeat(64)} \
  --native-version 1.0.0 \
  --install-root "${failBox.installRoot}" --
`,
    { mode: 0o755 },
  );
  const failPtyArgs =
    process.platform === "darwin"
      ? ["-q", "/dev/null", "sh", failRunner]
      : ["-qec", `sh "${failRunner}"`, "/dev/null"];
  const failRun = spawnSync(scriptBin, failPtyArgs, {
    cwd: failBox.dir,
    env: failBox.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(failRun.error, undefined);
  assert.notEqual(failRun.status, 0);
  assert.deepEqual(failBox.events(), ["sudo:-n true", "sudo:-v"]);
});
