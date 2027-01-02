import { expect, test } from "vitest";
import {
  DEVICES,
  MESSAGE_TEST_TIMEOUT_MS,
  openMessagePage,
} from "./test-message-page";

declare const showNotice: (title: string) => void;

const NOTICE = "ChatGPT is disconnected";

test.each(DEVICES)(
  "keeps a message above the tooltip of the button behind it at $width px",
  async (device) => {
    const page = await openMessagePage(device);
    await page.evaluate((title) => showNotice(title), NOTICE);
    const message = page.getByRole("dialog", { name: NOTICE });
    // A hover waits until the message has slid in.
    await message.hover();

    await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "Sort", exact: true }).focus();

    const tooltip = page.getByText("Best", { exact: true });
    await tooltip.waitFor();
    const over = (await tooltip.boundingBox())!;
    const box = (await message.boundingBox())!;
    const position = {
      x: over.x + over.width / 2 - box.x,
      y: over.y + over.height / 2 - box.y,
    };
    expect(position.x).toBeGreaterThan(0);
    expect(position.x).toBeLessThan(box.width);
    expect(position.y).toBeGreaterThan(0);
    expect(position.y).toBeLessThan(box.height);
    // A hover needs the message to be on top at that point.
    await message.hover({ position, timeout: 2_000 });
  },
  MESSAGE_TEST_TIMEOUT_MS,
);

test.each(DEVICES)(
  "keeps the tooltip of a button in a confirmation above it at $width px",
  async (device) => {
    const page = await openMessagePage(device);
    await page.getByRole("button", { name: "Open Delete view" }).click();
    await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "What is deleted?" }).focus();

    await page
      .getByText("Deletes only the view", { exact: true })
      .hover({ timeout: 2_000 });
  },
  MESSAGE_TEST_TIMEOUT_MS,
);
