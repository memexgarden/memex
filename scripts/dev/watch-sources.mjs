import { watch } from "chokidar";
import path from "node:path";

/**
 * Watches source files, but not the `compiled` folders. The build writes
 * there, so a watcher of these folders starts the build again without end.
 * Chokidar has no glob patterns since version 4 and takes one as a file name.
 */
export function watchSources(paths) {
  return watch(paths, {
    ignoreInitial: true,
    // A folder above the watched paths can have the same name.
    ignored: (file) =>
      paths.some((root) =>
        path.relative(root, file).split(path.sep).includes("compiled"),
      ),
  });
}
