import { expect } from "e2e";
import { denyNextCopyCommand } from "../../fixtures-clipboard.ts";
import { openAsHostedMemex } from "../../fixtures-hosted.ts";
import { test } from "../../fixtures.ts";
import { UsageDataPageObject } from "../../page-objects/usage-data-page-object.ts";
import { WebsitePricingPageObject } from "../../page-objects/website-pricing-page-object.ts";

test("both Self host links open the rates and copy the server command", async ({
  app: local,
  browser,
  screen,
  evidence,
}) => {
  const { app } = await openAsHostedMemex(local, browser);
  const pricing = new WebsitePricingPageObject(screen, browser);
  const command = "curl -fsSL https://memex.garden/install.sh | sh";
  await app.open("/");
  await new UsageDataPageObject(screen).refuse();
  await expect(pricing.tab("We host")).toHaveAttribute("aria-selected", "true");
  await pricing.selfHostLinks.first().click();
  await expect(pricing.tab("Self-hosted")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(pricing.command).toBeVisible();
  await expect(pricing.command).toHaveValue(command);
  await expect.poll(() => pricing.selfHostedInView()).toBe(true);
  const receipt = await pricing.receipt.boundingBox();
  const rates = await pricing.panel.boundingBox();
  expect(
    receipt &&
      rates &&
      (receipt.y + receipt.height <= rates.y ||
        receipt.x + receipt.width <= rates.x),
  ).toBe(true);
  await pricing.panel.scrollIntoView();
  await evidence.capture("self-host-install", pricing.panel);
  await pricing.command.click();
  await evidence.capture("self-host-command-focus", pricing.panel);
  await pricing.copy.hover();
  await evidence.capture("self-host-copy-hover", pricing.panel);
  await browser.keyboard.press("Tab");
  await expect(pricing.copy).toBeFocused();
  await denyNextCopyCommand(browser);
  await browser.keyboard.press("Enter");
  await expect(pricing.copyError).toBeVisible();
  await expect(pricing.copyError).toContainText(
    "Couldn’t copy. Select the command and copy it manually.",
  );
  await expect(pricing.command).toHaveValue(command);
  await pricing.copyError.scrollIntoView();
  await evidence.capture("self-host-copy-blocked", pricing.panel);
  await pricing.copy.click();
  await expect(pricing.copied).toBeVisible();
  await expect(pricing.copyError).toBeHidden();
  await expect.poll(() => pricing.readClipboard()).toBe(command);
  await evidence.capture("self-host-copied", pricing.panel);
  await pricing.tab("We host").click();
  await expect(pricing.tab("We host")).toHaveAttribute("aria-selected", "true");
  await expect(pricing.command).not.toBeVisible();
  await pricing.selfHostLinks.last().click();
  await expect(pricing.command).toBeVisible();
  await expect.poll(() => pricing.selfHostedInView()).toBe(true);
  await pricing.pricingLink.click();
  await expect(pricing.tab("We host")).toHaveAttribute("aria-selected", "true");
  await pricing.tab("Self-hosted").click();
  await expect(pricing.command).toBeVisible();
  await pricing.pricingLink.click();
  await expect(pricing.tab("We host")).toHaveAttribute("aria-selected", "true");
});
