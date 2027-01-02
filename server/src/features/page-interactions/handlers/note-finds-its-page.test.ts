/** A note names its page by the address, and the server finds the copy. */
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  getContentIdForUrl,
  mapPublicWebContentIdDeterministic,
} from "../utils/save-content-entity-shared";
import { createTestBackend, type TestUser } from "../../core/tests/api";
import {
  NO_CALLS,
  NOTE_TEXT,
  PAGE_HTML,
  TIMEOUT_MS,
  TITLE,
  setupStoredPageSaves,
} from "./test-stored-page-saves";

async function setup() {
  const backend = await createTestBackend();
  const test = await setupStoredPageSaves(backend);
  const externalId = getContentIdForUrl(test.url);
  // The ID that the extension gives to a page that looks public.
  const sharedId = await mapPublicWebContentIdDeterministic({ externalId });
  const page = {
    clientReferenceId: sharedId,
    entity: {
      id: sharedId,
      type: "web",
      url: test.url,
      external_id: externalId,
      title: TITLE,
      html: PAGE_HTML,
    },
  };
  /** A note of the extension. It has the page itself only when told so. */
  const buildNote = (options: Record<string, unknown> = {}) => {
    const id = randomUUID();
    const input = {
      data: {
        id,
        type: "annotation",
        text: NOTE_TEXT,
        content: {
          type: "doc",
          content: [
            { type: "memex-reference", attrs: { contentId: sharedId } },
            { type: "paragraph", content: [{ type: "text", text: NOTE_TEXT }] },
          ],
        },
        tag_ids: [],
      },
      relatedContentIds: [sharedId],
      sourcePage: { contentId: sharedId, externalId },
      skipEnrichmentScheduling: true,
      ...options,
    };
    return { id, input };
  };
  const sendNote = (user: TestUser, options?: Record<string, unknown>) => {
    const { id, input } = buildNote(options);
    return { id, answer: test.save(user, input) };
  };
  /** The receipt comes while the server still works on the note. */
  const sendNoteForReceipt = (
    user: TestUser,
    options?: Record<string, unknown>,
  ) => {
    const { id, input } = buildNote(options);
    return { id, ...test.saveForReceipt(user, input) };
  };
  /** Holds the site until the test lets it answer. */
  const holdSite = () => {
    const asked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    test.web.beforeAnswer = () => {
      asked.resolve();
      return release.promise;
    };
    return { asked: asked.promise, release: release.resolve };
  };
  return {
    ...test,
    backend,
    sharedId,
    page,
    buildNote,
    sendNote,
    sendNoteForReceipt,
    holdSite,
  };
}

it(
  "puts a later note and its highlight on the private copy of the page",
  async () => {
    const test = await setup();
    const user = await test.newUser();
    const { entity } = await test.savePersonalPage(user);
    expect(entity.id).not.toBe(test.sharedId);
    const highlightId = randomUUID();

    const { result, calls } = await test.callsOf(async () => {
      const note = test.sendNote(user, {
        relatedContentIds: [test.sharedId, highlightId],
        unsavedReferences: [
          {
            clientReferenceId: highlightId,
            entity: {
              id: highlightId,
              type: "selector",
              selector_type: "text",
              target_id: test.sharedId,
              quote: "Pre-Romanesque",
            },
          },
        ],
      });
      await note.answer;
      return note.id;
    });

    expect(calls).toEqual(NO_CALLS);
    expect(await test.pagesOfNote(result)).toEqual([entity.id]);
    expect(await test.pagesOfNote(highlightId)).toEqual([entity.id]);
    expect(await test.noteContent(result)).toMatchObject({
      content: [{ attrs: { contentId: entity.id } }, {}],
    });
  },
  TIMEOUT_MS,
);

// LinkedIn names a post by another address than the one the browser shows.
it(
  "puts a note on a page that its save stored under another address",
  async () => {
    const test = await setup();
    const [user, stranger] = [await test.newUser(), await test.newUser()];
    test.web.site = "forbidden";
    const { entity } = await test.save(user, { data: test.page.entity });
    await test.backend.db.query(
      "update public.content_entities set external_id = $2 where id = $1",
      [entity.id, randomUUID()],
    );

    const note = test.sendNote(user);
    await note.answer;
    expect(await test.pagesOfNote(note.id)).toEqual([entity.id]);
    await expect(test.sendNote(stranger).answer).rejects.toThrow();

    await test.backend.db.query(
      "delete from public.user_content_entities where content_id = $1",
      [entity.id],
    );
    await expect(test.sendNote(user).answer).rejects.toThrow();
  },
  TIMEOUT_MS,
);

