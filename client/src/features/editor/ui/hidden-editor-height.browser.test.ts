import { expect, test } from "vitest";
import {
  DEVICES,
  MESSAGE_TEST_TIMEOUT_MS,
  openMessagePage,
} from "@/features/in-page-ui/ui/error-box/test-message-page";

declare const shownHeights: number[];

test(
  "takes its height at once when its view shows again, so a list keeps its place",
  async () => {
    const page = await openMessagePage(DEVICES[0]);
    await page.getByRole("button", { name: "Open Note editor" }).click();
    const editor = page.locator("[contenteditable=true]");
    await editor.click();
    for (const line of ["Main jet", "Idle jet", "Choke"]) {
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
    }
    const readHeight = async () =>
      (await page.locator("#view").boundingBox())?.height;
    const height = await readHeight();
    const toggle = page.getByRole("button", { name: "Hide or show" });

    await toggle.click();
    await editor.waitFor({ state: "detached" });
    await toggle.click();
    await editor.waitFor({ state: "visible" });

    expect(await page.evaluate(() => shownHeights.at(-1))).toBe(height);
    expect(await editor.innerText()).toContain("Idle jet");
    expect(await readHeight()).toBe(height);
  },
  MESSAGE_TEST_TIMEOUT_MS,
);
