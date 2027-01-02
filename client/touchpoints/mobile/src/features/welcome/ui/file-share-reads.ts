import { Effect, FiberSet } from "effect";
import type { WelcomeScreenContext } from "./welcome-screen-sessions";
import type { FileShareRead } from "./welcome-screen-state";

type FileShareReadDeps = Pick<
  WelcomeScreenContext,
  "getState" | "runTask" | "share"
>;

const readShares = (share: FileShareReadDeps["share"]) =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<void>();
    const fork = yield* FiberSet.runtime(fibers)();
    const start = ({ work, signal }: FileShareRead) => {
      fork(work, { signal });
    };
    share.startFileShareRead = start;
    share.fileShareReads.forEach(start);
    yield* FiberSet.awaitEmpty(fibers).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (share.startFileShareRead === start) {
            share.startFileShareRead = null;
          }
        }),
      ),
    );
  }).pipe(Effect.scoped);

const runFileShareReads = (deps: FileShareReadDeps): void => {
  const reads = deps.share.fileShareReads;
  for (const read of reads) if (read.signal.aborted) reads.delete(read);
  if (reads.size === 0 || deps.getState().readSharedFilesState === "running") {
    return;
  }
  void deps
    .runTask("readSharedFiles", () => readShares(deps.share))
    // A share can arrive after the last read, before the task has ended.
    .then(() => runFileShareReads(deps));
};

/** One task reads all photo shares, so a new share does not wait for the last. */
export function addFileShareRead(
  deps: FileShareReadDeps,
  read: FileShareRead,
): void {
  deps.share.fileShareReads.add(read);
  if (deps.share.startFileShareRead) deps.share.startFileShareRead(read);
  else runFileShareReads(deps);
}

export function finishFileShareRead(
  { share }: Pick<WelcomeScreenContext, "share">,
  signal: AbortSignal,
): void {
  for (const read of share.fileShareReads) {
    if (read.signal !== signal) continue;
    share.fileShareReads.delete(read);
    // Releases its listener on the screen.
    read.request.cancel();
  }
  if (share.currentFileShareRead?.signal === signal) {
    share.currentFileShareRead = null;
  }
}

export function cancelFileShareReads({
  share,
}: Pick<WelcomeScreenContext, "share">): void {
  for (const read of share.fileShareReads) read.request.cancel();
  share.fileShareReads.clear();
  share.currentFileShareRead = null;
  share.waitingPhotos = [];
}
