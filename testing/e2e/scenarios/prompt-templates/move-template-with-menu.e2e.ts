import { expect } from "e2e";
import { signIn, test } from "../../fixtures.ts";
import { AskChatPageObject } from "../../page-objects/ask-chat-page-object.ts";
import { PromptTemplateMoveMenuPageObject } from "../../page-objects/prompt-template-move-menu-page-object.ts";
import { PromptTemplatesPageObject } from "../../page-objects/prompt-templates-page-object.ts";

// Built-in templates of a new account, in their first order.
const FIRST = "Summarize page";
const SECOND = "Brainstorm follow-ups";
const THIRD = "Extract facts";

test("a person who cannot drag moves a template with the keyboard and on a phone", async ({
  app,
  browser,
  screen,
  accounts,
  backend,
  evidence,
}) => {
  const account = await accounts.create();
  await signIn(app, browser, account);
  const ask = new AskChatPageObject(app, screen, browser);
  const templates = new PromptTemplatesPageObject(screen);
  const menu = new PromptTemplateMoveMenuPageObject(screen);
  const { rows } = templates;
  const storedOrder = async () =>
    (
      await backend.rows<{ data: { title: string; orderPos: number } }>(
        account,
        "user_prompt_templates",
        { select: "data" },
      )
    )
      .toSorted((a, b) => a.data.orderPos - b.data.orderPos)
      .map(({ data }) => data.title);
  await ask.goto();
  await expect(rows.nth(0)).toContainText(FIRST);

  const button = menu.buttonIn(templates.template(FIRST));
  await templates.template(FIRST).hover();
  await button.press("Enter");
  await expect(menu.item("Move up")).toBeDisabled();
  await evidence.capture("menu-desktop", undefined, { layout: true });
  await menu.item("Move down").press("Enter");

  await expect(rows.nth(0)).toContainText(SECOND);
  // The first change stored the built-in templates as rows of the account.
  await templates.template(FIRST).hover();
  await button.press("Enter");
  await menu.item("Move down").press("Enter");
  await expect(rows.nth(2)).toContainText(FIRST);
  // The keyboard stays on the button for the next move.
  await expect(button).toBeFocused();
  await expect.poll(storedOrder).toEqual([SECOND, THIRD, FIRST]);

  await browser.setViewport({ width: 390, height: 844 });
  await button.click();
  await evidence.capture("menu-phone", undefined, { layout: true });
  await menu.item("Move up").click();

  await expect(rows.nth(1)).toContainText(FIRST);
  await expect.poll(storedOrder).toEqual([SECOND, FIRST, THIRD]);

  await browser.reload();
  await expect(rows.nth(1)).toContainText(FIRST);
  await expect(rows.nth(2)).toContainText(THIRD);
});
