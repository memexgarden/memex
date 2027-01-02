import { Effect } from "effect";
import { expect, it } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { saveContentEntityWithProcessingRequest } from "../logic/save-content-entity-logic";
import { saveContentEntityFunction } from "./save-content-entity";
import { setupStoredPageSaves, TIMEOUT_MS } from "./test-stored-page-saves";

for (const reason of [
  "not connected",
  "no credits",
  "post unavailable",
  "no provider",
  "private target",
]) {
  it(
    `stores the save before refusal: ${reason}`,
    async () => {
      const backend = await createTestBackend();
      const test = await setupStoredPageSaves(backend);
      const user = await test.newUser();
      const payload =
        reason === "private target"
          ? {
              data: {
                type: "selector",
                id: crypto.randomUUID(),
                target_id: crypto.randomUUID(),
                selector_type: "drawing",
              },
            }
          : { data: { type: "twitter", external_id: "1933333333333333300" } };
      await expect(
        test.run(user, (deps) => {
          if (reason === "no provider") {
            deps.services.socialContent.isOperationConfigured = () => false;
          } else if (reason !== "private target") {
            deps.contentApiWorkflow.memexGardenContent.execute = () =>
              Effect.fail(new Error(reason));
          }
          return saveContentEntityFunction(payload as never, deps);
        }),
      ).rejects.toThrow();
      expect(
        (
          await backend.db.query(
            "select original_payload, fetch_status from content_processing_requests where user_id=$1",
            [user.id],
          )
        ).rows,
      ).toEqual([{ original_payload: payload, fetch_status: "failed" }]);
    },
    TIMEOUT_MS,
  );
}

it(
  "a failed save by address does not put the item of another account in the list of failed saves",
  async () => {
    const backend = await createTestBackend();
    const test = await setupStoredPageSaves(backend);
    const [user, owner] = [await test.newUser(), await test.newUser()];
    const { entity } = await test.savePersonalPage(owner);
    test.web.site = "unchecked";

    await expect(
      test.savePage(user, {
        id: entity.id,
        url: `https://en.wikipedia.org/wiki/Gothic_art?test=${crypto.randomUUID()}`,
      }),
    ).rejects.toThrow();

    const failures = await backend.db.query(
      "select url from public.user_failed_url_inbox where user_id = $1",
      [user.id],
    );
    expect(failures.rows).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "a save of the server that a stop interrupted stays out of the library",
  async () => {
    const backend = await createTestBackend();
    const test = await setupStoredPageSaves(backend);
    const user = await test.newUser();
    test.web.site = "offline";
    await expect(
      test.saveInternally(user, { skipUserLibrary: true }),
    ).rejects.toThrow();
    const [request] = (
      await backend.db.query(
        "select id, original_payload from content_processing_requests where user_id = $1",
        [user.id],
      )
    ).rows;
    test.web.site = "online";

    // The recovery runs the stored payload of the request again.
    await test.run(user, (deps) =>
      saveContentEntityWithProcessingRequest({
        payload: request.original_payload,
        deps,
        processingRequestId: request.id,
      }),
    );

    expect(await test.requestOf(request.id)).toMatchObject({
      content_entity_id: expect.any(String),
    });
    expect(await test.library(user)).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "keeps one request for an item while the locks of the server are down",
  async () => {
    const backend = await createTestBackend();
    const test = await setupStoredPageSaves(backend);
    const user = await test.newUser();
    const save = (title: string, isDown: boolean, tags?: string[]) =>
      test.run(user, (deps) =>
        saveContentEntityFunction(
          { data: { url: test.url, title }, ...(tags ? { tags } : {}) },
          isDown
            ? {
                ...deps,
                services: {
                  ...deps.services,
                  workOwnership: {
                    runIfFree: () => Effect.fail(new Error("No lock session")),
                  } as unknown as typeof deps.services.workOwnership,
                },
              }
            : deps,
        ),
      );
    const requests = async () =>
      (
        await backend.db.query(
          `select id, fetch_status, fetch_attempts,
                  original_payload->'data'->>'title' as title,
                  original_payload->'tags' as tags
             from content_processing_requests where user_id = $1`,
          [user.id],
        )
      ).rows;

    await expect(save("First", true, ["art"])).rejects.toThrow("temporarily");
    const [first] = await requests();
    await expect(save("Second", true)).rejects.toThrow("temporarily");

    expect(await requests()).toEqual([
      {
        id: first.id,
        fetch_status: "failed",
        fetch_attempts: 2,
        title: "Second",
        tags: ["art"],
      },
    ]);
    await save("Third", false);
    expect(await requests()).toMatchObject([
      { id: first.id, fetch_status: "completed", title: "Third" },
    ]);
  },
  TIMEOUT_MS,
);
