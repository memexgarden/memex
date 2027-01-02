// The jobs of the full black box suite, and what it leaves out.
// `.github/workflows/black-box-run.yml` has one GitHub job per group.
import { webGroups } from "../../testing/e2e/scripts/web-groups.mjs";
import { leftOutTests } from "./left-out-tests.mjs";

const IDLE_SLEEP =
  "server/src/features/self-hosting/runtime/launcher-idle-sleep.test.ts";
const X_BROADCAST =
  "server/src/features/twitter/handlers/x-broadcast-replay.test.ts";

export const exclusions = [
  {
    what: "testing/e2e/mobile/",
    reason:
      "release-daily.yml runs the Android and iPhone tests, because their result decides about phone releases",
  },
  {
    what: IDLE_SLEEP,
    reason:
      "needs a backend of its own that sleeps after one idle minute; pnpm run test:e2e:full runs it",
  },
  {
    what: X_BROADCAST,
    reason: "needs a Groq key and a live broadcast on X",
  },
];

/** The backend tests that pull requests leave out and that this suite runs. */
export const backendFiles = leftOutTests.stack
  .map(({ file }) => file)
  .filter((file) => file !== IDLE_SLEEP && file !== X_BROADCAST);

export const webGroup = (name) => webGroups.find((group) => group.ns === name);

export const extensionParts = new Map([
  ["extension-fresh", ["fresh-1of2", "fresh-2of2"]],
  ["extension-shared-1", ["shared-1of4", "shared-2of4"]],
  ["extension-shared-2", ["shared-3of4", "shared-4of4"]],
]);

/** Some sites refuse a headless browser by its name. */
export const browserUserAgent =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

export const extensionGroupEnv = ({
  namespace,
  portOffset,
  baseUrl,
  parts,
  outputDir,
}) => ({
  E2E_EXTENSION_USER_AGENT: browserUserAgent,
  E2E_EXTENSION_NAMESPACE: namespace,
  E2E_EXTENSION_PORT_OFFSET: portOffset,
  E2E_EXTENSION_KEEP_BACKEND: "1",
  E2E_EXTENSION_READY_ORIGIN: baseUrl,
  E2E_EXTENSION_PARTS: parts.join(","),
  E2E_EXTENSION_WEIGHTS: "ci",
  E2E_OUTPUT: outputDir,
});

export const blackBoxGroups = [
  ...webGroups.map(({ ns }) => ns),
  ...extensionParts.keys(),
  "backend",
];
