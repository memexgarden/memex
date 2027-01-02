import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build, type Rollup } from "vite";
import {
  UI_CHUNK_SHEETS_KEY,
  type UiChunkRules,
} from "../../src/features/ui-theme/utils/chunk-sheets";
import { createChunkUtilitiesPlugins } from "./chunk-utilities";

const STYLES = "src/features/ui-theme/utils/shadow-root-styles.ts";
const FILES = {
  [STYLES]: "export const attachUiStylesToDocument = () => {};",
  "shared.js": `export const shared = "px-4 dark:flex";`,
  "entry.js": `import { shared } from "./shared.js"; import "./${STYLES}";
    globalThis.open = () => Promise.all([import("./notes.js"), import("./chat.js")]);
    console.log(shared, "gap-2");`,
  "notes.js": `import { shared } from "./shared.js";
    import { list } from "./list.js";
    console.log(shared, list, "p-2 px-4 delay-300 sm:p-4 shadow-sm animate-spin text-xl");`,
  "chat.js": `import { list } from "./list.js";
    console.log(list, "p-2 delay-300 duration-200 sm:gap-1 sm:p-4");`,
  "list.js": `export const list = "gap-2 mt-4 motion-safe:starting:opacity-0";`,
  "document.js": `import { attachUiStylesToDocument } from "./${STYLES}";
    attachUiStylesToDocument(document);`,
};

let folder: string;

beforeAll(async () => {
  // Vite names a module by its real path.
  folder = await realpath(await mkdtemp(join(tmpdir(), "memex-utilities-")));
  for (const [name, code] of Object.entries(FILES)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), code);
  }
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function buildEntry(entry: string) {
  const result = (await build({
    configFile: false,
    root: folder,
    logLevel: "silent",
    plugins: createChunkUtilitiesPlugins({ mode: "shadow-root", minify: true }),
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      rollupOptions: {
        input: join(folder, entry),
        output: {
          chunkFileNames: "[name].js",
          codeSplitting: {
            groups: ["shared", "list"].map((name) => ({
              name,
              test: new RegExp(`/${name}\\.js$`),
            })),
          },
        },
      },
    },
  })) as Rollup.RollupOutput;
  const chunks = new Map<string, UiChunkRules>();
  for (const output of result.output) {
    const code = output.type === "chunk" ? output.code : "";
    const start = code.lastIndexOf("(function(s)");
    if (output.type !== "chunk" || start === -1) continue;
    Reflect.deleteProperty(globalThis, Symbol.for(UI_CHUNK_SHEETS_KEY));
    new Function(code.slice(start))();
    const [sheet] = Reflect.get(globalThis, Symbol.for(UI_CHUNK_SHEETS_KEY));
    chunks.set(output.name, sheet);
  }
  Reflect.deleteProperty(globalThis, Symbol.for(UI_CHUNK_SHEETS_KEY));
  return chunks;
}

const readLines = (chunk: UiChunkRules | undefined) =>
  Object.values(chunk?.layers ?? {}).flatMap((lines) => lines.split("\n"));

/** The class name of each rule, without its place. */
const readSelectors = (chunk: UiChunkRules | undefined) =>
  readLines(chunk).map((line) => /\.((?:\\.|[\w-])+)/.exec(line)?.[1] ?? line);

it("gives each rule one place in the build, whatever chunk brings it", async () => {
  const chunks = await buildEntry("entry.js");
  const notes = chunks.get("notes");
  const chat = chunks.get("chat");
  expect(new Set([...chunks.values()].map(({ build }) => build)).size).toBe(1);

  const places = new Map<string, string>();
  for (const line of [...chunks.values()].flatMap(readLines)) {
    const [place] = line.split(" ", 1);
    expect(places.get(place) ?? line).toBe(line);
    places.set(place, line);
  }
  const placeOf = (selector: string) =>
    Number([...places].find(([, line]) => line.includes(` ${selector}{`))?.[0]);
  // The rule for one side wins, also when another chunk brings it earlier.
  expect(placeOf(".p-2")).toBeLessThan(placeOf(".px-4"));

  // One class can have more than one rule, and Tailwind joins them when they
  // are neighbours. Both chunks bring the same ones.
  const delays = (chunk: UiChunkRules | undefined) =>
    readLines(chunk).filter((line) => line.includes(".delay-300{"));
  expect(delays(chat).join()).toContain("transition-delay:.3s");
  expect(delays(chat).join()).toContain("animation-delay:.3s");
  expect(delays(chat)).toEqual(delays(notes));
});

it("leaves out what the chunks before it have brought", async () => {
  const chunks = await buildEntry("entry.js");

  expect(readSelectors(chunks.get("shared")).sort()).toEqual([
    "dark\\:flex",
    "px-4",
  ]);
  expect(readSelectors(chunks.get("entry"))).toEqual(["gap-2"]);
  expect(readSelectors(chunks.get("list")).sort()).toEqual([
    "motion-safe\\:starting\\:opacity-0",
    "mt-4",
  ]);
  const notes = readSelectors(chunks.get("notes"));
  expect(notes).toContain("p-2");
  expect(notes).not.toContain("px-4");
  expect(notes).not.toContain("gap-2");
  expect(notes).not.toContain("mt-4");
});

it("writes the rules in the form for shadow roots", async () => {
  const chunks = await buildEntry("entry.js");
  const notes = chunks.get("notes")!;

  expect(chunks.get("shared")?.layers.utilities).toContain(":host(.dark)");
  expect(notes.layers.theme).toMatch(/:host\{--text-xl:20px\}/);
  expect(notes.layers[""]).toMatch(/^\d+ @keyframes spin\{/);
  expect(notes.properties).toContain("--tw-shadow: 0 0 #0000;");
  expect(JSON.stringify(notes)).not.toContain("@property");
});

it("stops a build that would style a document with these rules", async () => {
  await expect(buildEntry("document.js")).rejects.toThrow(
    "document.js uses attachUiStylesToDocument",
  );
});
