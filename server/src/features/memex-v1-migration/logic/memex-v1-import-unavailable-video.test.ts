/** A V1 video that is gone from YouTube, from the import to the library. */
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { stopTestMigrationWorker } from "../utils/test-migration-worker";
import { CREATED_AT, setUpV1Import } from "../utils/test-v1-import";

afterEach(async () => {
  await stopTestMigrationWorker();
  vi.unstubAllGlobals();
});

it("keeps a video that YouTube no longer has as a private page", async () => {
  const app = await setUpV1Import(await createTestBackend());
  const addVideo = (id: string, videoId: string, title: string) =>
    app.backend.addDocument("personalContentMetadata", id, {
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
      title,
      createdWhen: CREATED_AT,
    });
  addVideo("private", "6PG6WEF716o", "(235) Meditations On Moloch - YouTube");
  addVideo("removed", "C2BCjDeKJ8Y", "- YouTube");
  // YouTube gives no clear answer, so this one stays a failed save.
  addVideo("unclear", "aaaaaaaaaaa", "Another video - YouTube");
  app.backend.addDocument("personalTag", "culture", { name: "culture" });
  app.addTo("personalContentMetadata", "private", "culture");
  app.backend.addDocument("personalAnnotation", "note", {
    personalContentMetadata: "private",
    comment: "Watch this again",
    createdWhen: CREATED_AT,
  });
  const importId = (await Effect.runPromise(app.start())).status!.runId;
  await Effect.runPromise(app.collect(importId));

  expect(await Effect.runPromise(app.save(importId))).toMatchObject({
    completed: 3,
    failed: 1,
  });

  const items = await app.items();
  const library = await app.library();
  const pageOf = (id: string) =>
    library.find((row) => row.id === items.get(id)!.content_entity_id)!;
  const page = pageOf("private");
  expect(page).toMatchObject({
    type: "web",
    tags: ["culture"],
    metadata: {
      url: "https://www.youtube.com/watch?v=6PG6WEF716o",
      title: "Meditations On Moloch",
      description: "This video is private on YouTube.",
      public_web_scope: "user-scoped-web",
    },
  });
  expect(page.created_at.getTime()).toBe(CREATED_AT);
  expect(pageOf("removed")).toMatchObject({
    type: "web",
    metadata: {
      title: "Unavailable YouTube video",
      description: "This video has been removed from YouTube.",
    },
  });
  for (const id of ["private", "removed"]) {
    expect(items.get(id)).toMatchObject({
      overall_status: "completed",
      last_error_message: null,
    });
  }
  expect(library.find(({ type }) => type === "annotation")!.related).toContain(
    page.id,
  );
  expect(items.get("unclear")).toMatchObject({
    overall_status: "failed",
    last_error_message: expect.stringContaining("try again later"),
  });
}, 60_000);
