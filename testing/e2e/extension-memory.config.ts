import config from "./extension.config.ts";

/** `pnpm run benchmark:extension-memory`: a measurement, not part of a suite. */
export default {
  ...config,
  tests: ["benchmarks/extension-memory.e2e.ts"],
  timeout: 600_000,
  // A recording of the page would add its own memory.
  trace: "off" as const,
  video: "off" as const,
};
