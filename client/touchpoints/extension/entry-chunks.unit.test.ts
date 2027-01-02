import { build, type Rollup } from "vite";
import { expect, it } from "vitest";
import { createEntryChunks } from "./entry-chunks";

/** Each file imports the next ones. "~" marks a lazy import. */
const FILES: Record<string, string[]> = {
  "/toolbar.js": ["/react.js", "/toolbar-and-shell.js"],
  "/pdf.js": ["/react.js", "/pdf-and-shell.js"],
  "/shell.js": [
    "/react.js",
    "/toolbar-and-shell.js",
    "/pdf-and-shell.js",
    "/link.js",
    "~/site-logic.js",
  ],
  "/buttons.js": ["/all.js", "~/site.js", "~/other-site.js"],
  "/site.js": ["/link.js", "/all.js"],
  "/other-site.js": [],
  "/site-logic.js": ["/site.js", "/react.js"],
  "/full.js": ["/shell.js", "/full-only.js", "~/site-logic.js"],
  "/react.js": ["/all.js"],
  "/toolbar-and-shell.js": [],
  "/pdf-and-shell.js": ["/all.js"],
  "/link.js": [],
  "/all.js": [],
  "/full-only.js": [],
};

it("gives each entry only the code that it needs", async () => {
  const entries = {
    toolbar: "/toolbar.js",
    pdf: "/pdf.js",
    shell: "/shell.js",
    buttons: "/buttons.js",
  };
  const { groups, plugin } = createEntryChunks({
    entries,
    siteButtonsEntry: "/buttons.js",
  });
  const result = (await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "files",
        enforce: "pre",
        resolveId: (id) => (id in FILES ? id : null),
        load: (id) =>
          id in FILES
            ? [
                ...FILES[id].map((next) =>
                  next.startsWith("~")
                    ? `globalThis.load = () => import("${next.slice(1)}");`
                    : `import "${next}";`,
                ),
                `globalThis["${id}"] = 1; export const name = "${id}";`,
              ].join("\n")
            : null,
      },
      plugin,
    ],
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      rollupOptions: {
        input: { ...entries, full: "/full.js" },
        preserveEntrySignatures: "exports-only",
        output: { codeSplitting: { groups } },
      },
    },
  })) as Rollup.RollupOutput;
  const chunks = result.output.filter((file) => file.type === "chunk");
  /** The files that the browser runs for this one, without lazy imports. */
  const readLoaded = (file: string) => {
    const start = chunks.find(({ facadeModuleId }) => facadeModuleId === file)!;
    const loaded = new Set([start.fileName]);
    for (const name of loaded) {
      const chunk = chunks.find(({ fileName }) => fileName === name);
      for (const next of chunk?.imports ?? []) loaded.add(next);
    }
    return chunks
      .filter(({ fileName }) => loaded.has(fileName))
      .flatMap(({ modules }) => Object.keys(modules))
      .filter((id) => id in FILES)
      .toSorted();
  };
  const readNeeded = (file: string) => {
    const needed = new Set([file]);
    for (const id of needed) {
      for (const next of FILES[id]) if (next.startsWith("/")) needed.add(next);
    }
    return [...needed].toSorted();
  };
  for (const file of [
    ...Object.values(entries),
    "/site.js",
    "/other-site.js",
  ]) {
    expect(readLoaded(file)).toEqual(readNeeded(file));
  }
});
