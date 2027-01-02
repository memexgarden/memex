import path from "node:path";
import { build, type Metafile } from "esbuild";
import { beforeAll, expect, it } from "vitest";

const CLIENT = path.resolve(import.meta.dirname, "../../../../..");
const ENTRIES = [
  "touchpoints/extension/content-script.tsx",
  "touchpoints/extension/content-script-pdf-prompt.tsx",
  "touchpoints/extension/content-script-site-buttons.ts",
  "touchpoints/extension/content-script-site-shell.tsx",
  "touchpoints/extension/content-script-toolbar.ts",
  "touchpoints/extension/content-script-ui.tsx",
];
const COMMON = "../common/src/features";

/** What a tab of a web page may load with zod, and only for its use. */
const LAZY_ZOD = [
  // A page agent lists or calls the tools of the dashboard.
  `${COMMON}/core/utils/agent-actions/agent-action-compiler.ts`,
  `${COMMON}/core/utils/agent-actions/agent-action-mcp-tools.ts`,
  `${COMMON}/core/utils/agent-actions/agent-action-tree.ts`,
  // The sign-in page of a server connects the extension.
  `${COMMON}/self-hosting/utils/pairing.ts`,
  // A Memex page sends a command to the extension.
  `${COMMON}/web-extension-api/utils/command-bridge-schemas.ts`,
  // The stored servers are missing or have an old format.
  "src/features/self-hosting/utils/extension/backend-profiles.ts",
];

let inputs: Metafile["inputs"];

beforeAll(async () => {
  const { metafile } = await build({
    absWorkingDir: CLIENT,
    bundle: true,
    entryPoints: ENTRIES,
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
            { filter: /^virtual:|\?|\.(css|jpg|md|png|svg|woff2)$/ },
            ({ path: source }) => ({ external: true, path: source }),
          );
        },
      },
    ],
    splitting: true,
    write: false,
  });
  inputs = metafile.inputs;
}, 60_000);

function readImports(
  file: string,
  kind: "import-statement" | "dynamic-import",
) {
  return inputs[file].imports.filter((entry) => entry.kind === kind);
}

/** The files that load together with a file. */
function readStaticFiles(entry: string): Set<string> {
  const files = new Set([entry]);
  for (const file of files) {
    for (const { external, path: next } of readImports(
      file,
      "import-statement",
    )) {
      if (!external) files.add(next);
    }
  }
  return files;
}

const findZodImporters = (entry: string) =>
  [...readStaticFiles(entry)].filter((file) =>
    readImports(file, "import-statement").some(
      ({ external, path: source }) => external && /^zod(\/|$)/.test(source),
    ),
  );

/** Every module that the entries load later, directly or through another. */
function readLazyModules(): string[] {
  const seen = new Set(ENTRIES);
  for (const root of seen) {
    for (const file of readStaticFiles(root)) {
      for (const { external, path: next } of readImports(
        file,
        "dynamic-import",
      )) {
        if (!external) seen.add(next);
      }
    }
  }
  return [...seen].filter((file) => !ENTRIES.includes(file));
}

it.each(ENTRIES)("starts %s without zod", (entry) => {
  expect(findZodImporters(entry)).toEqual([]);
});

it("loads zod only for the uses that need it", () => {
  const lazyModules = readLazyModules();
  expect(lazyModules).toContain("src/features/in-page-ui/ui/sidebar/index.tsx");
  expect(
    lazyModules.filter((file) => findZodImporters(file).length > 0).toSorted(),
  ).toEqual(LAZY_ZOD);
});
