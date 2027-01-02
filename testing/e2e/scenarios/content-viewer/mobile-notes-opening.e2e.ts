import { expect } from "e2e";
import { PHONE_VIEWPORT } from "../../page-objects/phone-dashboard-page-object.ts";
import { savePage, signInMobileHost, test } from "../../fixtures.ts";
import {
  addMobileHighlight,
  disconnectMobileWebViews,
  openMobileWebViews,
  waitForSidebarDownloads,
} from "../../mobile/webviews/fixtures.ts";
import { MobileWebViewsPageObject } from "../../page-objects/mobile-webviews-page-object.ts";

test("Mobile Notes opens and reopens with the full editor and cached notes", async ({
  app,
  browser,
  screen,
  accounts,
  evidence,
}) => {
  const account = await accounts.create();
  const saved = await savePage(
    account,
    "https://www.rfc-editor.org/rfc/rfc9309.html",
  );
  const quote = "This document specifies and extends";
  await addMobileHighlight(account, saved, quote);
  await signInMobileHost(app, browser, account);
  const reader = new MobileWebViewsPageObject(app, screen, browser);
  await openMobileWebViews(app, browser, saved);
  await expect(reader.articleHighlight(quote)).toBeVisible({ timeout: 30000 });

  // The article already shows the quote. Opening Notes must work even when
  // the connection drops before another copy can arrive.
  await waitForSidebarDownloads(browser);
  await disconnectMobileWebViews(browser);

  await expect(reader.phoneFooterButton("Notes")).toBeVisible();
  await app.screenshot("mobile-article-with-notes");

  for (const opening of ["first", "reopened"]) {
    await reader.observeNotesOpening();
    await reader.phoneFooterButton("Notes").click();
    await expect(reader.phonePanelField("Note editor")).toBeVisible();
    await expect(reader.saveNote).toBeVisible();
    await expect(reader.noteQuote(quote)).toBeVisible();
    await expect
      .poll(async () => {
        const sheet = await reader.phoneRouteSheet.boundingBox();
        return sheet && Math.round(sheet.y + sheet.height);
      })
      .toBe(PHONE_VIEWPORT.height);
    // A stationary pointer can land on the quote as the sheet slides under it.
    await reader.openNoteReference.hover();
    await app.screenshot(`notes-${opening}`);
    await expect(reader.noteTimestamp).toBeHidden();
    expect(await reader.notesOpeningStates()).toEqual(["expanded"]);
    await evidence.capture(`notes-${opening}`, reader.phoneRouteSheet, {
      layout: true,
      scale: 1,
      measure: {
        editor: reader.phonePanelField("Note editor"),
        save: reader.saveNote,
        quote: reader.openNoteReference,
      },
    });
    await reader.phoneRouteSheet.press("Escape");
    await expect(reader.phoneRouteSheet).toBeHidden();
  }
});
