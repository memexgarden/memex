import { resolve } from "path";
import { twMerge } from "tailwind-merge";
import { build, type Rolldown } from "vite";
import { beforeAll, expect, it, vi } from "vitest";
import { clientDir } from "../paths";
import {
  createKnownClassMerge,
  type KnownClassNames,
} from "../resting-class-names/known-class-merge";
import { readClassConflicts } from "../resting-class-names/read-class-conflicts";
import {
  RESTING_ENTRIES,
  type RestingCode,
  scanRestingCode,
} from "../resting-class-names/scan-resting-code";
import { createExtensionViteConfig } from "../../touchpoints/extension/vite.config";
import {
  addMergedClassNames,
  createMergedClassNamesPlugin,
} from "./merged-class-names";

let code: RestingCode;
let known: KnownClassNames;

beforeAll(async () => {
  code = await scanRestingCode();
  known = readClassConflicts(code.classNames);
});

const refuse = (names: string): string => {
  throw new Error(`Unknown class names: ${names}`);
};

/** The same "random" numbers in each run. */
function createRandom(seed = 1) {
  let state = seed;
  return (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
}

it("gives the result of the real merge for every mix of the names", () => {
  const names = [...code.classNames];
  const random = createRandom();
  const merge = createKnownClassMerge(known, refuse);
  for (let round = 0; round < 4000; round += 1) {
    const list = Array.from(
      { length: 1 + random(60) },
      () => names[random(names.length)] + " ".repeat(1 + random(2)),
    ).join("");
    expect(merge(list)).toBe(twMerge(list));
  }
  for (const names of ["", " ", " flex\n block "]) {
    expect(merge(names)).toBe(twMerge(names));
  }
});

it("compares every pair of names that the real merge can compare", () => {
  const removes = new Map(
    known.groups
      .split("\n")
      .map((names, group) => [
        group,
        [group, ...(known.removes[group] ?? [])].flatMap((each) =>
          known.groups.split("\n")[each].split(" "),
        ),
      ]),
  );
  known.groups.split("\n").forEach((group, index) => {
    const [later] = group.split(" ");
    const removed = [...code.classNames].filter(
      (earlier) => twMerge(`${earlier} ${later}`) === later,
    );
    expect(new Set(removes.get(index))).toEqual(new Set(removed));
  });
});

it("leaves all work to the real merge after the first unknown name", () => {
  const real = vi.fn(twMerge);
  const merge = createKnownClassMerge(
    readClassConflicts(new Set(["px-1", "px-2.5"])),
    real,
  );
  expect(merge("px-1 px-2.5")).toBe("px-2.5");
  expect(real).not.toHaveBeenCalled();
  expect(merge("px-1 px-[17px]")).toBe("px-[17px]");
  expect(merge("px-1 px-2.5")).toBe("px-2.5");
  expect(real).toHaveBeenCalledTimes(2);
});

it("reads each entry that the extension builds beside the full in-page UI", async () => {
  const config = await createExtensionViteConfig({
    mode: "production",
    command: "build",
    target: "content-script-ui",
  });
  const { "content-script-ui": fullUi, ...resting } = config.build!
    .rollupOptions!.input as Record<string, string>;
  expect(fullUi).toBeTruthy();
  expect(new Set(Object.values(resting))).toEqual(new Set(RESTING_ENTRIES));
});

it("stays small, because each tab with a Memex button loads it", () => {
  // A late import that became part of the code at rest makes it much larger.
  expect(JSON.stringify(known).length).toBeLessThan(20_000);
});

it("puts the names into the build", async () => {
  const result = await build({
    configFile: false,
    logLevel: "error",
    plugins: [createMergedClassNamesPlugin()],
    build: {
      write: false,
      lib: {
        entry: resolve(clientDir, "src/features/core/ui/coss/lib/utils.ts"),
        formats: ["es"],
      },
    },
  });
  const [{ output }] = result as Rolldown.RolldownOutput[];
  const { cn } = (await import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`
  )) as typeof import("@/features/core/ui/coss/lib/utils");
  expect(output[0].code).toContain("group/timed-action");
  expect(cn("px-1", ["px-2.5", { flex: true }])).toBe("px-2.5 flex");
  expect(cn("px-1 px-[17px]")).toBe("px-[17px]");
});

it("stops the build when `cn` changed", () => {
  expect(() => addMergedClassNames("export const cn = clsx;", known)).toThrow(
    "has no twMerge(clsx(inputs))",
  );
});
