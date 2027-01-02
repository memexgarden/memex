import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionNamespace } from "./namespace.ts";

// The namespace preload refuses only this account’s library writes.
export async function withLibraryOffline(
  namespace: ExtensionNamespace,
  userId: string,
  work: () => Promise<void>,
) {
  const file = join(namespace.home, "library-offline-" + userId);
  await writeFile(file, "");
  try {
    await work();
  } finally {
    await rm(file, { force: true });
  }
}
