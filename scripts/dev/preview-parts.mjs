import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { globSync, lstatSync } from "node:fs";
import path from "node:path";
import process from "node:process";

/** The backend always runs. These are the parts that a preview can leave out. */
export const PREVIEW_PARTS = ["web", "extension"];

// The manifest, the pages and the build of the extension are in no import.
const EXTENSION_FOLDERS = [
  "client/touchpoints/extension/",
  "client/build-config/extension/",
];
const TEST_FILE = /\.(test|spec|e2e)\.[cm]?tsx?$/;
const ASSETS = [
  ".css",
  ".gif",
  ".html",
  ".jpg",
  ".md",
  ".mp4",
  ".png",
  ".svg",
  ".txt",
  ".wasm",
  ".webp",
  ".woff2",
];

/** Reads the part names that a person or an agent gives to `memex:dev`. */
export function parsePreviewParts(args) {
  const names = args.filter((arg) => arg !== "--");
  const unknown = names.filter(
    (name) => name !== "all" && !PREVIEW_PARTS.includes(name),
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown preview part: ${unknown.join(", ")}. Use ${PREVIEW_PARTS.join(", ")} or all.`,
    );
  }
  return names.includes("all") ? [...PREVIEW_PARTS] : [...new Set(names)];
}

async function importedFiles(repoRoot, folder) {
  const entryPoints = globSync(`client/touchpoints/${folder}/**/*.{ts,tsx}`, {
    cwd: repoRoot,
    exclude: (file) =>
      TEST_FILE.test(file) || /(^|\/)(scripts$|test-|vite\.config)/.test(file),
  });
  const { metafile } = await build({
    absWorkingDir: repoRoot,
    entryPoints,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    // Without it each entry gets its own copy of all code, which takes seconds.
    splitting: true,
    outdir: "unused",
    packages: "external",
    // The extension build writes this file.
    external: ["virtual:*", "./generated-static-sync-token"],
    loader: Object.fromEntries(ASSETS.map((asset) => [asset, "empty"])),
    tsconfig: "client/tsconfig.json",
    logLevel: "silent",
  });
  // An import such as `standby.css?inline` keeps its query in the path.
  return new Set(
    Object.keys(metafile.inputs).map((file) => file.replace(/\?.*$/, "")),
  );
}

/**
 * A file that both apps use does not count: the web app shows its change
 * already, and the extension builds take about 5 GB of memory.
 */
export async function changesExtensionOnly(repoRoot, files) {
  const sources = files.filter((file) => !TEST_FILE.test(file));
  if (
    sources.some((file) =>
      EXTENSION_FOLDERS.some((folder) => file.startsWith(folder)),
    )
  ) {
    return true;
  }
  if (!sources.some((file) => /^(client|common)\//.test(file))) return false;
  const [extension, web] = await Promise.all([
    importedFiles(repoRoot, "extension"),
    importedFiles(repoRoot, "web"),
  ]);
  return sources.some((file) => extension.has(file) && !web.has(file));
}

function git(repoRoot, args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function changeBase(repoRoot) {
  for (const branch of ["origin/HEAD", "origin/main", "main"]) {
    try {
      return git(repoRoot, ["merge-base", "HEAD", branch]).trim();
    } catch {
      // This checkout does not have the branch.
    }
  }
  throw new Error("This checkout has no main branch to compare with.");
}

/** Files that differ from the main branch, with commits and new files. */
function changedFiles(repoRoot) {
  const base = changeBase(repoRoot);
  return [
    git(repoRoot, ["diff", "--name-only", "--no-renames", "-z", base]),
    git(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]
    .join("")
    .split("\0")
    .filter(Boolean);
}

/** Changes with each write, also of a file that is committed right after it. */
function sourceState(repoRoot) {
  return git(repoRoot, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ])
    .split("\0")
    .filter(Boolean)
    .map((file) => {
      const info = lstatSync(path.join(repoRoot, file), {
        throwIfNoEntry: false,
      });
      return `${file} ${info?.mtimeMs} ${info?.size}`;
    })
    .join("\n");
}

/** Without an answer the preview builds everything, so that no change is hidden. */
async function needsExtension(repoRoot) {
  try {
    return await changesExtensionOnly(repoRoot, changedFiles(repoRoot));
  } catch (error) {
    process.stderr.write(
      `[dev] Cannot tell whether the change needs the extension: ${error.message}\n`,
    );
    return true;
  }
}

/** Looks at the change now, and again at each `check` after an edit. */
export async function watchChange(repoRoot) {
  // Read first, so that an edit during the first look or the start counts.
  let state = sourceState(repoRoot);
  let isNeeded = await needsExtension(repoRoot);
  return {
    needsExtension: isNeeded,
    check: async () => {
      const current = sourceState(repoRoot);
      const isEdited = current !== state;
      state = current;
      // The extension stays on, so one yes is the last look at the imports.
      if (isEdited && !isNeeded) isNeeded = await needsExtension(repoRoot);
      return { isEdited, needsExtension: isNeeded };
    },
  };
}