it(
  "refuses a note on a page that only another account has",
  async () => {
    const test = await setup();
    const [owner, user] = [await test.newUser(), await test.newUser()];
    await test.savePersonalPage(owner);

    const note = test.sendNote(user);

    await expect(note.answer).rejects.toThrow();
    expect(await test.pagesOfNote(note.id)).toEqual([]);
  },
  TIMEOUT_MS,
);

it.each(["online", "forbidden"] as const)(
  "downloads a page once when two notes bring it at the same time (%s)",
  async (status) => {
    const test = await setup();
    test.web.site = status;
    const user = await test.newUser();
    const site = test.holdSite();

    const { result: notes, calls } = await test.callsOf(async () => {
      const both = [1, 2].map(() =>
        test.sendNote(user, { unsavedReferences: [test.page] }),
      );
      await site.asked;
      // Both saves are on the server before the site answers.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      site.release();
      await Promise.all(both.map(({ answer }) => answer));
      return both;
    });

    expect(calls).toEqual([1, 0, 1]);
    const [page] = await test.library(user);
    for (const { id } of notes)
      expect(await test.pagesOfNote(id)).toEqual([page.content_id]);
  },
  TIMEOUT_MS,
);

it.each(["online", "forbidden"] as const)(
  "accepts a note at once while the page of an earlier note is still loading, and links it later (site %s)",
  async (status) => {
    const test = await setup();
    const user = await test.newUser();
    test.web.site = status;
    const site = test.holdSite();
    const first = test.sendNoteForReceipt(user, {
      unsavedReferences: [test.page],
    });
    await site.asked;

    const second = test.sendNoteForReceipt(user);
    expect(await second.receipt).toMatchObject({ ok: true });
    expect(await test.library(user)).toEqual([]);
    site.release();
    await Promise.all([first.finished, second.finished]);

    expect(test.web.downloads).toBe(1);
    const pages = await test.library(user);
    expect(pages).toHaveLength(1);
    for (const { id } of [first, second])
      expect(await test.pagesOfNote(id)).toEqual([pages[0].content_id]);
  },
  TIMEOUT_MS,
);

it(
  "fails an accepted note when its page fails, and a retry brings the page",
  async () => {
    const test = await setup();
    const user = await test.newUser();
    test.web.site = "unchecked";
    const site = test.holdSite();
    const { html: _html, ...withoutText } = test.page.entity;
    const first = test.sendNoteForReceipt(user, {
      unsavedReferences: [{ ...test.page, entity: withoutText }],
    });
    await site.asked;
    const second = test.sendNoteForReceipt(user);
    const { processingRequestId } = (await second.receipt) as {
      processingRequestId: string;
    };
    site.release();
    await Promise.all([first.finished, second.finished]);
    expect(await test.requestOf(processingRequestId)).toMatchObject({
      fetch_status: "failed",
    });

    test.web.site = "online";
    await test.retryRequest(user, processingRequestId);
    expect(await test.pagesOfNote(second.id)).toHaveLength(1);
    const retry = test.sendNote(user, { unsavedReferences: [test.page] });
    await retry.answer;
    expect(await test.pagesOfNote(retry.id)).toHaveLength(1);
  },
  TIMEOUT_MS,
);

it.each(["online", "forbidden"] as const)(
  "waits for the save button (%s)",
  async (status) => {
    const test = await setup();
    test.web.site = status;
    const user = await test.newUser();
    const site = test.holdSite();
    const page = test.saveForReceipt(user, { data: test.page.entity });
    await site.asked;
    const note = test.sendNoteForReceipt(user);
    try {
      expect(await note.receipt).toMatchObject({ ok: true });
    } finally {
      site.release();
    }
    await Promise.all([page.finished, note.finished]);
    const pages = await test.library(user);
    expect(pages).toHaveLength(1);
    expect(await test.pagesOfNote(note.id)).toEqual([pages[0].content_id]);
    expect(test.web.downloads).toBe(1);
  },
  TIMEOUT_MS,
);

it(
  "does not wait for another account or remap old clients",
  async () => {
    const test = await setup();
    const owner = await test.newUser();
    const user = await test.newUser();
    const site = test.holdSite();
    const page = test.saveForReceipt(owner, { data: test.page.entity });
    await site.asked;
    try {
      await expect(test.sendNote(user).answer).rejects.toThrow();
    } finally {
      site.release();
    }
    await page.finished;
    await test.savePersonalPage(user);
    await expect(
      test.sendNote(user, { sourcePage: undefined }).answer,
    ).rejects.toThrow();
  },
  TIMEOUT_MS,
);

it(
  "retries the failed page from its request when the note has no copy",
  async () => {
    const test = await setup();
    const user = await test.newUser();
    test.web.site = "unchecked";
    const page = test.savePageForReceipt(user);
    await page.finished;
    const note = test.sendNoteForReceipt(user);
    const receipt = (await note.receipt) as { processingRequestId: string };
    await note.finished;
    expect(await test.requestOf(receipt.processingRequestId)).toMatchObject({
      fetch_status: "failed",
    });
    test.web.site = "online";
    await test.retryRequest(user, receipt.processingRequestId);
    expect(await test.pagesOfNote(note.id)).toHaveLength(1);
  },
  TIMEOUT_MS,
);

