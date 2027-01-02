import { expect } from "e2e";
import { addNote, savePage, signInMobileHost, test } from "../../fixtures.ts";
import { openMobileWebViews } from "../../mobile/webviews/fixtures.ts";
import { MobileWebViewsPageObject } from "../../page-objects/mobile-webviews-page-object.ts";

test(
  "Mobile WebViews offer Save only on the unsaved link and remove it after saving",
  { timeout: 90000 },
  async ({ app, browser, screen, accounts, backend, evidence }) => {
    const account = await accounts.create();
    const saved = await savePage(
      account,
      "https://getbootstrap.com/docs/5.3/getting-started/introduction/",
    );
    const linked =
      "https://getbootstrap.com/docs/5.3/getting-started/contents/";
    await addNote(account, saved.id, "Review the Bootstrap installation steps");
    await signInMobileHost(app, browser, account);
    const reader = new MobileWebViewsPageObject(app, screen, browser);
    await openMobileWebViews(app, browser, saved, linked);
    // The unsaved page needs room for one more action on a narrow phone.
    const width = 375;
    await browser.setViewport({ width, height: 812 });

    const ask = reader.phoneFooterButton("Ask");
    const notes = reader.phoneFooterButton("Notes");
    const save = reader.phoneFooterButton("Save Page");
    const expectNoHeart = async () => {
      await expect(notes).toBeVisible({ timeout: 30000 });
      await expect(save).toBeHidden({ timeout: 30000 });
      await expect(reader.phoneFooterButton("Saved")).toBeHidden();
    };
    await expectNoHeart();
    const tags = reader.phoneFooterButton("Add Tags");
    const first = await ask.boundingBox();
    const last = await tags.boundingBox();
    const search = await reader.searchBar.boundingBox();
    if (!first || !last || !search) throw new Error("Missing reader controls");
    // Search takes all the room between the last tool and the margin.
    const margin = first.x;
    const gap = search.x - (last.x + last.width);
    expect(gap).toBe(8);
    expect(search.x + search.width).toBe(width - margin);
    expect(search.height).toBe(50);
    await expect(notes).toHaveAttribute("aria-description", "Has notes", {
      timeout: 30000,
    });
    await app.screenshot("reader-with-notes");
    await evidence.capture("reader-with-notes");
    await notes.click();
    await expect(reader.phonePanelField("Note editor")).toBeVisible({
      timeout: 20000,
    });
    await reader.phoneRouteSheet.press("Escape");
    await expect(reader.phoneRouteSheet).toBeHidden();
    await expectNoHeart();

    await reader.contentsLink.click();
    await expect(reader.contentsTitle).toBeVisible({ timeout: 20000 });
    await expect(save).toBeVisible({ timeout: 30000 });
    const heart = await save.boundingBox();
    const ai = await ask.boundingBox();
    if (!heart || !ai) throw new Error("Missing Save or Ask button");
    expect(heart.x).toBeCloseTo(first.x, 0);
    expect(heart.x + heart.width).toBeLessThanOrEqual(ai.x);
    expect(ai.x - (heart.x + heart.width)).toBeLessThan(heart.width);
    expect([heart.width, heart.height]).toEqual([50, 50]);
    const mode = await reader.searchModeButton.boundingBox();
    const lastTool = await tags.boundingBox();
    const narrow = await reader.searchBar.boundingBox();
    if (!mode || !lastTool || !narrow)
      throw new Error("Missing switcher, Add Tags or Search");
    // Search keeps its smallest width, so the row reaches past the screen. A
    // box ends at the screen, so the full width shows only after a swipe.
    const smallest = 176;
    expect(narrow.x - (lastTool.x + lastTool.width)).toBe(gap);
    expect(narrow.x + narrow.width).toBe(width);
    expect(mode.x + mode.width).toBeLessThanOrEqual(narrow.x + narrow.width);
    const hidden = narrow.x + smallest - (width - margin);
    expect(hidden).toBeGreaterThan(0);
    const expectScrolled = async (distance: number) => {
      await expect
        .poll(async () => (await reader.searchBar.boundingBox())?.x)
        .toBe(narrow.x - distance);
      expect((await ask.boundingBox())?.x).toBe(ai.x - distance);
    };
    await app.screenshot("mobile-heart-before-ask");
    await evidence.capture("mobile-heart-before-ask");

    // Scroll over Ask, keeping the pointer within the strip as the tools move.
    await browser.mouse.move(ai.x + ai.width / 2, ai.y + ai.height / 2);
    const halfway = Math.round(hidden / 2);
    await browser.mouse.wheel(halfway, 0);
    await expectScrolled(halfway);
    await app.screenshot("mobile-tools-middle");
    await evidence.capture("mobile-tools-middle");

    await browser.mouse.wheel(width, 0);
    await expectScrolled(hidden);
    expect((await reader.searchBar.boundingBox())?.width).toBe(smallest);
    await app.screenshot("mobile-tools-end");
    await evidence.capture("mobile-tools-end");

    await browser.mouse.wheel(-width, 0);
    await expectScrolled(0);
    await expect(notes).toHaveAttribute("aria-description", "No notes");
    await app.screenshot("reader-without-notes");
    await evidence.capture("reader-without-notes");
    await save.click();
    await expectNoHeart();
    await expect.poll(async () => (await ask.boundingBox())?.x).toBe(first.x);
    expect(await tags.boundingBox()).toEqual(last);
    expect(await reader.searchBar.boundingBox()).toEqual(search);
    await app.screenshot("mobile-saved-without-heart");
    await expect
      .poll(
        async () => {
          const entries = await backend.rows<{ content_id: string }>(
            account,
            "user_content_entities",
            {
              select: "content_id",
              user_id: `eq.${account.id}`,
              content_id: `neq.${saved.id}`,
            },
          );
          if (!entries.length) return [];
          const pages = await backend.rows<{ metadata: { url?: string } }>(
            account,
            "content_entities",
            {
              select: "metadata",
              id: `in.(${entries.map((entry) => entry.content_id).join(",")})`,
            },
          );
          return pages.map((page) => page.metadata.url);
        },
        { timeout: 30000 },
      )
      .toContain(linked);
  },
);
