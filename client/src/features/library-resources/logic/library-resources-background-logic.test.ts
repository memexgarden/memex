import { expect, it, vi } from "vitest";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

it("gives an empty library when nobody is signed in", async () => {
  const { bgModules, paths } = await setupSharedReadApp({ visitor: true });

  expect(await bgModules.libraryResources.listResources({})).toEqual({
    views: [],
    tags: [],
    tagFolders: [],
  });
  expect(paths).not.toContain("list_library_resources");
}, 30_000);

it("fails, and does not give an empty library, when the session check fails", async () => {
  const { bgModules, services } = await setupSharedReadApp();
  const failure = () =>
    Promise.reject(new Error("Auth session lookup timed out"));
  vi.spyOn(services.auth, "getCurrentUser").mockImplementation(failure);
  vi.spyOn(services.auth, "getCurrentSession").mockImplementation(failure);

  await expect(bgModules.libraryResources.listResources({})).rejects.toThrow(
    "Auth session lookup timed out",
  );
}, 30_000);
