// In remote mode Draft CI runs the full checks, so `pr:ship` needs only the
// affected checks here. The template's shipping step runs all local checks when
// HEAD has no saved pass of them. This saves the pass of the affected checks
// for that step.
import { testEnvironmentKey } from "./incremental-tests.ts";
import { readSavedRecord, type CheckRecord } from "./pr-ready-checks.ts";
import {
  recordAt,
  recordFile,
  requireUnchanged,
  root,
} from "./pr-ready-state.ts";

const AFFECTED = "pnpm run ci:local:affected";

export function acceptAffectedChecks(sourceHead: string) {
  requireUnchanged(sourceHead);
  const environment = testEnvironmentKey(root);
  const saved = readSavedRecord(recordFile());
  // The earlier passes of another environment must not get the name of this one.
  const same = saved?.passedEnvironment === environment;
  recordAt({
    sourceHead,
    name: "check",
    result: { status: "passed", commands: [AFFECTED] },
    passedInputs: (same && saved.passedInputs) || {},
    passedHeads: (same && saved.passedHeads) || {},
    passedEnvironment: environment,
  });
}

// The pass counts only for the remote run that saved it. A later local run at
// the same commit still needs the full checks.
export function dropAffectedChecks() {
  const saved: CheckRecord | undefined = readSavedRecord(recordFile());
  const commands = saved?.checks.check?.commands;
  if (saved && commands?.length === 1 && commands[0] === AFFECTED) {
    recordAt({ sourceHead: saved.head, name: "check", result: null });
  }
}
