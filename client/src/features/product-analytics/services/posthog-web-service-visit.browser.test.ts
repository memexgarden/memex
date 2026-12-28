import { test } from "vitest";
import {
  ACCOUNT_CODE,
  agreed,
  COUNTED,
  MARKER,
  openPage,
  PAUSED,
  useSavedContent,
} from "@/features/core/tests/test-posthog-page";
import type { AnalyticsAccess } from "./types";

const COOKIELESS = "$posthog_cookieless";
/** Of an account outside Europe that gave no answer yet. */
const CONNECTED = {
  mode: "identified",
  analyticsId: ACCOUNT_CODE,
  endsAt: Date.now() + 10 * 60_000,
  isRecorded: false,
} satisfies AnalyticsAccess;

test.concurrent(
  "joins a visit to the account that the visitor creates, and records only after a yes",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess({ mode: "visitor" });
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(1);
    const [visitor] = app.getIds("$pageview");
    // Another page of the same visit, on which the person then signs up.
    await app.reload();
    await app.applyAccess({ mode: "visitor" });
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toEqual([visitor, visitor]);
    await app.applyAccess({ mode: "paused", keepsVisitor: true });
    await app.applyAccess(CONNECTED);
    await useSavedContent(app.page);
    await expect
      .poll(() => app.getIds("$autocapture"), { timeout: 8_000 })
      .toContain(ACCOUNT_CODE);
    const identified = app
      .getEvents()
      .find(({ event }) => event === "$identify");
    expect(identified?.properties).toMatchObject({
      distinct_id: ACCOUNT_CODE,
      $anon_distinct_id: visitor,
    });
    expect(app.getNames()).not.toContain("$snapshot");

    await app.applyAccess(agreed());
    await app.page.locator("#save").click();
    await expect.poll(app.getNames, { timeout: 8_000 }).toContain("$snapshot");
    // The next person at this browser is somebody else.
    await app.applyAccess(PAUSED);
    expect(await app.getStored()).toEqual([]);
    // What was queued before may still arrive.
    await app.page.waitForTimeout(3_500);
    const before = app.getEvents().length;
    await app.applyAccess({ mode: "visitor" });
    await app.page.locator("#note").pressSequentially("changes the page");
    await app.page.locator("#save").click();
    // Longer than the recorder waits before it sends.
    await app.page.waitForTimeout(3_500);
    const next = app.getEvents().slice(before);
    expect(next.length).toBeGreaterThan(0);
    // The recorder is loaded by now, but this person did not agree.
    expect(next.map(({ event }) => event)).not.toContain("$snapshot");
    for (const { properties } of next)
      expect([visitor, ACCOUNT_CODE]).not.toContain(properties.distinct_id);
    expect(
      app.requests
        .map(({ url, body }) => `${url}\n${body}`)
        .join("\n")
        .toLowerCase(),
    ).not.toContain(MARKER);
  },
  60_000,
);

test.concurrent(
  "counts the page of a yes for the visitor who gave it, once",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess(COUNTED);
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toEqual([COOKIELESS]);
    await app.applyAccess({ mode: "visitor" });
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(2);
    const [, visitor] = app.getIds("$pageview");
    expect(visitor).not.toBe(COOKIELESS);
    await app.applyAccess({ mode: "paused", keepsVisitor: true });
    await app.applyAccess(agreed());
    await app.page.locator("#save").click();
    await expect
      .poll(() => app.getIds("$autocapture"), { timeout: 8_000 })
      .toEqual([ACCOUNT_CODE]);
    expect(app.getIds("$pageview")).toEqual([COOKIELESS, visitor]);
  },
  60_000,
);

test.concurrent(
  "keeps the visit when the person signs in while the library loads",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess({ mode: "visitor" });
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(1);
    const [visitor] = app.getIds("$pageview");
    await app.reload();
    await app.applyAccess(
      { mode: "visitor" },
      { mode: "paused", keepsVisitor: true },
      CONNECTED,
    );
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(2);
    await expect
      .poll(
        () =>
          app.getEvents().find(({ event }) => event === "$identify")
            ?.properties,
        { timeout: 8_000 },
      )
      .toMatchObject({
        distinct_id: ACCOUNT_CODE,
        $anon_distinct_id: visitor,
      });
    // Nothing belongs to a third person.
    const ids = app.getEvents().map(({ properties }) => properties.distinct_id);
    expect([...new Set(ids)].sort()).toEqual([visitor, ACCOUNT_CODE].sort());
  },
  60_000,
);

test.concurrent(
  "sends nothing under the account before when the account changes while the library loads",
  async ({ expect, onTestFinished }) => {
    const next = "b".repeat(64);
    const app = await openPage(onTestFinished);
    await app.applyAccess(CONNECTED);
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(1);
    // What was queued before may still arrive.
    await app.page.waitForTimeout(3_500);
    const before = app.getEvents().length;
    await app.reload();
    await app.applyAccess(CONNECTED, PAUSED, {
      ...CONNECTED,
      analyticsId: next,
    });
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(2);
    const ids = app
      .getEvents()
      .slice(before)
      // The account before left its page with the reload.
      .filter(({ event }) => event !== "$pageleave")
      .map(({ properties }) => properties.distinct_id);
    expect(ids).toContain(next);
    expect(ids).not.toContain(ACCOUNT_CODE);
  },
  60_000,
);

test.concurrent(
  "forgets the visitor when a later page must ask first",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess({ mode: "visitor" });
    await expect
      .poll(() => app.getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(1);
    const [visitor] = app.getIds("$pageview");
    expect(await app.getStored()).not.toEqual([]);
    // What was queued before may still arrive.
    await app.page.waitForTimeout(3_500);
    const before = app.getEvents().length;
    await app.reload();
    await app.applyAccess(COUNTED);
    expect(await app.getStored()).toEqual([]);
    await app.page.locator("#save").click();
    await app.page.waitForTimeout(3_500);
    const ids = app
      .getEvents()
      .slice(before)
      // The visitor left the page before with the reload.
      .filter(({ event }) => event !== "$pageleave")
      .map(({ properties }) => properties.distinct_id);
    expect(ids).not.toContain(visitor);
    expect(ids).toContain(COOKIELESS);
    expect(await app.getStored()).toEqual([]);
  },
  60_000,
);
