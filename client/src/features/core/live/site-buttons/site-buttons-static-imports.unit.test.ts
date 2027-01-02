import path from "node:path";
import { expect, it } from "vitest";
import {
  CLIENT,
  readModuleGraph,
} from "@/features/core/tests/test-module-graph";

const ENTRY = path.join(
  CLIENT,
  "touchpoints/extension/content-script-site-buttons.ts",
);

/**
 * Parts of the app, which load when the person uses Memex. The paths of the
 * icon files in `icons/utils/constants.ts` are only text.
 */
const APP =
  /\.tsx$|\/(?:ui-theme|settings|icons(?!\/utils\/constants\.ts))\/|\/core\/(?:logic|live\/services|ui)\/|\/web-extension-rpc\/utils\/(?:web-extension-rpc\.ts|transports\/)/;

/** The text of one icon, for a page without `chrome.runtime.getURL`. */
const isIconText = (file: string) => file.endsWith(".svg?raw");

const findPackages = (files: Set<string>) =>
  [...files].filter(
    (file) =>
      !isIconText(file) && !/^(?:src|touchpoints|\.\.\/common)\//.test(file),
  );

const findApp = (files: Set<string>) =>
  [...files].filter((file) => !isIconText(file) && APP.test(file));

it("loads only plain DOM code into a tab that nobody uses yet", async () => {
  const { readLazyImports, readStaticImports } = await readModuleGraph(ENTRY);
  const sites = readLazyImports(ENTRY);
  expect(sites).toContain("src/features/arxiv/ui/arxiv-buttons.ts");
  for (const file of [ENTRY, ...sites]) {
    const files = readStaticImports(file);
    expect(findPackages(files)).toEqual([]);
    expect(findApp(files)).toEqual([]);
    // Its own lazy imports would load without a use of Memex.
    if (file !== ENTRY) {
      const modules = [...files].filter((each) => !isIconText(each));
      expect(modules.flatMap(readLazyImports)).toEqual([]);
    }
  }
});

it("sees that code in the Logic of a site", async () => {
  const logic = path.join(
    CLIENT,
    "src/features/arxiv/ui/arxiv-content-script-logic.ts",
  );
  const files = (await readModuleGraph(logic)).readStaticImports(logic);
  expect(findPackages(files)).toContain("effect");
  expect(findApp(files)).toContain(
    "src/features/core/logic/keyed-saves-plugin.ts",
  );
});
