import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { replaceInstallDir } from "../../../../launcher/installer.mjs";

async function createInstall() {
  const root = await mkdtemp(path.join(tmpdir(), "memex-install-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dirs = {
    stagingDir: path.join(root, "staging"),
    installDir: path.join(root, "programs", "caddy"),
    previousDir: path.join(root, "previous"),
  };
  const add = async (dir: string, content: string) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "caddy"), content);
  };
  return {
    dirs,
    add,
    installed: () => readFile(path.join(dirs.installDir, "caddy"), "utf8"),
  };
}

it("keeps the installed program when its replacement fails", async () => {
  const { dirs, add, installed } = await createInstall();
  await add(dirs.installDir, "old");

  await expect(Effect.runPromise(replaceInstallDir(dirs))).rejects.toThrow();
  expect(await installed()).toBe("old");

  await add(dirs.stagingDir, "new");
  await Effect.runPromise(replaceInstallDir(dirs));
  expect(await installed()).toBe("new");
});
