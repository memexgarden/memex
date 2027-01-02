import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Browser, test as base } from "@e2e-dev/web";
import { ExtensionHarness, openRibbon } from "../extension/helpers.ts";
import { ExtensionSidebarPageObject } from "../page-objects/extension-sidebar-page-object.ts";
import {
  installedServerNamespace,
  journeyOf,
  openServerNotes,
} from "./installed-server.ts";

// A real public page, replayed from its recording.
const PAGE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";

export const test = base.extend<{
  extension: ExtensionHarness;
  journey: ReturnType<typeof journeyOf>;
  discovery: () => Promise<unknown>;
  serverNotes: () => Promise<string[]>;
}>({
  // oxlint-disable-next-line no-empty-pattern
  extension: async ({}, use) => {
    await use(new ExtensionHarness(installedServerNamespace()));
  },
  journey: async ({ extension }, use) => {
    await use(journeyOf(extension.namespace));
  },
  discovery: async ({ extension }, use) => {
    await use(async () => {
      const response = await fetch(
        `${extension.namespace.gatewayOrigin}/.well-known/mem?schemaVersion=2`,
      );
      if (!response.ok) throw new Error("Discovery failed: " + response.status);
      return response.json();
    });
  },
  serverNotes: async ({ extension, journey }, use) => {
    // The account does not exist yet when the first test starts.
    let notes: ReturnType<typeof openServerNotes> | undefined;
    await use(async () => {
      notes ??= openServerNotes(extension.namespace, journey);
      return (await notes)();
    });
  },
});

/** Opens the page of the journey with the notes sidebar of the extension. */
export async function openPageNotes(
  browser: Browser,
  extension: ExtensionHarness,
): Promise<ExtensionSidebarPageObject> {
  await extension.openWebsite(browser, PAGE_URL);
  await browser.keyboard.press("Alt+n");
  return new ExtensionSidebarPageObject(extension.inPage(browser));
}

/**
 * Opens the sidebar on a page that has the saved note. The ribbon shows the
 * note count only when the extension is ready, also after a cold restart. A
 * shortcut that is pressed before that is lost.
 */
export async function openSavedPageNotes(
  browser: Browser,
  extension: ExtensionHarness,
): Promise<ExtensionSidebarPageObject> {
  await extension.openWebsite(browser, PAGE_URL);
  const ribbon = await openRibbon(browser, extension);
  await ribbon.notesWithCount(1).tap();
  return new ExtensionSidebarPageObject(extension.inPage(browser));
}

// Registration unloads the extension. Chrome for Testing only loads it
// again on startup, so the setup browser must exit before the test starts.
export async function registerServer() {
  await promisify(execFile)(
    "pnpm",
    [
      "exec",
      "e2e",
      "run",
      "--config",
      "testing/e2e/self-hosted.config.ts",
      "register-server",
    ],
    {
      cwd: installedServerNamespace().repoRoot,
      env: {
        ...process.env,
        E2E_REGISTER_SERVER: "1",
        E2E_OUTPUT: ".artifacts/self-hosted-registration",
      },
      timeout: 150000,
    },
  );
}
