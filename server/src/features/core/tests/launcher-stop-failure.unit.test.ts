import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

const SUPERVISOR = path.resolve(
  __dirname,
  "../../../../launcher/supervisor.mjs",
);

async function loadSupervisor() {
  return (await import(/* @vite-ignore */ SUPERVISOR)) as {
    stopServices: (options: {
      config: Record<string, unknown>;
      registry: Map<string, Record<string, unknown>>;
      targets: string[];
      log: (line: string) => void;
    }) => Effect.Effect<void, unknown>;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps the record of a process that survives SIGKILL", async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(path.join(tmpdir(), "memex-launcher-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const record = path.join(home, "rest.json");
  await writeFile(record, JSON.stringify({ name: "rest", pid: 999_999 }));
  const { stopServices } = await loadSupervisor();
  // Every signal is accepted, and the process never ends.
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);

  await expect(
    Effect.runPromise(
      stopServices({
        config: { pidsDir: home },
        registry: new Map([
          ["rest", { name: "rest", dependsOn: [], stopWindowMs: 0 }],
        ]),
        targets: ["rest"],
        log: () => {},
      }),
    ),
  ).rejects.toThrow("still running after SIGKILL");

  expect(kill).toHaveBeenCalledWith(-999_999, "SIGKILL");
  expect(JSON.parse(await readFile(record, "utf8"))).toMatchObject({
    pid: 999_999,
  });
}, 20_000);
