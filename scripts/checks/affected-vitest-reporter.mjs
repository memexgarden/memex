// Vitest reporter that streams per-file results as JSONL so completed passes
// survive failures in other files and interruptions (SIGINT/SIGTERM).
import { appendFileSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const AFFECTED_VITEST_REPORTER_PATH = fileURLToPath(import.meta.url);

function realPath(file) {
  const abs = path.resolve(file);
  try {
    return realpathSync(abs);
  } catch {
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(realPath(parent), path.basename(abs));
  }
}

export default class AffectedVitestReporter {
  constructor() {
    this.eventsFile = process.env.MEMEX_AFFECTED_EVENTS_FILE;
    this.root = realPath(process.env.MEMEX_AFFECTED_REPO_ROOT || process.cwd());
    this.vitest = undefined;
  }

  writeEvent(event) {
    if (!this.eventsFile) return;
    appendFileSync(this.eventsFile, `${JSON.stringify(event)}\n`);
  }

  normalizeFile(moduleId) {
    if (!moduleId) return "";
    const rel = path.isAbsolute(moduleId)
      ? path.relative(this.root, realPath(moduleId))
      : moduleId;
    return rel.split(path.sep).join("/");
  }

  onInit(vitest) {
    this.vitest = vitest;
  }

  onTestModuleEnd(testModule) {
    const file = this.normalizeFile(testModule.moduleId);
    const state = testModule.state();
    const ok = testModule.ok();
    const errors = testModule.errors().length;
    const unhandledErrors =
      this.vitest?.state?.getUnhandledErrors?.().length ?? 0;
    this.writeEvent({
      type: "file",
      file,
      state,
      ok,
      errors,
      unhandledErrors,
    });
  }

  onTestRunEnd(_testModules, unhandledErrors, reason) {
    const unhandledCount = Array.isArray(unhandledErrors)
      ? unhandledErrors.length
      : (this.vitest?.state?.getUnhandledErrors?.().length ?? 0);
    this.writeEvent({
      type: "end",
      reason: reason ?? "unknown",
      unhandledErrors: unhandledCount,
    });
  }
}
