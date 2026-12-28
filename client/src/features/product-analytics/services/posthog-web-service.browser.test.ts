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

test.concurrent(
  "sends a recording and clicks without anything that was saved",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess(agreed());
    await useSavedContent(app.page);
    await app.capture({
      name: "item_saved",
      content_type: "article",
      title: MARKER,
    });
    await expect
      .poll(app.getNames, { timeout: 8_000 })
      .toEqual(
        expect.arrayContaining([
          "$snapshot",
          "$pageview",
          "$autocapture",
          "$rageclick",
          "$dead_click",
          "$identify",
          "item_saved",
        ]),
      );

    const sent = app.requests
      .map(({ url, body }) => `${url}\n${body}`)
      .join("\n");
    expect(sent.toLowerCase()).not.toContain(MARKER);
    expect(sent).toContain('"https://memex.garden/read/:hidden"');
    expect(sent).not.toContain("utm_");

    const events = app.getEvents();
    const recorded = events
      .filter(({ event }) => event === "$snapshot")
      .flatMap(
        ({ properties }) => properties.$snapshot_data as { type: number }[],
      );
    // The page's structure, and changes to it.
    expect(recorded.map(({ type }) => type)).toEqual(
      expect.arrayContaining([2, 3, 4]),
    );
    // Console output, network requests and canvas pictures have other types.
    expect(recorded.filter(({ type }) => type === 6)).toEqual([]);
    const recording = JSON.stringify(recorded);
    expect(recording).toContain("***** *****");
    // The names that the replay needs, also from a layer and with signs.
    expect(recording).toContain('"class":"card"');
    expect(recording).toContain('"class":"md:w-1/2"');
    // The interface of the extension is a box of the same size.
    expect(recording).not.toContain('"tagName":"menu"');
    expect(
      events
        .filter(({ event }) => event === "$autocapture")
        .map(({ properties }) => properties.control),
    ).toEqual(expect.arrayContaining(["unnamed button", "Save"]));
    expect(
      new Set(events.map(({ properties }) => properties.distinct_id)),
    ).toContain(ACCOUNT_CODE);
  },
  40_000,
);

test.concurrent(
  "before a choice, counts without an ID, storage or a recording",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess(COUNTED);
    await useSavedContent(app.page);
    await expect
      .poll(app.getNames, { timeout: 8_000 })
      .toEqual(expect.arrayContaining(["$pageview", "$autocapture"]));

    expect(await app.getStored()).toEqual([]);
    const sent = app.requests
      .map(({ url, body }) => `${url}\n${body}`)
      .join("\n");
    expect(sent.toLowerCase()).not.toContain(MARKER);
    for (const { event, properties } of app.getEvents()) {
      expect(event).not.toBe("$snapshot");
      expect(properties).toMatchObject({
        $cookieless_mode: true,
        distinct_id: "$posthog_cookieless",
      });
      expect(properties.$device_id ?? null).toBeNull();
      expect(properties.$session_id ?? null).toBeNull();
    }
  },
  40_000,
);

test.concurrent(
  "follows a changed choice",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    await app.applyAccess(COUNTED);
    await app.applyAccess(agreed());
    await app.page.locator("#save").click();
    await expect
      .poll(app.getNames, { timeout: 8_000 })
      .toEqual(expect.arrayContaining(["$identify", "$snapshot"]));

    await app.applyAccess({ mode: "off" });
    expect(await app.getStored()).toEqual([]);
    // What was queued before the choice may still arrive.
    await app.page.waitForTimeout(3_500);
    const before = app.getEvents().length;
    await app.page.locator("#save").click();
    await app.capture({ name: "item_saved", content_type: "article" });
    await app.page.waitForTimeout(3_500);
    expect(app.getEvents()).toHaveLength(before);

    await app.applyAccess(COUNTED);
    await app.page.locator("#save").click();
    await expect
      .poll(() => app.getEvents().slice(before).length, { timeout: 8_000 })
      .toBeGreaterThan(0);
    for (const { properties } of app.getEvents().slice(before))
      expect(properties.distinct_id).toBe("$posthog_cookieless");
    expect(await app.getStored()).toEqual([]);
  },
  60_000,
);

