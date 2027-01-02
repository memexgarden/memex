// The line of the processes that wait for a machine lock.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isAlive } from "../dev-slot-watch.ts";

// A suspended process keeps its place and must not stop those behind it.
const STALE_MS = 30_000;
let places = 0;

/**
 * Joins the line of each lock. Each place is an empty file, and the order of
 * the names is the order of the line. Call `isFirst` in each round, because
 * that also shows that this process still waits.
 */
export function joinLine(root, names) {
  const place = `${Date.now()}.${process.pid}.${++places}`;
  const files = names.map((name) => join(root, `${name}.wait.${place}`));
  mkdirSync(root, { recursive: true });
  for (const file of files) writeFileSync(file, "");

  function waits(entry) {
    const file = join(root, entry);
    if (!isAlive(Number(entry.split(".").at(-2)))) {
      rmSync(file, { force: true });
      return false;
    }
    const seenAt = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    return Date.now() - seenAt < STALE_MS;
  }

  return {
    isFirst(name) {
      const file = join(root, `${name}.wait.${place}`);
      const now = new Date();
      if (existsSync(file)) utimesSync(file, now, now);
      const first = readdirSync(root)
        .filter((entry) => entry.startsWith(`${name}.wait.`))
        .toSorted()
        .find(waits);
      return first === undefined || first === `${name}.wait.${place}`;
    },
    leave() {
      for (const file of files) rmSync(file, { force: true });
    },
  };
}
