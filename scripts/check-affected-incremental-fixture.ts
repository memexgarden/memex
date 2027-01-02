import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const CHECK_AFFECTED = path.join(repoRoot, "scripts/checks/check-affected.mjs");

export function createIncrementalRepo(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "check-affected-inc-"));
  const fakeBin = mkdtempSync(path.join(tmpdir(), "check-affected-bin-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(fakeBin, { recursive: true, force: true });
  });

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();

  const write = (rel: string, content: string) => {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };

  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };

  const logFile = path.join(root, ".git/vitest-runs.jsonl");
  const stubMjs = path.join(fakeBin, "pnpm-stub.mjs");
  writeFileSync(
    stubMjs,
    `import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const eventsFile = process.env.MEMEX_AFFECTED_EVENTS_FILE;
const repoRoot = process.env.MEMEX_AFFECTED_REPO_ROOT || process.cwd();
const isTestStep = args.includes("vitest") || args.includes("test:run");
if (!isTestStep) {
  if (process.env.FAIL_STEP && args.includes(process.env.FAIL_STEP)) process.exit(1);
  process.exit(0);
}

const maxIdx = args.findIndex((a) => a.startsWith("--maxWorkers="));
const rawFiles = maxIdx >= 0 ? args.slice(maxIdx + 1) : [];
const isServer = args[0] === "--filter" && args[1] === "server";
const files = rawFiles.map((f) => {
  const abs = path.isAbsolute(f)
    ? f
    : path.resolve(isServer ? path.join(repoRoot, "server") : repoRoot, f);
  return path.relative(repoRoot, abs).split(path.sep).join("/");
});
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ files }) + "\\n");

const emit = (ev) => {
  if (eventsFile) appendFileSync(eventsFile, JSON.stringify(ev) + "\\n");
};
if (process.env.DIRTY_DURING_TEST === "1") {
  writeFileSync(path.join(repoRoot, "dirty-during-test.txt"), "dirty\\n");
}
if (process.env.MOVE_HEAD_DURING_TEST === "1") {
  writeFileSync(path.join(repoRoot, "moved-during-test.txt"), "moved\\n");
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "add", "moved-during-test.txt"], { cwd: repoRoot });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "move head"], { cwd: repoRoot });
}

const failSet = new Set((process.env.FAIL_FILES || "").split(",").filter(Boolean));
const interruptAfter = process.env.INTERRUPT_AFTER ? Number(process.env.INTERRUPT_AFTER) : -1;
const skipped = process.env.SKIP_FILES === "1";
const crashNoEnd = process.env.CRASH_NO_END === "1";
const unhandledError = process.env.UNHANDLED_ERROR === "1";

let anyFailed = false;
for (let i = 0; i < files.length; i++) {
  const file = files[i];
  const failed = failSet.has(file);
  if (failed) anyFailed = true;
  emit({
    type: "file",
    file,
    state: failed ? "failed" : skipped ? "skipped" : "passed",
    ok: !failed,
    errors: failed ? 1 : 0,
    unhandledErrors: 0,
  });
  if (interruptAfter >= 0 && i + 1 === interruptAfter) {
    if (process.env.INTERRUPT_SIGNAL === "parent") {
      process.kill(process.ppid, "SIGTERM");
      await new Promise((r) => setTimeout(r, 1000));
    } else {
      process.kill(process.pid, "SIGTERM");
    }
  }
  if (process.env.ABORT === "1") process.kill(process.pid, "SIGABRT");
  if (crashNoEnd) process.exit(1);
}

if (unhandledError) {
  emit({ type: "end", reason: "failed", unhandledErrors: 1 });
  process.exit(1);
}
emit({ type: "end", reason: anyFailed ? "failed" : "passed", unhandledErrors: 0 });
process.exit(anyFailed ? 1 : 0);
`,
  );
  const pnpmPath = path.join(fakeBin, "pnpm");
  writeFileSync(
    pnpmPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubMjs)} "$@"\n`,
  );
  chmodSync(pnpmPath, 0o755);

  git("init", "-q", "-b", "main");
  const okStub = (name: string) =>
    `if (process.env.FAIL_STEP === "${name}") { console.error("${name} failed"); process.exit(1); }\n`;
  write("package.json", '{"name":"tmp","private":true}\n');
  write("scripts/ci-inputs.project.json", "{}\n");
  write("scripts/checks/check-secrets.ts", okStub("secrets"));
  write("scripts/check-effect.ts", okStub("effect"));
  write("scripts/checks/check-format.ts", okStub("format"));
  write("scripts/checks/lint.sh", "#!/bin/sh\nexit 0\n");
  cpSync(CHECK_AFFECTED, path.join(root, "scripts/checks/check-affected.mjs"));
  write("client/vitest.config.ts", "export default {};\n");
  write("server/vitest.config.ts", "export default {};\n");
  write("common/vitest.config.ts", "export default {};\n");
  write("client/touchpoints/mobile/vitest.config.ts", "export default {};\n");
  write("client/touchpoints/mobile/index.js", "export {};\n");
  write("client/touchpoints/mobile/app/placeholder.ts", "export {};\n");
  write("client/touchpoints/mobile/src/placeholder.ts", "export {};\n");
  write(
    "server/services/railway/provider-runtime/vitest.config.ts",
    "export default {};\n",
  );

  // Six client tests keep 1-3 selected files below the 50% full-suite cutoff.
  write("client/src/a.ts", "export const a = 1;\n");
  write("client/src/b.ts", "export const b = 1;\n");
  write("client/src/main-dep.ts", "export const m = 1;\n");
  write("client/src/a.test.ts", 'import { a } from "./a";\nvoid a;\n');
  write("client/src/b.test.ts", 'import { b } from "./b";\nvoid b;\n');
  write(
    "client/src/ab.test.ts",
    'import { a } from "./a";\nimport { m } from "./main-dep";\nvoid a; void m;\n',
  );
  write("client/src/d.test.ts", "export const d = 1;\n");
  write("client/src/e.test.ts", "export const e = 1;\n");
  write("client/src/f.test.ts", "export const f = 1;\n");

  write("server/src/s1.ts", "export const s1 = 1;\n");
  write("server/src/s1.test.ts", 'import { s1 } from "./s1";\nvoid s1;\n');
  write("server/src/s2.test.ts", "export const s2 = 1;\n");
  write("server/src/s3.test.ts", "export const s3 = 1;\n");

  write("common/src/c1.ts", "export const c1 = 1;\n");
  write("common/src/c1.test.ts", 'import { c1 } from "./c1";\nvoid c1;\n');
  write("common/src/c2.test.ts", "export const c2 = 1;\n");
  write("common/src/c3.test.ts", "export const c3 = 1;\n");

  const base = commit("base");
  git("update-ref", "refs/remotes/origin/main", base);
  git("switch", "-qc", "feature/work");

  const runCli = (args: string[] = [], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [CHECK_AFFECTED, ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        DEV_SLOT_BYPASS: "1",
        PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}`,
        ...extraEnv,
      },
    });

  const popRuns = (): string[][] => {
    if (!existsSync(logFile)) return [];
    const lines = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean);
    rmSync(logFile, { force: true });
    return lines.map((l) => (JSON.parse(l) as { files: string[] }).files);
  };

  return { root, git, write, commit, base, runCli, popRuns };
}