test.concurrent(
  "stops in time on a page that stays open",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    const workOnPage = async () => {
      await app.page.locator("#note").pressSequentially("changes the page");
      await app.page.locator("#save").click();
      await app.capture({ name: "item_saved", content_type: "article" });
    };
    const expectNothingMore = async () => {
      // What was counted before the end may still arrive.
      await app.page.waitForTimeout(3_500);
      const before = app.getEvents().length;
      await workOnPage();
      await app.page.waitForTimeout(3_500);
      expect(app.getEvents()).toHaveLength(before);
      expect(await app.getStored()).toEqual([]);
    };
    const endsAt = Date.now() + 7_000;
    await app.applyAccess(agreed(endsAt));
    await workOnPage();
    await expect
      .poll(app.getNames, { timeout: 6_000 })
      .toEqual(expect.arrayContaining(["$snapshot", "item_saved"]));
    await app.page.waitForTimeout(endsAt - Date.now() + 500);
    await expectNothingMore();

    await app.applyAccess({ mode: "anonymous", endsAt: Date.now() + 1_000 });
    await app.page.waitForTimeout(1_000);
    await expectNothingMore();
  },
  60_000,
);

test.concurrent(
  "counts a page of a pause once it is known who uses it, but no page of a refusal",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished);
    const getPaths = () =>
      app
        .getEvents()
        .filter(({ event }) => event === "$pageview")
        .map(({ properties }) => properties.$pathname);
    const openPages = (...paths: string[]) =>
      app.page.evaluate((next) => {
        for (const path of next) history.pushState({}, "", path);
      }, paths);
    await app.applyAccess(COUNTED);
    await expect.poll(getPaths, { timeout: 8_000 }).toHaveLength(1);
    await app.applyAccess(PAUSED);
    await openPages("/pricing", "/dashboard");
    await app.page.waitForTimeout(3_500);
    expect(getPaths()).toHaveLength(1);
    await app.applyAccess(COUNTED);
    await expect.poll(getPaths, { timeout: 8_000 }).toHaveLength(2);
    expect(getPaths().at(-1)).toBe("/dashboard");

    await app.applyAccess({ mode: "off" });
    await openPages("/pricing");
    await app.applyAccess(COUNTED);
    await app.applyAccess(PAUSED);
    await openPages("/dashboard");
    await app.applyAccess({ mode: "off" });
    await app.applyAccess(COUNTED);
    await app.page.waitForTimeout(3_500);
    expect(getPaths()).toHaveLength(2);
  },
  60_000,
);

test.concurrent(
  "names the site before a visit, but not after a reload or on a self-hosted server",
  async ({ expect, onTestFinished }) => {
    const app = await openPage(onTestFinished, {
      url: "https://memex.garden/?utm_campaign=launch",
      referer: "https://news.example/post",
    });
    const lastPage = () =>
      app.getEvents().findLast(({ event }) => event === "$pageview")
        ?.properties;
    await app.applyAccess(COUNTED);
    await expect.poll(lastPage, { timeout: 8_000 }).toMatchObject({
      $referrer: "https://news.example",
      $referring_domain: "news.example",
      utm_campaign: "launch",
    });

    await app.page.evaluate(() =>
      Object.assign(window, { server: "self-hosted" }),
    );
    await app.page.evaluate(() => history.pushState({}, "", "/dashboard"));
    await expect
      .poll(lastPage, { timeout: 8_000 })
      .toMatchObject({ $pathname: "/dashboard" });
    expect(lastPage()).not.toHaveProperty("$referrer");

    // The browser still names the site, although the visit is an old one.
    await app.reload();
    expect(await app.page.evaluate(() => document.referrer)).not.toBe("");
    const before = app.getEvents().length;
    await app.applyAccess(COUNTED);
    await expect
      .poll(() => app.getEvents().length, { timeout: 8_000 })
      .toBeGreaterThan(before);
    expect(lastPage()).not.toHaveProperty("$referrer");
    expect(lastPage()).not.toHaveProperty("$referring_domain");
  },
  60_000,
);
