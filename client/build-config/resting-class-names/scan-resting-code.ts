import { resolve } from "path";
import { build, type Plugin } from "esbuild";
import { parseAst } from "vite";
import { clientDir } from "../paths";
import { isTailwindName } from "./read-class-conflicts";

/** What `content-script.js` loads into a tab that nobody uses yet. */
export const RESTING_ENTRIES = [
  "content-script-site-buttons.ts",
  "content-script-site-shell.tsx",
  "content-script-toolbar.ts",
  "content-script-pdf-prompt.tsx",
].map((file) => resolve(clientDir, "touchpoints/extension", file));

/**
 * What the code at rest loads only when somebody uses Memex. It brings its own
 * class names, and the tab may then make the tables. Each other lazy import
 * counts as shown at rest, so a new part of the shell needs no entry here.
 */
const LATE_IMPORTS: { importer: string; source?: string }[] = [
  { importer: "core/live/ui/lazy-ui-modules.ts" },
  { importer: "in-page-ui/ui/preload-sidebar.ts" },
  {
    importer: "in-page-ui/ui/site-shell/site-shell-root.tsx",
    source: "../save-notification",
  },
  {
    importer: "in-page-ui/ui/site-shell/site-shell-root.tsx",
    source: "@/features/core/ui/components/responsive-toast-provider",
  },
  {
    importer:
      "media-transcription/ui/video-action-menu/lazy-video-action-menu.tsx",
    source: "./index",
  },
  {
    importer: "in-page-ui/ui/youtube-injections/youtube-lazy-parts.ts",
    source: "./youtube-toolbar-menu-popup",
  },
  // Only the phone layout, which the extension does not show.
  {
    importer: "in-page-ui/ui/youtube-injections/youtube-lazy-parts.ts",
    source: "./youtube-playback-speed-slider",
  },
  {
    importer: "in-page-ui/ui/youtube-injections/youtube-lazy-parts.ts",
    source: "@/features/mobile-bottom-sheet/ui/lazy",
  },
];

const ASSET = /^virtual:|\?|\.(css|md|png|svg|woff2)$/;

function createRestingCodePlugin(late: Set<object>): Plugin {
  return {
    name: "memex-resting-code",
    setup({ onResolve }) {
      onResolve({ filter: /.*/ }, ({ importer, kind, path }) => {
        if (ASSET.test(path)) return { external: true, path };
        if (kind !== "dynamic-import") return undefined;
        const found = LATE_IMPORTS.find(
          (each) =>
            importer.endsWith(`/src/features/${each.importer}`) &&
            (each.source === undefined || each.source === path),
        );
        if (!found) return undefined;
        late.add(found);
        return { external: true, path };
      });
    },
  };
}

interface Node {
  type: string;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "type" in value;

const readCallee = (node: Node) => {
  const callee = node.type === "CallExpression" ? node.callee : undefined;
  return isNode(callee) && typeof callee.name === "string" ? callee.name : "";
};

const isClassNameProperty = (node: Node) =>
  node.type === "Property" &&
  isNode(node.key) &&
  (node.key.name ?? node.key.value) === "className";

/** An element of the page takes its class names as they are, without `cn`. */
const isPageElement = (node: Node) => {
  const type = (node.arguments as Node[] | undefined)?.[0];
  return (
    /^jsxs?\d*$/.test(readCallee(node)) &&
    type?.type === "Literal" &&
    typeof type.value === "string"
  );
};

/** The names that can come to `cn` from this code. */
function readClassNames(code: string): Set<string> {
  const names = new Set<string>();
  const add = (text: unknown, isClassList: boolean) => {
    if (typeof text !== "string") return;
    for (const name of text.split(/\s+/)) {
      // A constant can hold class names, and other text is no Tailwind name.
      if (name && (isClassList || isTailwindName(name))) names.add(name);
    }
  };
  const visit = (
    value: unknown,
    place: "code" | "classes" | "page",
    isInPageElement = false,
  ): void => {
    if (Array.isArray(value)) {
      for (const each of value) visit(each, place, isInPageElement);
      return;
    }
    if (!isNode(value)) return;
    if (place !== "page") {
      if (value.type === "Literal") add(value.value, place === "classes");
      if (value.type === "TemplateElement") {
        add((value.value as { cooked?: string }).cooked, place === "classes");
      }
    }
    let inner = place;
    if (/^(cn|cva)\d*$/.test(readCallee(value))) inner = "classes";
    else if (isClassNameProperty(value)) {
      inner = isInPageElement ? "page" : "classes";
    }
    if (isPageElement(value)) {
      const [, props] = value.arguments as Node[];
      visit(isNode(props) ? props.properties : props, inner, true);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === "key" && value.type === "Property") continue;
      visit(child, inner);
    }
  };
  visit(parseAst(code).body, "code");
  return names;
}

export interface RestingCode {
  classNames: Set<string>;
  /** The files, relative to `client`. */
  files: string[];
}

/** Reads the code that a tab at rest loads, as the bundler sees it. */
export async function scanRestingCode(): Promise<RestingCode> {
  const late = new Set<object>();
  const { metafile, outputFiles } = await build({
    absWorkingDir: clientDir,
    bundle: true,
    format: "esm",
    jsx: "automatic",
    logLevel: "silent",
    metafile: true,
    outdir: "out",
    packages: "external",
    platform: "browser",
    plugins: [createRestingCodePlugin(late)],
    stdin: {
      contents: RESTING_ENTRIES.map(
        (file, index) =>
          `export * as entry${index} from ${JSON.stringify(file)};`,
      ).join("\n"),
      resolveDir: clientDir,
    },
    write: false,
  });
  const unused = LATE_IMPORTS.filter((each) => !late.has(each));
  if (unused.length > 0) {
    throw new Error(
      `No code at rest has these late imports. Update LATE_IMPORTS: ${JSON.stringify(unused)}`,
    );
  }
  return {
    classNames: new Set(
      outputFiles.flatMap(({ text }) => [...readClassNames(text)]),
    ),
    files: Object.keys(metafile.inputs),
  };
}
