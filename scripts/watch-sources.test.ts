import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { watchSources } from "./dev/watch-sources.mjs";

test(
  "a build output does not start the build again",
  {
    timeout: 20_000,
  },
  async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "watch-sources-"));
    // The checkout itself can be in a folder with the name of the output.
    const root = join(folder, "compiled", "checkout");
    const compiled = join(root, "_shared", "compiled", "search");
    mkdirSync(compiled, { recursive: true });
    writeFileSync(join(compiled, "index.mjs"), "1");
    writeFileSync(join(root, "source.ts"), "1");
    const watcher = watchSources([root]);
    t.after(async () => {
      await watcher.close();
      rmSync(folder, { recursive: true, force: true });
    });
    await once(watcher, "ready");

    const seen: string[] = [];
    const sourceSeen = new Promise<void>((resolve) => {
      watcher.on("all", (_event: string, file: string) => {
        seen.push(basename(file));
        if (basename(file) === "source.ts") resolve();
      });
    });
    // The output comes first, so its event would arrive before the source.
    writeFileSync(join(compiled, "index.mjs"), "22");
    writeFileSync(join(compiled, "new.mjs"), "22");
    await new Promise((resolve) => setTimeout(resolve, 500));
    writeFileSync(join(root, "source.ts"), "22");
    await sourceSeen;

    assert.deepEqual([...new Set(seen)], ["source.ts"]);
  },
);
