import config from "./extension.config.ts";

/** `pnpm run test:live-youtube`: watches the real site, so no suite runs it. */
export default {
  ...config,
  tests: ["live/youtube.e2e.ts"],
  output: ".artifacts/live-youtube",
  timeout: 240_000,
};
