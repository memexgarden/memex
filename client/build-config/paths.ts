import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const currentDir =
  typeof __dirname !== "undefined"
    ? __dirname
    : dirname(fileURLToPath(import.meta.url));

// Every build config path resolves from `client/`, never from the folder of
// the config file that is loading (a touchpoint folder or this one).
export const clientDir = resolve(currentDir, "..");
export const repoRoot = resolve(clientDir, "..");
