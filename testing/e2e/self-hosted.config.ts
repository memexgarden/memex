import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";
import { extensionChrome } from "./extension/chrome-provider.ts";
import { installedServerNamespace } from "./self-hosted/installed-server.ts";

/**
 * The browser part of the self-hosted release test
 * (.github/workflows/self-hosted-test.yml): the real extension with a server
 * that was installed from a release package. Each file is one step, because the
 * job updates, restores or replaces the server between them. The browser
 * profile stays, like that of a person.
 */
const namespace = installedServerNamespace();

export default {
  tests:
    process.env.E2E_REGISTER_SERVER === "1"
      ? ["self-hosted/register-server.e2e.ts"]
      : [
          "self-hosted/save-note.e2e.ts",
          "self-hosted/find-note.e2e.ts",
          "self-hosted/delete-note.e2e.ts",
        ],
  targets: [
    {
      name: "self-hosted",
      engine: web({ browser: extensionChrome(namespace) }),
      app: { url: namespace.serverOrigin },
    },
  ],
  workers: 1,
  retries: 0,
  timeout: 180_000,
  output: process.env.E2E_OUTPUT ?? ".artifacts/self-hosted",
  reporters: ["list", "junit", "markdown"],
  trace: "retain-on-failure",
  video: "retain-on-failure",
} satisfies E2EConfig;
