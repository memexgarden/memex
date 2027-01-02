// Workflow: highlight-and-annotate-page-in-app (testing/e2e/coverage-plan/mobile.md).
import { describe } from "@e2e-dev/mobile";
import { expect } from "e2e";
import { launchSignedIn, platform, savePage, test } from "../fixtures.ts";
import { InAppBrowserPageObject } from "../../page-objects/mobile/in-app-browser-page-object.ts";
import { MobileDashboardPageObject } from "../../page-objects/mobile/mobile-dashboard-page-object.ts";

const ARTICLE_URL =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/204";
// A single-line run of plain text (no link or inline code) high enough on a
// phone screen to sit above the Memex footer and free of seasonal pop-in
// banners that shift the layout mid-tap.
const LEAD_TEXT = ": The action was successful, and the";

interface EntityRow {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
}

interface RelationshipRow {
  source_id: string;
  target_id: string;
}

/** Every string value in a JSON tree. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}

describe("highlight a page in the in-app browser", () => {
  test("website fields keep native Cut, Copy and Paste when the article uses Memex selection actions", async ({
    app,
    device,
    screen,
    account,
  }) => {
    const saved = await savePage(
      account,
      "https://en.wikipedia.org/wiki/Photosynthesis?safemode=1",
    );
    if (!saved.title) throw new Error("Missing Wikipedia article title");
    const dashboard = new MobileDashboardPageObject(screen);
    const browser = new InAppBrowserPageObject(screen, device);
    await launchSignedIn(app, device, screen, account);
    await dashboard.openInAppBrowserFromRestingSheet(saved.title);
    await expect(browser.page(saved.title)).toBeVisible({ timeout: 60_000 });
    await expect(browser.notesButton).toBeVisible({ timeout: 30_000 });

    await browser.wikipediaSearchButton.tap();
    const field = browser.wikipediaSearchField;
    await expect(field).toBeVisible();
    // Wikipedia searches in a layer over the whole page. Memex's top bar must not cover its field.
    await expect
      .poll(() => browser.wikipediaSearchClearance())
      .toBeGreaterThanOrEqual(0);
    // One word long enough for a double tap in the middle of the field.
    const query = "photosynthesisphotosynthesis";
    await field.fill(query);
    await expect(field).toHaveValue(query);
    await field.doubleTap();
    const cut = browser.systemEditAction("Cut");
    await expect(cut).toBeVisible();
    await expect(browser.systemCopy).toBeVisible();
    await expect(browser.highlightButton).toBeHidden();
    await browser.tapSystemEditAction("Cut");
    await expect(field).toHaveValue("");
    await field.longPress();
    const paste = browser.systemEditAction("Paste");
    await expect(paste).toBeVisible();
    await browser.tapSystemEditAction("Paste");
    await expect(field).toHaveValue(query);
  });

  test("a long-press selection saved as a highlight is listed in Notes, stored for the page, and still there after reopening", async ({
    app,
    device,
    screen,
    account,
    backend,
  }) => {
    const saved = await savePage(account, ARTICLE_URL);
    const title = saved.title;
    if (!title) throw new Error(`${ARTICLE_URL} was saved without a title.`);
    const dashboard = new MobileDashboardPageObject(screen);
    const browser = new InAppBrowserPageObject(screen, device);
    const reopenPage = async () => {
      await expect(browser.page(title)).toBeVisible();
      await browser.backButton.tap();
      await expect(dashboard.visibleResultTitle(title)).toBeVisible({
        timeout: 30_000,
      });
      await expect(browser.page(title)).toBeHidden({ timeout: 30_000 });
      await dashboard.visibleResultTitle(title).tap();
      await dashboard.tapAnnotate();
    };
    await launchSignedIn(app, device, screen, account);
    await dashboard.resultTitle(title).tap();
    await dashboard.tapAnnotate();
    await expect(browser.pageText(LEAD_TEXT)).toBeVisible({
      timeout: 60_000,
    });
    const annotationsBefore = await backend.rows<EntityRow>(
      account,
      "content_entities",
      {
        type: "eq.annotation",
      },
    );

    await browser.selectWordIn(LEAD_TEXT);
    // The toolbar and the Notes panel can load slowly on a busy computer.
    await expect(browser.highlightButton).toBeVisible({ timeout: 30_000 });
    // Allow one line, the gap and half a toolbar (~2.2 button heights, ~64pt
    // on iOS), but reject a docked toolbar.
    await expect
      .poll(() => browser.selectionDistance(LEAD_TEXT))
      .toBeLessThan(2.2);
    await expect(browser.copySelectionButton).toBeVisible();
    if (platform === "ios") {
      await expect(browser.nativeSelectionActions).toHaveCount(0);
    } else {
      await expect(browser.systemCopy).toBeHidden();
    }
    await browser.copySelectionButton.tap();
    await expect(browser.highlightButton).toBeHidden();
    const words = LEAD_TEXT.split(/[^\p{L}]+/u).filter(Boolean);
    // Android 16 does not expose a clipboard reader to the device driver.
    if (platform === "ios") {
      await expect
        .poll(async () => words.includes((await device.clipboard()).trim()))
        .toBe(true);
    }

    await browser.selectWordIn(LEAD_TEXT);
    await browser.openSelectionOptions();
    const system = browser.systemTooltipSwitch;
    // Android WebView reports no checked state of web switches to UIAutomator
    // (see tag-page-from-sidebar.e2e.ts). There the phone's own menu is the
    // oracle: each choice below shows or hides its Copy on the next selection.
    const expectSystemTooltip = async (isOn: boolean) => {
      await expect(system).toBeVisible({ timeout: 30_000 });
      if (platform === "android") return;
      await (isOn ? expect(system) : expect(system).not).toBeChecked();
    };
    await expectSystemTooltip(false);
    // Exact names include any shortcut text WebKit exposes alongside the label.
    const hide = browser.selectionOption("Hide");
    await expect(hide).toBeVisible();
    await expect(
      browser.selectionOption("Disable in this session"),
    ).toBeVisible();
    await expect(
      browser.selectionOption("Enable Auto-highlights"),
    ).toBeVisible();
    expect((await system.boundingBox())!.y).toBeLessThan(
      (await hide.boundingBox())!.y,
    );
    await system.tap();
    await expectSystemTooltip(true);
    await browser.closeSelectionOptions();
    await browser.selectWordIn(LEAD_TEXT);
    await expect(browser.highlightButton).toBeVisible();
    await expect(browser.systemCopy).toBeVisible();
    if (platform === "ios") {
      const copy = await browser.systemCopy.boundingBox();
      const line = await browser.pageText(LEAD_TEXT).boundingBox();
      expect(Math.abs(copy!.y - line!.y)).toBeLessThan(copy!.height * 3);
    }
    // A fresh document must read the saved preference independently of the
    // selection toolbar that enabled it.
    for (const reopen of [false, true]) {
      await browser.tapSystemEditAction("Copy");
      await expect(browser.systemCopy).toBeHidden();
      if (reopen) {
        await reopenPage();
        await expect(browser.pageText(LEAD_TEXT)).toBeVisible({
          timeout: 60_000,
        });
      }
      await browser.selectWordIn(LEAD_TEXT);
      await expect(browser.highlightButton).toBeVisible({ timeout: 30_000 });
      await expect(browser.systemCopy).toBeVisible();
    }
    await browser.openSelectionOptions();
    await expect(browser.systemCopy).toBeHidden();
    await expectSystemTooltip(true);
    await system.tap();
    await expectSystemTooltip(false);
    await browser.closeSelectionOptions();
    await browser.selectWordIn(LEAD_TEXT);
    await expect(browser.highlightButton).toBeVisible();
    if (platform === "ios") {
      await expect(browser.nativeSelectionActions).toHaveCount(0);
    } else {
      await expect(browser.systemCopy).toBeHidden();
    }
    await browser.highlightButton.tap();

    // Persisted: exactly one new annotation, linked to this page.
    let annotation: EntityRow | undefined;
    await expect
      .poll(
        async () => {
          const rows = await backend.rows<EntityRow>(
            account,
            "content_entities",
            {
              type: "eq.annotation",
            },
          );
          const known = new Set(annotationsBefore.map((row) => row.id));
          const created = rows.filter((row) => !known.has(row.id));
          annotation = created[0];
          return created.length;
        },
        { timeout: 30_000 },
      )
      .toBe(1);
    // The server stores the note first and its links in a later write.
    let links: RelationshipRow[] = [];
    await expect
      .poll(
        async () => {
          links = await backend.rows<RelationshipRow>(
            account,
            "content_entities_relationships",
            { source_id: `eq.${annotation!.id}` },
          );
          return links.map((link) => link.target_id);
        },
        { timeout: 30_000 },
      )
      .toContain(saved.id);
    // The quote lives on the text selector the annotation references.
    const selectorIds = links
      .map((link) => link.target_id)
      .filter((id) => id !== saved.id);
    expect(selectorIds).toHaveLength(1);
    const [selector] = await backend.rows<EntityRow>(
      account,
      "content_entities",
      {
        id: `eq.${selectorIds[0]}`,
      },
    );
    // The quote is a word the reader selected in the live text.
    const quote = strings(selector!.metadata).find((value) =>
      words.includes(value.trim()),
    );
    expect(
      quote,
      `selector metadata: ${JSON.stringify(selector!.metadata)}`,
    ).toBeDefined();

    // Visible: the highlight is listed in Notes with its quote.
    await browser.notesButton.tap();
    await expect(browser.textReferenceButtons).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(browser.notesQuote(quote!.trim())).toBeVisible();

    // Reopen: the stored highlight comes back with the page.
    // Close the open Notes panel first, then leave the page.
    await browser.closeSidebarPanel();
    await expect(browser.textReferenceButtons).toHaveCount(0, {
      timeout: 30_000,
    });
    await reopenPage();
    // The stored highlight wraps the quoted word and splits the lead text, so
    // wait for the text before the quote.
    const beforeQuote = LEAD_TEXT.split(quote!.trim())[0]!;
    await expect(
      browser
        .pageText(
          new RegExp(`^${beforeQuote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
        )
        .first(),
    ).toBeVisible({ timeout: 60_000 });
    await browser.notesButton.tap();
    await expect(browser.textReferenceButtons).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(browser.notesQuote(quote!.trim())).toBeVisible();
    await browser.closeSidebarPanel();
    await browser.panelButton("More").tap();
    await expectSystemTooltip(false);
  });
});
