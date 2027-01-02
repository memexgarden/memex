import { expect } from "e2e";
import { savePage, signInMobileHost, test } from "../../fixtures.ts";
import {
  addMobileHighlight,
  openMobileWebViews,
} from "../../mobile/webviews/fixtures.ts";
import { MobileWebViewsPageObject } from "../../page-objects/mobile-webviews-page-object.ts";

// Two phrases within the same paragraph of the recorded RFC 9309 abstract.
const quotes = [
  "This document specifies and extends",
  "method originally defined by Martijn Koster",
] as const;

test(
  "Mobile WebViews keep highlights on the article and color bars beside quotes when Notes reopens",
  { timeout: 90000 },
  async ({ app, browser, screen, accounts }) => {
    const account = await accounts.create();
    const saved = await savePage(
      account,
      "https://www.rfc-editor.org/rfc/rfc9309.html",
    );
    for (const quote of quotes) await addMobileHighlight(account, saved, quote);
    await signInMobileHost(app, browser, account);
    const reader = new MobileWebViewsPageObject(app, screen, browser);
    await openMobileWebViews(app, browser, saved);

    for (const quote of quotes) {
      await expect(reader.articleHighlight(quote)).toBeVisible({
        timeout: 30000,
      });
    }
    await reader.articleHighlight(quotes[0]).click();
    await expect(reader.noteQuote(quotes[0])).toBeVisible({ timeout: 20000 });
    await reader.closePhoneRouteSheet();

    await reader.phoneFooterButton("Notes").click();
    for (const quote of quotes) {
      await expect(reader.noteQuote(quote)).toBeVisible({ timeout: 20000 });
    }
    await app.screenshot("reopened-note-quotes");
    for (const quote of quotes) {
      expect(await reader.noteQuoteAppearance(quote)).toEqual({
        hasColorBar: true,
        hasTextFill: false,
      });
    }
    await reader.closePhoneRouteSheet();
    for (const quote of quotes) {
      await expect(reader.articleHighlight(quote)).toBeVisible();
    }
  },
);
