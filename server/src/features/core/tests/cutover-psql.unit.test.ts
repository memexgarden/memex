import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { psql } from "../../../../scripts/database/cutover/copy.mjs";

afterEach(() => vi.unstubAllEnvs());

it("keeps the database password out of the arguments of psql", async () => {
  // Any login of the machine can read the arguments of a process.
  const bin = await mkdtemp(path.join(tmpdir(), "memex-cutover-"));
  try {
    const fakePsql = path.join(bin, "psql");
    await writeFile(
      fakePsql,
      '#!/bin/sh\nprintf \'%s\\n\' "$PGPASSWORD" "$@"\n',
    );
    await chmod(fakePsql, 0o755);
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);

    const { child, done } = psql(
      "postgresql://owner:p%40ss%2Fword@db.internal:5433/memex?sslmode=require",
      ["-c", "select 1"],
    );
    const output = await text(child.stdout);
    await done;

    const [password, ...args] = output.trimEnd().split("\n");
    expect(password).toBe("p@ss/word");
    expect(args).toEqual([
      "--dbname",
      "postgresql://owner@db.internal:5433/memex?sslmode=require",
      "-qXAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "select 1",
    ]);
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});
