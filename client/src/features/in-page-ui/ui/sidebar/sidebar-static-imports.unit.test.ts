import path from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const CLIENT = path.resolve(import.meta.dirname, "../../../../..");

/** The views of the sidebar. Each one loads with the button that opens it. */
const VIEWS = [
  "ai-chat/ui/index.tsx",
  "dashboard/ui/routes/dashboard-ai-chat-route.tsx",
  "dashboard/ui/routes/dashboard-notes-route.tsx",
  "dashboard/ui/routes/dashboard-transcript-route.tsx",
  "editor/ui/index.tsx",
  "help/ui/memex-menu-overlay.tsx",
  "notes-list/ui/index.tsx",
  "reader-sidebar/ui/index.tsx",
  "search/ui/result-cards/index.tsx",
  "search/ui/search-container/index.tsx",
  "settings/ui/index.tsx",
  "tag-picker/ui/index.tsx",
].map((file) => `src/features/${file}`);

/** The files that load with a module, and all that it can load later. */
async function readImports(entry: string) {
  const { metafile } = await build({
    absWorkingDir: CLIENT,
    bundle: true,
    entryPoints: [entry],
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    metafile: true,
    outdir: "out",
    packages: "external",
    platform: "browser",
    plugins: [
      {
        name: "no-assets",
        setup({ onResolve }) {
          onResolve(
            { filter: /^virtual:|\?|\.(css|md|png|svg|woff2)$/ },
            ({ path: source }) => ({ external: true, path: source }),
          );
        },
      },
    ],
    splitting: true,
    write: false,
  });
  const files = new Set([entry]);
  for (const file of files) {
    for (const { external, kind, path: next } of metafile.inputs[file]
      .imports) {
      if (kind === "import-statement" && !external) files.add(next);
    }
  }
  return { withModule: files, later: Object.keys(metafile.inputs) };
}

it.each([
  "src/features/in-page-ui/ui/sidebar/index.tsx",
  "src/features/dashboard/ui/index.tsx",
])("%s loads without the code of a view", async (entry) => {
  const { withModule, later } = await readImports(entry);
  expect(withModule.size).toBeGreaterThan(100);
  expect(VIEWS.filter((view) => withModule.has(view))).toEqual([]);
  // A view that moves to another file must move in the list too.
  expect(later).toEqual(expect.arrayContaining(VIEWS));
});
