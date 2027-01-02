import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import process from "node:process";

export function runStep(
  step,
  { root, env, useRipsaw, activeChildren, isInterrupted },
) {
  const start = performance.now();
  const wrap = useRipsaw && !step.shared;
  const cmd = wrap ? process.execPath : step.command;
  const args = wrap
    ? ["scripts/dev-slot.ts", "run", "--", step.command, ...step.args]
    : step.args;
  const stepEnv = {
    ...env,
    ...(step.env ?? {}),
    npm_lifecycle_event: step.name.split(" ")[0],
  };
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd: root,
      env: stepEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    activeChildren?.add(child);
    const chunks = [];
    child.stdout.on("data", (c) => chunks.push(c));
    child.stderr.on("data", (c) => chunks.push(c));
    const reply = (code, signal, output) => {
      activeChildren?.delete(child);
      done({
        name: step.name,
        suite: step.suite,
        testFiles: step.testFiles,
        eventsFile: step.eventsFile,
        isRemote: step.isRemote,
        code,
        signal,
        interrupted: Boolean(isInterrupted?.()),
        durationMs: performance.now() - start,
        output,
      });
    };
    child.once("error", (err) => reply(1, null, `${err.message}\n`));
    child.once("close", (code, sig) =>
      reply(
        sig ? 1 : (code ?? 1),
        sig ?? null,
        Buffer.concat(chunks).toString("utf8"),
      ),
    );
  });
}
