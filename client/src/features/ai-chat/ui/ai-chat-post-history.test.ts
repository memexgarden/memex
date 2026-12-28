import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { buildReferenceRuntime } from "@/features/editor/utils/reference-utils";
import { marketingPost } from "@/features/landing-page/utils/preview-pages-social";
import imagePost from "@/features/testing/fixtures/content-types/x-post-image.json";
import { expect, it } from "vitest";
import { mapSharedContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import { setCurrentPageUrl } from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { setupSidebarChatAccounts } from "./test-fixtures/ai-chat-accounts-app";

runOnTestServer();

const photo = imagePost.twitterPayload.result.tweetResult.result;
const other = `https://x.com/i/status/${photo.quoted_status_result.result.rest_id}`;

it.each(["loading", "saved"] as const)(
  "keeps open history on the current X post across media and post navigation (%s)",
  { timeout: 30_000 },
  async (state) => {
    const postId =
      state === "saved" ? marketingPost.external_id : photo.rest_id;
    const post = `https://x.com/i/status/${postId}`;
    const app = await setupSidebarChatAccounts(other);
    const chat = await app.openChat();
    const thread = await app.saveThread();
    const root =
      state === "saved"
        ? crypto.randomUUID()
        : mapSharedContentIdDeterministicSync({
            type: "twitter",
            externalId: postId,
          });
    await app.sql.query(
      `insert into public.content_entities (id, type, external_id, metadata)
     values ($1, 'twitter', $2, '{}')
     on conflict (id) do nothing`,
      [root, postId],
    );
    await app.sql.query(
      `insert into public.user_content_entities (user_id, content_id, content_type)
     values ($1, $2, 'twitter') on conflict do nothing`,
      [app.first.user.id, root],
    );
    await app.sql.query(
      `insert into public.content_entities_relationships (source_id, target_id, relationship_type)
     values ($1, $2, 'reference')`,
      [thread, root],
    );

    if (state === "saved") {
      // Posts saved before deterministic IDs keep their original database ID.
      const timestamp = marketingPost.published_at;
      app.globalLogic.addContentEntitiesToCache([
        {
          id: root,
          type: "twitter",
          ...marketingPost,
          media: [],
          created_at: timestamp,
          updated_at: timestamp,
        },
      ]);
      app.globalLogic.setCurrentContentEntity(root);
    }

    const history = () => chat.plugins.threadHistory.state.sections.currentPage;
    const threads = () =>
      history().loadState === "success"
        ? history().threads.map((item) => item.id)
        : undefined;
    const applyPageInputs = () => {
      chat.receiveInputs({
        events: app.globalLogic.events,
        uiCapabilities: createAppUICapabilities(),
        buildReferenceRuntime,
        displayContext: "sidebar",
        hasUser: true,
        hasAuthSession: true,
        historyPage: resolveCurrentContentEntity(app.globalLogic.state),
      });
    };
    const navigate = async (url: string) => {
      setCurrentPageUrl(url);
      await app.globalLogic.events.emit({
        type: "page_urlChanged",
        url: window.location.href,
      });
      applyPageInputs();
    };

    // X updates the address before the extension sees the navigation.
    // Opening History in that interval must use the new post.
    applyPageInputs();
    setCurrentPageUrl(`${post}/photo/2`);
    chat.previewThreadHistorySidebarOverlay();
    await expect.poll(threads, { timeout: 5000 }).toEqual([thread]);
    await navigate(post);
    await navigate(other);
    await expect.poll(threads, { timeout: 5000 }).toEqual([]);
    await navigate(`${post}/photo/1?ref_src=twsrc`);
    await expect.poll(threads, { timeout: 5000 }).toEqual([thread]);
    await navigate(post);
    await expect.poll(threads, { timeout: 5000 }).toEqual([thread]);
    await navigate(`${other}/video/1`);
    await expect.poll(threads, { timeout: 5000 }).toEqual([]);
    await navigate(`${post}/video/1`);
    await expect.poll(threads, { timeout: 5000 }).toEqual([thread]);
    await navigate("https://x.com/home");
    expect(chat.plugins.threadHistory.state.hasCurrentPageScope).toBe(false);
    expect(history().threads).toEqual([]);
  },
);
