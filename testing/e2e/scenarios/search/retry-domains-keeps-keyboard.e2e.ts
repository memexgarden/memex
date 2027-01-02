import { expect } from "e2e";
import { failDomainReads, signIn, test } from "../../fixtures.ts";
import { FilterSidebarPageObject } from "../../page-objects/filter-sidebar-page-object.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";

test("a retry of the domains with the keyboard stays in the Domains filter", async ({
  app,
  browser,
  screen,
  accounts,
}) => {
  await signIn(app, browser, await accounts.create());
  const domains = await failDomainReads(browser);
  const sidebar = new FilterSidebarPageObject(app, screen);
  await new LibraryPageObject(app, screen).goto();
  await sidebar.openFilters();
  await sidebar.expandFilter("Domains");
  await expect(sidebar.retryDomainsButton).toBeVisible();
  await domains.restore();

  await sidebar.retryDomainsButton.press("Enter");

  // The button is gone, and Tab goes on from the same place.
  await expect(sidebar.retryDomainsButton).toBeHidden();
  await browser.keyboard.press("Tab");
  await expect(sidebar.domainSearchField).toBeFocused();
});
