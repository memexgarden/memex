import path from "node:path";
import { build, type Metafile } from "esbuild";
import { beforeAll, expect, it } from "vitest";

const CLIENT = path.resolve(import.meta.dirname, "../../../../..");

const DRAG = "@dnd-kit/";
const EDITOR = "@tiptap/";
const MARKDOWN_PARSER = "marked";
const PROSEMIRROR = "prosemirror-";
const RECORDER = "src/features/voice-input/ui/editor-voice-input/";
const SHARE_NAME_DIALOG =
  "src/features/app-runtime/ui/share-display-name-gate/";
const TAG_PICKER = "src/features/tag-picker/ui/index.tsx";

/** What must not load with a surface, because it loads from its own button or data. */
const LATE_PARTS: Record<string, string[]> = {
  "notes-list/ui/index.tsx": [
    DRAG,
    EDITOR,
    MARKDOWN_PARSER,
    PROSEMIRROR,
    RECORDER,
    SHARE_NAME_DIALOG,
    TAG_PICKER,
  ],
  "in-page-ui/ui/sidebar/index.tsx": [DRAG, EDITOR, MARKDOWN_PARSER],
  "search/ui/search-container/index.tsx": [
    EDITOR,
    MARKDOWN_PARSER,
    PROSEMIRROR,
    TAG_PICKER,
  ],
  "search/ui/result-cards/index.tsx": [
    EDITOR,
    MARKDOWN_PARSER,
    PROSEMIRROR,
    RECORDER,
    TAG_PICKER,
  ],
  "editor/ui/index.tsx": [MARKDOWN_PARSER],
  "editor/ui/static-content.tsx": [MARKDOWN_PARSER],
  "voice-input/ui/voice-input-controls.tsx": [MARKDOWN_PARSER, RECORDER],
};
/** The modules that hold those parts, to show that the search can find each one. */
const PART_OWNERS: Record<string, string> = {
  [DRAG]: "in-page-ui/ui/sidebar/floating-sidebar-drag.tsx",
  [EDITOR]: "editor/ui/index.tsx",
  [MARKDOWN_PARSER]: "ai-chat/utils/editor-copy/serialization.ts",
  [PROSEMIRROR]: "editor/ui/index.tsx",
  [RECORDER]: "voice-input/ui/editor-voice-input/index.tsx",
  [SHARE_NAME_DIALOG]: "app-runtime/ui/share-display-name-gate/index.tsx",
  [TAG_PICKER]: "tag-picker/ui/index.tsx",
};

let inputs: Metafile["inputs"];

beforeAll(async () => {
  const modules = [...Object.keys(LATE_PARTS), ...Object.values(PART_OWNERS)];
  const { metafile } = await build({
    absWorkingDir: CLIENT,
    bundle: true,
    entryPoints: [...new Set(modules)].map((file) => `src/features/${file}`),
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
  inputs = metafile.inputs;
}, 60_000);

/** The late parts that load with a module, without what it loads later. */
function findParts(module: string, parts: string[]): string[] {
  const files = new Set([`src/features/${module}`]);
  for (const file of files) {
    for (const { kind, path: next } of inputs[file]?.imports ?? []) {
      if (kind === "import-statement") files.add(next);
    }
  }
  return parts.filter((part) =>
    [...files].some((file) =>
      part === MARKDOWN_PARSER ? file === part : file.startsWith(part),
    ),
  );
}

it.each(Object.entries(LATE_PARTS))(
  "%s loads without the parts behind its buttons and data",
  (module, parts) => {
    expect(findParts(module, parts)).toEqual([]);
  },
);

it.each(Object.entries(PART_OWNERS))("finds %s in %s", (part, module) => {
  expect(findParts(module, [part])).toEqual([part]);
});
