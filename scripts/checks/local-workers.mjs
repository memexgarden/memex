import { resolveLocalWorkers } from "../dev-slot.ts";

// The native TypeScript compiler uses Go's scheduler. Without this limit
// a single type check can use every core before the next pool sample.
export function limitCheckWorkers(env) {
  if (env.CI) return;
  const workers = resolveLocalWorkers(env);
  if (workers === undefined) return;
  env.GOMAXPROCS ??= String(workers);
  env.MEMEX_REACT_COMPILER_WORKERS ??= String(Math.min(workers, 4));
}
