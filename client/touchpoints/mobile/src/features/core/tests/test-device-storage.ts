import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFinished } from "vitest";

/**
 * Key-value storage in a SQLite file, as Android keeps it. A second connection
 * can lock the file, and then the reads and writes of the app really fail.
 */
export function openDeviceStorage() {
  const directory = mkdtempSync(join(tmpdir(), "memex-device-storage-"));
  const file = join(directory, "storage.db");
  const app = new DatabaseSync(file);
  app.exec("create table items (key text primary key, value text not null)");
  const other = new DatabaseSync(file);
  onTestFinished(() => {
    app.close();
    other.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let disk: Promise<void> = Promise.resolve();

  return {
    asyncStorage: {
      getItem: async (key: string) => {
        await disk;
        const row = app
          .prepare("select value from items where key = ?")
          .get(key);
        return (row?.value as string | undefined) ?? null;
      },
      setItem: async (key: string, value: string) => {
        app
          .prepare("insert or replace into items (key, value) values (?, ?)")
          .run(key, value);
      },
      removeItem: async (key: string) => {
        app.prepare("delete from items where key = ?").run(key);
      },
    },
    /** The rows in the file, as a connection outside the app reads them. */
    readItems: () => other.prepare("select key, value from items").all(),
    lock: () => other.exec("begin exclusive"),
    unlock: () => other.exec("rollback"),
    /** Reads wait for a slow disk until the returned function runs. */
    holdReads: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      disk = promise;
      return resolve;
    },
  };
}
