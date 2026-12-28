import { ExtensionXPostPageObject } from "../../../../page-objects/extension-x-post-page-object.ts";
import { expect } from "e2e";
import { connectOpenRouterInSettings } from "../../../../extension/ai-provider-fixtures.ts";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarChatPageObject } from "../../../../page-objects/extension-sidebar-chat-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import {
  xPostUrls,
  openMediaUrl,
  saveTranscribedPost,
} from "../../../../extension/x-post-fixtures.ts";

const POST_REFERENCES = `
  select thread.id, post.external_id
  from content_entities thread
  join content_entities_relationships link on link.source_id = thread.id
  join content_entities post on post.id = link.target_id
  where thread.user_id = $1 and thread.type = 'chatThread'
    and thread.metadata->>'title' = $2 and link.relationship_type = 'reference'
    and post.type = 'twitter'`;

for (const kind of ["photo", "video"] as const) {
  for (const entry of ["public post", "exact media URL"] as const) {
    const prompt =
      entry === "public post"
        ? `What does this ${kind} post say?`
        : kind === "photo"
          ? "Describe this image"
          : "Summarize this video";
    test(`an X ${kind} chat reopens on its post with an unnumbered source (${entry})`, async ({
      app,
      browser,
      screen,
      extension,
      signedInExtension,
      extensionDb,
      evidence,
    }) => {
      await connectOpenRouterInSettings(
        app,
        screen,
        extension.namespace,
        extensionDb,
        signedInExtension,
      );
      const { id, mediaUrl, postUrl, otherUrl, sourceText } = xPostUrls(kind);
      if (kind === "video")
        await saveTranscribedPost(extension.namespace, signedInExtension);
      const inPage = extension.inPage(browser);
      const x = new ExtensionXPostPageObject(screen, inPage);
      async function openChat() {
        await browser.keyboard.press("Alt+n");
        const sidebar = new ExtensionSidebarPageObject(inPage);
        await expect(sidebar.askAI).toBeVisible({ timeout: 20_000 });
        await sidebar.openChatWithoutAsking();
        return new ExtensionSidebarChatPageObject(inPage);
      }
      const references = () =>
        extensionDb.query<{ id: string; external_id: string }>(
          POST_REFERENCES,
          [signedInExtension.id, prompt],
        );
      const before = new Set((await references()).map((row) => row.id));

      // Exercise X's signed-out navigation with the real photo link or player.
      // Separately keep the exact address to exercise the extension before a redirect.
      async function visitMediaUrl() {
        if (entry === "public post") {
          await extension.openWebsite(browser, mediaUrl);
          await expect(x[kind]).toBeVisible();
        } else {
          await openMediaUrl(browser, extension, mediaUrl);
        }
      }
      await visitMediaUrl();
      const media = await openChat();
      const activeUrl = entry === "public post" ? postUrl : mediaUrl;
      expect(await browser.url()).toBe(activeUrl);
      await media.ask(prompt);
      expect(await browser.url()).toBe(activeUrl);
      await media.waitForFinishedAnswers(1);
      await expect(media.errorAlert).toBeHidden();
      await expect
        .poll(async () =>
          (await references())
            .filter((row) => !before.has(row.id))
            .map((row) => row.external_id),
        )
        .toEqual([id]);

      await extension.openWebsite(browser, otherUrl);
      const other = await openChat();
      await other.historyButton.click();
      await expect(other.emptyPageHistory).toBeVisible();

      await extension.openWebsite(browser, postUrl);
      await expect(x[kind]).toBeVisible();
      const post = await openChat();
      await post.historyButton.click();
      // Capture both versions before asserting the changed labels, so the
      // comparison also shows the original Library row and numbered source.
      const scoped = post.historyThread("This page", prompt);
      const row = scoped.or(post.historyThread("Library", prompt));
      await expect(row).toBeVisible();
      await row.hover();
      if (entry === "exact media URL")
        await evidence.capture(`${kind}-page-history`, row);
      const linked = await scoped.isVisible();
      await row.click();
      await post.waitForFinishedAnswers(1);
      await post.sendButton.hover();
      await expect(row).toBeHidden();
      const question = post.userMessages.first();
      await expect(question).toContainText(prompt);
      const plain = post.referenceIn(question, sourceText);
      const source = plain.or(post.reference(sourceText)).first();
      await expect(source).toBeVisible();
      await source.press("Home");
      const header = (await post.historyButton.boundingBox())!;
      await expect
        .poll(async () => (await source.boundingBox())?.y ?? 0)
        .toBeGreaterThan(header.y + header.height);
      if (entry === "exact media URL")
        await evidence.capture(`reopened-${kind}-question`, question);
      await expect(plain).toBeVisible();
      expect(linked).toBe(true);

      await visitMediaUrl();
      const reopened = await openChat();
      expect(await browser.url()).toBe(activeUrl);
      await reopened.historyButton.click();
      await expect(reopened.historyThread("This page", prompt)).toBeVisible();
    });
  }
}