it.each(["online", "forbidden"] as const)(
  "checks again if the save button finishes during lookup (%s)",
  async (status) => {
    const test = await setup();
    test.web.site = status;
    const user = await test.newUser();
    const original = test.contentProcessing.listSourceSaves.bind(
      test.contentProcessing,
    );
    let ran = false;
    test.contentProcessing.listSourceSaves = (...args) =>
      Effect.gen(function* () {
        if (!ran) {
          ran = true;
          yield* Effect.promise(() =>
            test.save(user, { data: test.page.entity }),
          );
        }
        return yield* original(...args);
      });
    const note = test.sendNote(user);
    await note.answer;
    expect(ran).toBe(true);
    const [page] = await test.library(user);
    expect(await test.pagesOfNote(note.id)).toEqual([page.content_id]);
  },
  TIMEOUT_MS,
);

it.each(["online", "forbidden"] as const)(
  "downloads once when both the button and the note bring the page (%s)",
  async (status) => {
    const test = await setup();
    test.web.site = status;
    const user = await test.newUser();
    const site = test.holdSite();
    const note = test.sendNote(user, { unsavedReferences: [test.page] });
    const page = test.save(user, { data: test.page.entity });
    await site.asked;
    site.release();
    const [saved] = await Promise.all([page, note.answer]);
    expect(test.web.downloads).toBe(1);
    expect(await test.pagesOfNote(note.id)).toEqual([saved.entity.id]);
  },
  TIMEOUT_MS,
);

it(
  "leaves the stored payload of the save button as it is when a note brings the page",
  async () => {
    const test = await setup();
    const user = await test.newUser();
    const site = test.holdSite();
    const button = test.saveForReceipt(user, { data: test.page.entity });
    await site.asked;
    const { processingRequestId } = (await button.receipt) as {
      processingRequestId: string;
    };
    const readPayload = async () =>
      (await test.contentProcessing.loadRequest(processingRequestId))
        ?.original_payload;
    const before = await readPayload();
    const note = test.sendNote(user, { unsavedReferences: [test.page] });
    // The note reaches the page while the button still saves it.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const during = await readPayload();
    site.release();
    await Promise.all([note.answer, button.finished]);
    expect(during).toEqual(before);
    expect(await test.pagesOfNote(note.id)).toHaveLength(1);
    // The note uses the save of the button instead of a second one.
    const { rows } = await test.backend.db.query(
      "select id from public.content_processing_requests where user_id = $1 and original_payload->'data'->>'url' is not null",
      [user.id],
    );
    expect(rows).toEqual([{ id: processingRequestId }]);
  },
  TIMEOUT_MS,
);

it.each(["online", "forbidden"] as const)(
  "resumes the waiting note from its row after restart (%s)",
  async (status) => {
    const test = await setup();
    const user = await test.newUser();
    test.web.site = status;
    const site = test.holdSite();
    const button = test.saveForReceipt(user, { data: test.page.entity });
    await site.asked;
    const { id, input } = test.buildNote();
    const list = test.contentProcessing.listSourceSaves.bind(
      test.contentProcessing,
    );
    test.contentProcessing.listSourceSaves = (...args) =>
      list(...args).pipe(Effect.tap(() => Effect.sync(() => site.release())));
    const result = await test.resumeNote(user, input);
    await button.finished;
    expect(result).toMatchObject({ fetch_status: "completed" });
    const [page] = await test.library(user);
    expect(await test.pagesOfNote(id)).toEqual([page.content_id]);
  },
  TIMEOUT_MS,
);

it(
  "keeps the stored shared page for new and old clients",
  async () => {
    const test = await setup();
    const user = await test.newUser();
    const saved = await test.save(user, { data: test.page.entity });
    expect(saved.entity.id).toBe(test.sharedId);
    for (const options of [{}, { sourcePage: undefined }]) {
      const note = test.sendNote(user, options);
      await note.answer;
      expect(await test.pagesOfNote(note.id)).toEqual([test.sharedId]);
    }
  },
  TIMEOUT_MS,
);

it.each(["sharedResourceId", "publicToken"])(
  "never uses a personal copy to resolve %s",
  async (key) => {
    const test = await setup();
    const user = await test.newUser();
    await test.savePersonalPage(user);
    const note = test.sendNote(user, { [key]: randomUUID() });
    await expect(note.answer).rejects.toThrow();
    expect(await test.pagesOfNote(note.id)).toEqual([]);
  },
  TIMEOUT_MS,
);
