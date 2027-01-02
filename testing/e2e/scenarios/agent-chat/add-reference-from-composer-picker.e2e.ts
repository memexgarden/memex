import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { signIn, test } from "../../fixtures.ts";
import { AskChatPageObject } from "../../page-objects/ask-chat-page-object.ts";

// Real public pages; titles come from the saved pages.
const TARDIGRADE = "https://en.wikipedia.org/wiki/Tardigrade";
const PHOTOSYNTHESIS = "https://en.wikipedia.org/wiki/Photosynthesis";

// The send half needs a finished answer, which local stacks cannot give yet
// (Provider MCP upstream must be HTTPS); these cases cover the composer.
describe("add a saved page to the Ask composer", () => {
  test("picks a saved page, and the composer shows it as a reference", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const seeded = await accounts.seeded("library");
    const tardigrade = seeded.page(TARDIGRADE);
    await signIn(app, browser, seeded.account);
    const ask = new AskChatPageObject(app, screen, browser);
    await ask.goto();
    await expect(ask.referenceChips).toHaveCount(0);

    await ask.addReference(tardigrade!.title!);

    await expect(ask.referencePicker).toBeHidden();
    await expect(ask.referenceChip(tardigrade!.title!)).toBeVisible();
    await expect(ask.referenceChips).toHaveCount(1);
  });

  test("keeps blank paragraphs after a reference when focus changes", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const seeded = await accounts.seeded("library");
    const title = seeded.page(TARDIGRADE)!.title!;
    await signIn(app, browser, seeded.account);
    const ask = new AskChatPageObject(app, screen, browser);
    await ask.goto();
    await ask.addReference(title);
    await expect(ask.referenceChip(title)).toBeVisible();

    const field = ask.messageField;
    await field.press("Control+End");
    for (let i = 0; i < 3; i++) await field.press("Shift+Enter");
    await field.pressSequentially("Please fact check each claim");
    await expect(field).toBeFocused();
    await evidence.capture("draft-focused", field, { scale: 1 });
    const focused = await ask.draftParagraphs();
    expect(focused).toHaveLength(4);
    expect(focused.slice(1).map((p) => p.text)).toEqual([
      "",
      "",
      "Please fact check each claim",
    ]);
    const { height, top } = focused[0]!;
    expect(height).toBeGreaterThan(0);
    for (const [index, paragraph] of focused.entries()) {
      expect(paragraph.height).toBe(height);
      expect(paragraph.top).toBe(top + index * height);
    }

    await field.press("Tab");
    await expect(field).not.toBeFocused();
    await evidence.capture("draft-blurred", field, { scale: 1 });
    expect(await ask.draftParagraphs()).toEqual(focused);
    await field.focus();
    await expect(field).toBeFocused();
    expect(await ask.draftParagraphs()).toEqual(focused);
  });

  test("adds two pages as two references", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const seeded = await accounts.seeded("library");
    const tardigrade = seeded.page(TARDIGRADE);
    const photosynthesis = seeded.page(PHOTOSYNTHESIS);
    await signIn(app, browser, seeded.account);
    const ask = new AskChatPageObject(app, screen, browser);
    await ask.goto();

    await ask.addReference(tardigrade!.title!);
    await ask.addReference(photosynthesis!.title!);

    await expect(ask.referenceChip(tardigrade!.title!)).toBeVisible();
    await expect(ask.referenceChip(photosynthesis!.title!)).toBeVisible();
    await expect(ask.referenceChips).toHaveCount(2);
  });
});
