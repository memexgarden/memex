import { expect, it, onTestFinished, vi } from "vitest";
import { mapSharedContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import {
  holdCloudCalls,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import imageFixture from "@/features/testing/fixtures/content-types/image.json";
import xPostFixture from "@/features/testing/fixtures/content-types/x-post-image.json";
import { BrowserNavigationService } from "@/features/search/services/browser-navigation-service";
import type { ResultCardCopyActionContext } from "./logic-state";
import { annotation, mountResultCard, video } from "./test-result-card-shell";
import { AnnotationAuthorIdentityLogic } from "./utils/annotation-author-identity-logic";
import { UniversalResultCardViewLogic } from "./universal-result-card-view-logic";

const failure = () => new Error("Server unavailable");

const SHARE_LINK = "ensure-shared-library-entry-link";

/** The image is an own upload, so its copy needs a new public link. */
const image = {
  id: "7d0f3b52-3f0e-4a55-8a5e-0d6c1f6f2a11",
  type: "image",
  url: imageFixture.url,
  created_at: 0,
  updated_at: 0,
} as never;

const tweet = xPostFixture.twitterPayload.result.tweetResult.result.legacy;
const post = {
  id: mapSharedContentIdDeterministicSync({
    type: "twitter",
    externalId: xPostFixture.tweetId,
  }),
  type: "twitter",
  external_id: xPostFixture.tweetId,
  url: xPostFixture.url,
  text: tweet.full_text,
  quote_tweet: mapSharedContentIdDeterministicSync({
    type: "twitter",
    externalId: tweet.quoted_status_id_str,
  }),
  created_at: 0,
  updated_at: 0,
} as never;

/** A result card with the real background modules and database. */
async function openCard(inputs: Parameters<typeof mountResultCard>[0] = {}) {
  const app = await setupSharedReadApp();
  const { bgModules, uiServices, capturedErrors } = app;
  const card = await mountResultCard({
    errorHandling: bgModules.errorHandling,
    clipboardService: uiServices.clipboard,
    ...inputs,
  });
  const view = new UniversalResultCardViewLogic({
    storage: {},
    api: {},
    services: {
      ...uiServices,
      browserNavigation: new BrowserNavigationService(),
    },
    initialInputs: {
      resolvedEntityKey: "key",
      rawContentEntitiesById: {},
      emitEvent: () => {},
      errorHandling: bgModules.errorHandling,
    },
  });
  onTestFinished(() => view.cleanup());
  await view.initialize();
  const copyContext = (
    context: Partial<ResultCardCopyActionContext>,
  ): ResultCardCopyActionContext => ({
    services: uiServices,
    bgModules,
    globalLogic: undefined,
    contentEntitiesById: {},
    referencesByContentEntityId: {},
    tagEntitiesById: {},
    currentUserId: app.firstUser.id,
    notesReferenceCacheKey: video.id,
    isObsidianHostedSurface: false,
    resultTemplateSettings: {},
    resultTemplateContentType: null,
    addContentEntitiesToCache: undefined,
    getCopyText: undefined,
    onCopy: undefined,
    ...context,
  });
  return {
    ...app,
    ...card,
    view,
    copyContext,
    copyText: vi
      .spyOn(uiServices.clipboard, "copyText")
      .mockResolvedValue(undefined),
    reports: () =>
      capturedErrors.flatMap((event) =>
        event.type === "captureError" &&
        event.options?.context?.startsWith("result-card")
          ? [event.options.context]
          : [],
      ),
  };
}

type Card = Awaited<ReturnType<typeof openCard>>;

const denyClipboard = ({ copyText }: Card) =>
  copyText.mockRejectedValue(new Error("Denied"));

it.each([
  {
    name: "public link of an image fails",
    fail: ({ cloud }: Card) =>
      cloud.setMockResponse(SHARE_LINK, () => Promise.reject(failure())),
  },
  {
    name: "browser refuses the clipboard",
    fail: (card: Card) => {
      card.cloud.setMockResponse(SHARE_LINK, { publicToken: "token" });
      denyClipboard(card);
    },
  },
])(
  "tells the user one time that nothing was copied when the $name",
  async ({ fail }) => {
    const card = await openCard({ entity: image });
    const { logic, view, toasts, reports, copyContext } = card;
    fail(card);

    await logic.handleCopyAction(
      undefined,
      copyContext({
        onCopy: () =>
          view.copyResult({
            entity: image,
            services: card.uiServices,
            bgModules: card.bgModules,
            contentEntitiesById: {},
            referencesByContentEntityId: {},
            currentUserId: card.firstUser.id,
          }),
      }),
    );

    expect(logic.state.copyState).toBe("error");
    await expect.poll(reports).toEqual(["result-card:copy"]);
    expect(toasts).toHaveBeenCalledExactlyOnceWith({
      title: "Could not copy result",
      type: "error",
    });
  },
  30_000,
);

it("reports a quoted post that does not load and copies the rest", async () => {
  const { logic, holdNext, copyText, reports, copyContext } = await openCard({
    entity: post,
  });
  const quoteRead = holdNext("get_non_private_content_entities_by_ids");

  const finished = logic.handleCopyAction(
    undefined,
    copyContext({
      resultTemplateSettings: {
        twitter: { mode: "custom", template: "{{text}}" },
      },
      resultTemplateContentType: "twitter",
    }),
  );
  await quoteRead.reached;
  quoteRead.fail(failure());
  await finished;

  expect(copyText.mock.calls.map(([text]) => text)).toEqual([tweet.full_text]);
  await expect.poll(reports).toEqual(["result-card:load-quoted-content"]);
}, 30_000);

it("copies the link of a private note after the card closes and reports a failure one time", async () => {
  const card = await openCard({ entity: annotation });
  const { view, cloud, bgModules, uiServices, copyText, toasts, reports } =
    card;
  const links = holdCloudCalls(cloud, SHARE_LINK);
  const copyLink = () =>
    view.copyEmbeddedNoteLink({
      entity: { ...annotation, private: true } as never,
      bgModules,
      clipboard: uiServices.clipboard,
    });

  const finished = copyLink();
  const { reply } = await links.next();
  await view.cleanup();
  reply.resolve({ publicToken: "token" });
  expect(await finished).toBe(true);
  expect(copyText).toHaveBeenCalledWith(
    expect.stringContaining("key=token"),
    expect.anything(),
  );

  await view.initialize();
  cloud.setMockResponse(SHARE_LINK, { publicToken: "token" });
  denyClipboard(card);
  expect(await copyLink()).toBe(false);
  await expect.poll(reports).toEqual(["result-card:copy-note-link"]);
  expect(toasts).toHaveBeenCalledExactlyOnceWith({
    title: "Could not copy note link",
    type: "error",
  });
}, 30_000);

it("reports a PDF status that does not load one time for each outage", async () => {
  const { view, bgModules, holdNext, reports } = await openCard();
  const poll = () =>
    view.pollPdfIndexingStatus({
      bgModules,
      contentId: crypto.randomUUID(),
      isCancelled: () => false,
      addContentEntitiesToCache: undefined,
    });
  const failPoll = async () => {
    const read = holdNext("get_content_entities");
    const finished = poll();
    await read.reached;
    read.fail(failure());
    await finished;
  };

  await failPoll();
  await failPoll();
  await expect.poll(reports).toEqual(["result-card:refresh-pdf-status"]);
  await poll();
  await failPoll();
  await expect.poll(reports).toHaveLength(2);
}, 30_000);

/** A card of a stored PDF. Each status check waits with the status that it read. */
async function openStoredPdf() {
  const app = await openCard();
  const { view, bgModules, holdNext, sql, firstUser } = app;
  const { rows } = await sql.query<{ id: string }>(
    "insert into public.content_entities (user_id, type, metadata, lifecycle_status) values ($1, 'pdf', '{}', 'queued') returning id",
    [firstUser.id],
  );
  const contentId = rows[0].id;
  await sql.query(
    "insert into public.user_content_entities (user_id, content_id) values ($1, $2)",
    [firstUser.id, contentId],
  );
  return {
    view,
    checkStatus: async (stored: string) => {
      await sql.query(
        "update public.content_entities set lifecycle_status = $2 where id = $1",
        [contentId, stored],
      );
      const read = holdNext("get_content_entities");
      const finished = view.pollPdfIndexingStatus({
        bgModules,
        contentId,
        isCancelled: () => false,
        addContentEntitiesToCache: undefined,
      });
      await read.reached;
      return () => {
        read.release();
        return finished;
      };
    },
  };
}

it("ignores a PDF status that arrives after a newer one", async () => {
  const { view, checkStatus } = await openStoredPdf();
  const answerOlder = await checkStatus("queued");
  const answerNewer = await checkStatus("indexing-started");

  await answerNewer();
  await answerOlder();

  expect(view.state.polledEntity).toMatchObject({ status: "indexing-started" });
}, 30_000);

it("shows a PDF status that always arrives after the next check has started", async () => {
  const { view, checkStatus } = await openStoredPdf();
  const answerFirst = await checkStatus("indexing-started");
  const answerSecond = await checkStatus("indexing-done");
  await checkStatus("indexing-done");

  await answerFirst();
  expect(view.state.polledEntity).toMatchObject({ status: "indexing-started" });
  await answerSecond();
  expect(view.state.polledEntity).toMatchObject({ status: "indexing-done" });
}, 30_000);

it("reports a share that fails after the card closes without a message", async () => {
  const { logic, modules, toasts, bgModules, reports } = await openCard();
  modules.shareFlow.mockRestore();
  const sheet = Promise.withResolvers<void>();
  const share = vi.fn(() => sheet.promise);
  Object.defineProperty(window.navigator, "share", { value: share });
  logic.shareResult({
    shareUrl: xPostFixture.url,
    errorHandling: bgModules.errorHandling,
  });
  await vi.waitFor(() => expect(share).toHaveBeenCalled());

  await logic.cleanup();
  sheet.reject(new Error("no sheet"));

  await expect.poll(reports).toEqual(["result-card-share-failed"]);
  expect(toasts).not.toHaveBeenCalled();
}, 30_000);

it("reports a failed check of the ChatGPT composer and offers no ChatGPT action", async () => {
  const { logic, reports } = await openCard({
    chatgptComposer: {
      isAvailable: () => Promise.reject(failure()),
    } as never,
  });

  await expect.poll(reports).toEqual(["result-card:check-chatgpt-composer"]);
  expect(logic.state.canAddToChatGpt).toBe(false);
}, 30_000);

it("reports a failed load of the author of a note one time and keeps the card usable", async () => {
  const { bgModules, reports, secondUser } = await openCard();
  const author = new AnnotationAuthorIdentityLogic({
    userId: secondUser.id,
    profileLookup: {
      loadPublicUserProfileById: () => Promise.reject(failure()),
    },
    errorHandling: bgModules.errorHandling,
  });
  onTestFinished(() => author.cleanup());

  await author.initialize();

  expect(author.state.loadProfileState).toBe("error");
  await expect.poll(reports).toEqual(["result-card:load-author-profile"]);
}, 30_000);
