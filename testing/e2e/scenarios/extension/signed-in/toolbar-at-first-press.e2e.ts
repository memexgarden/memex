import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionHighlightTooltipPageObject } from "../../../page-objects/extension-highlight-tooltip-page-object.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionStandbyPageObject } from "../../../page-objects/extension-standby-page-object.ts";

// The toolbar for selected text comes before the rest of the in-page UI. No
// other scenario may use the pages of this file: a saved page loads all at once.

const STATUS_PAGES =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status";
const RETRY_PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/CONNECT";

// The annotation belongs to the account, its text selector to nobody.
const HIGHLIGHTS_SQL = `
    select annotation.id
    from content_entities annotation
    join content_entities_relationships ref
      on ref.source_id = annotation.id and ref.relationship_type = 'reference'
    join content_entities selector
      on selector.id = ref.target_id and selector.type = 'selector'
    join content_entities page
      on page.id = (selector.metadata->>'target_id')::uuid
    where annotation.type = 'annotation'
      and annotation.user_id = $1 and page.metadata->>'url' = $2`;

test("the toolbar shows while the person still selects, and a press on it before the rest loaded highlights once", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
}) => {
  const pageUrl = `${STATUS_PAGES}/423`;
  const highlightIds = async () => {
    const params = [signedInExtension.id, pageUrl];
    const rows = await extensionDb.query<{ id: string }>(
      HIGHLIGHTS_SQL,
      params,
    );
    return rows.map(({ id }) => id);
  };
  const earlierIds = await highlightIds();
  const file = await extension.holdExtensionFile(
    browser,
    "content-script-ui.js",
  );
  const host = new ExtensionHostPageObject(browser);
  const tooltip = new ExtensionHighlightTooltipPageObject(
    extension.inPageWithFirstToolbar(browser),
  );
  try {
    await extension.openWebsite(browser, pageUrl);
    const selection = await host.holdSelectionOfFirstLine(host.firstParagraph);
    await expect(tooltip.toolbar).toBeVisible();
    await selection.release();
    expect(await host.hasInPageUi()).toBe(false);
    await tooltip.highlight.tap();
    // It shows that the press waits.
    await expect(tooltip.highlight).toHaveAttribute("aria-busy", "true");
    await expect(host.highlights).toHaveCount(0);
  } finally {
    file.release();
  }

  await expect(host.highlights.first()).toBeVisible();
  await expect(tooltip.toolbar).toBeHidden();
  await expect
    .poll(async () =>
      (await highlightIds()).filter((id) => !earlierIds.includes(id)),
    )
    .toHaveLength(1);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the toolbar stays in its place when the rest of the in-page UI takes over (${colorScheme})`, async ({
    browser,
    extension,
    signedInExtension,
  }) => {
    expect(signedInExtension.id).toBeTruthy();
    await browser.emulateMedia({ colorScheme });
    const file = await extension.holdExtensionFile(
      browser,
      "content-script-ui.js",
    );
    const host = new ExtensionHostPageObject(browser);
    const tooltip = new ExtensionHighlightTooltipPageObject(
      extension.inPageWithFirstToolbar(browser),
    );
    let before: number[][] = [];
    try {
      await extension.openWebsite(browser, `${STATUS_PAGES}/200`);
      await host.dragSelectFirstLine(host.firstParagraph);
      await expect(tooltip.toolbar).toBeVisible();
      await expect.poll(() => host.isToolbarAtRest()).toBe(true);
      before = await tooltip.buttonBoxes();
      expect(before.every((box) => box.length === 4)).toBe(true);
      await tooltip.note.focus();
      expect(await host.focusedShadowControl()).toBe("Note");
      expect(await host.hasInPageUi()).toBe(false);
      await host.followToolbarAtFrameStarts();
    } finally {
      file.release();
    }

    await expect.poll(() => host.hasOnlyInPageUi()).toBe(true);
    await expect(tooltip.toolbar).toBeVisible();
    await expect.poll(() => tooltip.buttonBoxes()).toEqual(before);
    const places = await host.toolbarPlacesAtFrameStarts();
    expect(places).toHaveLength(1);
    expect(places[0]).toMatch(/^\d+,\d+$/);
    expect(await host.focusedShadowControl()).toBe("Note");
  });
}

test("a toolbar that fails to load says so, and shows after 'Try again'", async ({
  browser,
  extension,
  signedInExtension,
  evidence,
}) => {
  expect(signedInExtension.id).toBeTruthy();
  const failure = await extension.failExtensionFile(
    browser,
    // A retry adds a query to the address.
    "content-script-chunks/selection-toolbar.js*",
  );
  const host = new ExtensionHostPageObject(browser);
  const inPage = extension.inPageWithFirstToolbar(browser);
  const standby = new ExtensionStandbyPageObject(inPage);
  const tooltip = new ExtensionHighlightTooltipPageObject(inPage);
  try {
    await extension.openWebsite(browser, RETRY_PAGE);
    await host.dragSelectFirstLine(host.firstParagraph);
    await expect(standby.loadError).toBeVisible();
    await evidence.capture("notice-toolbar-error", standby.notice, {
      scale: 1,
    });
    expect(await host.hasInPageUi()).toBe(false);
    await expect(tooltip.toolbar).toBeHidden();
    // A press beside the button keeps the text and the notice.
    await standby.loadError.tap();
    await expect(standby.loadError).toBeVisible();
  } finally {
    failure.restore();
  }

  await standby.tryAgain.tap();
  await expect(tooltip.toolbar).toBeVisible();
  await expect(standby.loadError).toBeHidden();
});
