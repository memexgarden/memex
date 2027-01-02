import path from "node:path";
import { expect, it } from "vitest";
import {
  CLIENT,
  readModuleGraph,
} from "@/features/core/tests/test-module-graph";

const ENTRY = path.join(
  CLIENT,
  "touchpoints/extension/content-script-site-shell.tsx",
);

/** The full in-page UI. It loads only when somebody uses it. */
const FULL_RUNTIME = [
  "global-ui-state/ui/base-global-ui-logic.ts",
  "global-ui-state/ui/content-script-global-ui-logic.ts",
  "global-ui-state/ui/global-ui-parts.ts",
  "app-runtime/ui/create-global-ui-plugin-factories.ts",
  "core/live/services/content-script/ui-services.ts",
  "in-page-ui/ui/root.tsx",
  "in-page-ui/ui/sidebar/",
  "in-page-ui/ui/highlighting-tooltip/",
  "in-page-ui/ui/lazy-highlighting-tooltip/",
  "in-page-ui/ui/lazy-sidebar-shell/index.tsx",
  "in-page-ui/ui/lazy-sidebar-shell/lazy-sidebar-shell-logic.ts",
  "in-page-ui/ui/lazy-sidebar-shell/load-full-sidebar.ts",
];

/** Code that a tab needs only after a use, or never. */
const LATE_CODE = [
  "zod",
  "features/content-extraction/services/content-extraction-service.ts",
  "features/self-hosting/services/admin-update-service.ts",
  "features/core/ui/components/responsive-toast-provider/index.tsx",
  "features/core/ui/coss/toast.tsx",
  "features/core/ui/coss/tooltip.tsx",
  "features/video/services/video-service.ts",
];

const readStaticImports = async (entry: string) =>
  (await readModuleGraph(entry)).readStaticImports(entry);

const findFullRuntime = (files: Set<string>) =>
  [...files].filter((file) =>
    FULL_RUNTIME.some((part) => file.includes(`src/features/${part}`)),
  );

const findLateCode = (files: Set<string>) =>
  LATE_CODE.filter((part) =>
    [...files].some((file) => file === part || file.endsWith(`/${part}`)),
  );

it("starts without the code of the full in-page UI", async () => {
  const files = await readStaticImports(ENTRY);
  expect(files.size).toBeGreaterThan(100);
  expect(findFullRuntime(files)).toEqual([]);
  expect(findLateCode(files)).toEqual([]);
});

it("sees that code in the entry of the full in-page UI", async () => {
  const files = await readStaticImports(
    path.join(path.dirname(ENTRY), "content-script-ui.tsx"),
  );
  expect(findFullRuntime(files)).toContain(
    "src/features/global-ui-state/ui/base-global-ui-logic.ts",
  );
  // The search of the test above can find each of these.
  expect(findLateCode(files)).toEqual(
    expect.arrayContaining([
      "features/content-extraction/services/content-extraction-service.ts",
      "features/core/ui/coss/toast.tsx",
    ]),
  );
});
