import { Effect } from "effect";
import { cp, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "./env-file.mjs";

// The launcher bundles Effect. Recovery must work even when the application
// node_modules directory is missing.
const io = (operation) =>
  Effect.tryPromise({ try: operation, catch: (error) => error });
const ownerOf = (stateRoot) =>
  process.getuid?.() === 0
    ? io(() => stat(stateRoot))
    : Effect.succeed(undefined);

const persist = Effect.fnUntraced(function* (stateRoot, file, value) {
  yield* io(() => mkdir(path.dirname(file), { recursive: true }));
  const owner = yield* ownerOf(stateRoot);
  yield* io(() =>
    replaceFile(file, JSON.stringify(value, null, 2) + "\n", owner),
  );
});

const recover = Effect.fnUntraced(
  function* (stateRoot, source, destination, run) {
    for (const entry of yield* io(() => readdir(source))) {
      yield* io(() =>
        cp(path.join(source, entry), path.join(destination, entry), {
          recursive: true,
        }),
      );
    }
    const owner = yield* ownerOf(stateRoot);
    if (owner)
      yield* io(() =>
        run("chown", ["-R", `${owner.uid}:${owner.gid}`, destination]),
      );
  },
);

export const persistOperation = (...args) =>
  Effect.runPromise(persist(...args));
export const restoreServiceFiles = (...args) =>
  Effect.runPromise(recover(...args));
