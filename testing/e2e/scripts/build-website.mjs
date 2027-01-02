// Builds the pages of memex.garden for the scenarios of hosted Memex. The build
// of a self-hosted server has none, so they get a folder of their own in it.
// `fixtures-hosted.ts` shows the page at its real address.

import { spawnSync } from "node:child_process";
import { readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  buildEntryLinks,
  readWebsiteEntryAssets,
} from "../../../scripts/build-tools/app-shell-manifest.mjs";

// `build:test-website` puts it in the addresses of the files.
const FOLDER = "/website";

const webOutDir = process.env.MEMEX_WEB_OUT_DIR;
if (!webOutDir) throw new Error("Set MEMEX_WEB_OUT_DIR to the web build.");
const outDir = path.join(path.resolve(webOutDir), FOLDER);

const { status } = spawnSync(
  "pnpm",
  ["--filter", "client", "run", "build:test-website"],
  { stdio: "inherit", env: { ...process.env, MEMEX_WEB_OUT_DIR: outDir } },
);
if (status !== 0) throw new Error("The website build failed.");

const entry = await readWebsiteEntryAssets(outDir, "marketing", "manifest");
const withFolder = (url) => `${FOLDER}${url}`;
const links = buildEntryLinks({
  modulePreloads: entry.modulePreloads.map(withFolder),
  styles: entry.styles.map(withFolder),
});
// The web build beside it already has the public files.
for (const name of await readdir(outDir))
  if (name !== "assets")
    await rm(path.join(outDir, name), { recursive: true, force: true });
await writeFile(
  path.join(outDir, "page.html"),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Memex</title>
    <script src="/runtime-config.js"></script>
    ${links.join("\n    ")}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${withFolder(entry.entryUrl)}"></script>
  </body>
</html>
`,
);
