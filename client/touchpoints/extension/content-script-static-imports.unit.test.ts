import path from "node:path";
import { expect, it } from "vitest";
import {
  CLIENT,
  readModuleGraph,
} from "@/features/core/tests/test-module-graph";

const ENTRY = path.join(CLIENT, "touchpoints/extension/content-script.tsx");

it("loads no package into every tab", async () => {
  const { readStaticImports } = await readModuleGraph(ENTRY);
  const packages = [...readStaticImports(ENTRY)].filter(
    (file) => !/^(?:src|touchpoints|\.\.\/common)\//.test(file),
  );
  expect(packages).toEqual([]);
});
