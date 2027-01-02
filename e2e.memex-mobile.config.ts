import config from "./e2e.mobile.config.ts";

export default {
  ...config,
  // Reading a long page can take three seconds on a busy Android emulator.
  timeout: 240_000,
  assertionTimeout: 30_000,
};
