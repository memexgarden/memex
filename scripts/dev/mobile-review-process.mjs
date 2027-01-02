/* oxlint-disable no-console -- Local review progress and results go to the terminal. */
import { spawn } from "node:child_process";

const children = new Set();

export function runCommand(repoRoot, command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      stdio: "inherit",
      ...options,
    });
    children.add(child);
    child.on("error", (error) => {
      children.delete(child);
      console.error(
        `[local-mobile-review] Failed to run ${command}: ${error.message}`,
      );
      resolve(1);
    });
    child.on("exit", (code) => {
      children.delete(child);
      resolve(code ?? 1);
    });
  });
}

// A single abort signal covers every build and lease in the review.
export function holdSignals() {
  const interrupted = new AbortController();
  const stop = (signal) => {
    interrupted.abort(new DOMException(`Stopped by ${signal}.`, "AbortError"));
    for (const child of children) child.kill(signal);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return {
    interrupted: interrupted.signal,
    dispose() {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    },
  };
}
