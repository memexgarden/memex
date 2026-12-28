import { twMerge } from "tailwind-merge";
import { expect, it } from "vitest";
import {
  addMergedClassNames,
  readToolbarClassNames,
} from "./merged-class-names";

it("keeps the result of the real merge for every look of the toolbar", async () => {
  const names = await readToolbarClassNames();
  const entries = Object.entries(names);
  expect(entries).not.toHaveLength(0);
  for (const [input, merged] of entries) expect(merged).toBe(twMerge(input));
  // The small button overrides classes of the base button.
  const button = entries.find(([input]) => input.includes("cursor-pointer"));
  expect(button?.[0].split(" ").length).toBeGreaterThan(
    button![1].split(" ").length,
  );
}, 60_000);

it("stops the build when `cn` changed", () => {
  expect(() => addMergedClassNames("export const cn = clsx;", {})).toThrow(
    "has no twMerge(clsx(inputs))",
  );
});
