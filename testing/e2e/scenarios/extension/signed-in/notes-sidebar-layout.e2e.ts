import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionHighlightTooltipPageObject } from "../../../page-objects/extension-highlight-tooltip-page-object.ts";
import { ExtensionHostPageObject } from "../../../page-objects/extension-host-page-object.ts";
import { ExtensionTagPickerPageObject } from "../../../page-objects/extension-tag-picker-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";

const PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/431";

const PAGE_HIGHLIGHTS_SQL = `
    select annotation.id
    from content_entities annotation
    join content_entities_relationships ref
      on ref.source_id = annotation.id and ref.relationship_type = 'reference'
    join content_entities selector
      on selector.id = ref.target_id
     and selector.type = 'selector'
     and selector.metadata->>'selector_type' = 'text_selector'
    join content_entities page
      on page.id = (selector.metadata->>'target_id')::uuid
    where annotation.type = 'annotation'
      and annotation.user_id = $1
      and page.metadata->>'url' = $2`;

const NOTE_TAGS_SQL = `
    select tag.id
    from user_content_entity_tags link
    join user_tags tag on tag.id = link.tag_id
    where link.user_id = $1 and link.content_entity_id = $2 and tag.name = $3`;

test("the notes sidebar header spans its width and a note quote starts right after its colour bar", async ({
  browser,
  extension,
  signedInExtension,
  extensionDb,
  evidence,
}) => {
  const params = [signedInExtension.id, PAGE];
  expect(await extensionDb.query(PAGE_HIGHLIGHTS_SQL, params)).toHaveLength(0);

  // Prerequisite: a highlight on the page, made the usual way, so the
  // notes list shows a note with a quote.
  await extension.openWebsite(browser, PAGE);
  const host = new ExtensionHostPageObject(browser);
  const tooltip = new ExtensionHighlightTooltipPageObject(
    extension.inPage(browser),
  );
  const selected = (
    await host.dragSelectFirstLine(host.firstParagraph, 300)
  ).trim();
  expect(selected.length).toBeGreaterThan(10);
  await tooltip.highlight.tap();
  await expect
    .poll(
      async () => (await extensionDb.query(PAGE_HIGHLIGHTS_SQL, params)).length,
    )
    .toBe(1);
  await browser.keyboard.press("Escape");
  const quoteStart = selected.slice(0, 12);

  // The action: open the page's notes.
  await browser.keyboard.press("Alt+n");
  const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
  await expect(sidebar.showNotes).toHaveAttribute("aria-pressed", "true");
  await expect(sidebar.note(quoteStart)).toBeVisible();
  await expect(sidebar.notesTitle).toBeVisible();
  await expect(sidebar.exportNotes).toBeVisible();

  // The header's title and "Export" sit at the edges of the notes below,
  // not pushed towards the middle.
  const insets = await sidebar.headerInsets(browser, quoteStart);
  expect(Math.abs(insets.title)).toBeLessThanOrEqual(16);
  expect(Math.abs(insets.export)).toBeLessThanOrEqual(16);

  // The quote's colour bar is flush with the quote box's left edge: the
  // words start one bar and one gap (4 + 12 px) after it.
  const quoteInset = await sidebar.quoteTextInset(browser, quoteStart);
  expect(quoteInset).toBeGreaterThan(4);
  expect(quoteInset).toBeLessThanOrEqual(16);

  // Loaded again, the note shows as it was saved. A draft that is still on the
  // device would show it as not saved.
  await expect
    .poll(async () => (await extension.unsavedNotePages()).includes(PAGE))
    .toBe(false);
  await expect.poll(() => host.canLeave()).toBe(true);
  await extension.openWebsite(browser, PAGE);
  await browser.keyboard.press("Alt+n");
  await expect(sidebar.highlightInNote(quoteStart)).toBeVisible();

  // The controls of the note float over it on hover, so the card keeps no
  // empty row for them.
  const note = sidebar.note(quoteStart);
  await sidebar.notesTitle.hover();
  await evidence.capture("note-at-rest", note, { scale: 1 });
  const restHeight = (await note.boundingBox())?.height;
  const space = await sidebar.spaceAroundQuote(quoteStart);
  await note.hover();
  const actions = note.getByRole("button", { name: /actions/i }).first();
  await expect(actions).toBeVisible();
  await evidence.capture("note-hovered", note, { scale: 1 });
  // The line of the quote adds up to 6 px below it.
  expect(space.below - space.above).toBeLessThanOrEqual(6);
  expect((await note.boundingBox())?.height).toBe(restHeight);

  // On a note with a tag they stay above the tag, which stays usable.
  const tagName = `http-status-${crypto.randomUUID().slice(0, 6)}`;
  const picker = new ExtensionTagPickerPageObject(extension.inPage(browser));
  await actions.click();
  await sidebar.chooseNoteAction("Tag");
  await picker.createTag(tagName);
  await expect(picker.selectedTag(tagName)).toBeVisible();
  const [savedNote] = await extensionDb.query(PAGE_HIGHLIGHTS_SQL, params);
  await expect
    .poll(
      async () =>
        (
          await extensionDb.query(NOTE_TAGS_SQL, [
            signedInExtension.id,
            savedNote?.id,
            tagName,
          ])
        ).length,
    )
    .toBe(1);
  await picker.close();
  const tag = note.getByRole("button", { name: tagName }).first();
  await expect(tag).toBeVisible();
  await sidebar.notesTitle.hover();
  await note.hover();
  await expect(actions).toBeVisible();
  await evidence.capture("tagged-note-hovered", note, { scale: 1 });
  const [actionsBox, tagBox] = [
    await actions.boundingBox(),
    await tag.boundingBox(),
  ];
  if (!actionsBox || !tagBox)
    throw new Error("The actions or the tag has no box");
  expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(tagBox.y);
});
