import { test, type TestContext } from "vitest";
import { openPage } from "@/features/core/tests/test-posthog-page";

// The real entry of the website and its real privacy policy, with the real
// PostHog library. Only the servers behind it are doubles.
const SCRIPT = {
  contents: `
    import { createElement } from "react";
    import { createRoot } from "react-dom/client";
    import { BrowserRouter } from "react-router-dom";
    import { PrivacyPage } from "@/features/legal/ui/privacy";
    import "./website-analytics-main";
    if (location.pathname === "/privacy")
      createRoot(document.body.appendChild(document.createElement("main")))
        .render(createElement(BrowserRouter, null, createElement(PrivacyPage)));
  `,
  resolveDir: import.meta.dirname,
  env: {
    MODE: "production",
    VITE_MEMEX_PUBLIC_ORIGIN: "https://memex.garden",
    VITE_MEMEX_RELEASE_VERSION: "1.2.3",
    VITE_TEST_POSTHOG_PROJECT_KEY: `phc_${"TestOnly".repeat(5)}`,
  },
};
const COOKIELESS = "$posthog_cookieless";

async function openWebsite(
  onTestFinished: TestContext["onTestFinished"],
  country: string,
  path = "/",
) {
  const app = await openPage(onTestFinished, {
    script: SCRIPT,
    country,
    url: `https://memex.garden${path}`,
  });
  const question = app.page.getByRole("complementary", {
    name: "Help us improve Memex?",
  });
  return { ...app, question };
}

test.concurrent(
  "asks a visitor from Europe, and connects the visit from a yes on",
  async ({ expect, onTestFinished }) => {
    const { question, reload, getIds, getNames, getStored } = await openWebsite(
      onTestFinished,
      "DE",
    );
    await question.waitFor();
    await expect
      .poll(() => getIds("$pageview"), { timeout: 8_000 })
      .toEqual([COOKIELESS]);
    expect(await getStored()).toEqual([]);
    await question.getByRole("button", { name: "Allow" }).click();
    await question.waitFor({ state: "detached" });
    await expect
      .poll(() => getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(2);
    const [, visitor] = getIds("$pageview");
    expect(visitor).not.toBe(COOKIELESS);
    await reload();
    await expect
      .poll(() => getIds("$pageview"), { timeout: 8_000 })
      .toEqual([COOKIELESS, visitor, visitor]);
    expect(await question.count()).toBe(0);
    expect(getNames()).not.toContain("$snapshot");
  },
  60_000,
);

test.concurrent(
  "counts nothing after a no, also on the next page",
  async ({ expect, onTestFinished }) => {
    const { page, question, reload, getEvents, getStored } = await openWebsite(
      onTestFinished,
      "DE",
    );
    await question.getByRole("button", { name: "No thanks" }).click();
    await question.waitFor({ state: "detached" });
    // What was counted before the answer may still arrive.
    await page.waitForTimeout(3_500);
    const before = getEvents().length;
    await reload();
    await page.locator("#save").click();
    await page.waitForTimeout(3_500);
    expect(getEvents()).toHaveLength(before);
    expect(await question.count()).toBe(0);
    expect(await getStored()).toEqual(["memex-product-analytics-choice"]);
  },
  60_000,
);

test.concurrent(
  "connects a visit from outside Europe without a question",
  async ({ expect, onTestFinished }) => {
    const { question, getIds } = await openWebsite(onTestFinished, "US");
    await expect
      .poll(() => getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(1);
    expect(getIds("$pageview")).not.toContain(COOKIELESS);
    expect(await question.count()).toBe(0);
  },
  60_000,
);

test.concurrent(
  "a visitor changes the answer in the privacy policy, and each page follows it",
  async ({ expect, onTestFinished }) => {
    const { page, question, reload, getIds, getEvents, getStored } =
      await openWebsite(onTestFinished, "US", "/privacy");
    const policy = page.getByRole("main").filter({ has: question });
    await policy.getByText("What this choice does not change").waitFor();
    // Below the topic that it belongs to, for a screen reader.
    await question.getByRole("heading", { level: 4 }).waitFor();
    await expect
      .poll(() => getIds("$pageview"), { timeout: 8_000 })
      .toHaveLength(1);
    expect(getIds("$pageview")).not.toContain(COOKIELESS);
    await question.getByRole("button", { name: "No thanks" }).click();
    await question.getByText("You chose “No thanks”").waitFor();
    // What was counted before the answer may still arrive.
    await page.waitForTimeout(3_500);
    expect(await getStored()).toEqual(["memex-product-analytics-choice"]);
    const before = getEvents().length;
    await reload();
    await question.getByText("You chose “No thanks”").waitFor();
    await page.waitForTimeout(3_500);
    expect(getEvents()).toHaveLength(before);

    await question.getByRole("button", { name: "Allow" }).click();
    await question.getByText("You chose “Allow”").waitFor();
    await reload();
    await question.getByText("You chose “Allow”").waitFor();
    await expect
      .poll(() => getEvents().length, { timeout: 8_000 })
      .toBeGreaterThan(before);
  },
  60_000,
);

test.concurrent(
  "the policy offers the choice once the account signs out in another tab",
  async ({ expect, onTestFinished }) => {
    const { page, question, reload } = await openWebsite(
      onTestFinished,
      "DE",
      "/privacy",
    );
    await question.waitFor();
    const signedIn = {
      "memex-memex-auth-token": { user: { id: "a" } },
      "memex-product-analytics-choice": {
        consent: "granted",
        decidedAt: new Date().toISOString(),
        account: { createdAt: Date.now(), analyticsId: "a".repeat(64) },
      },
    };
    await page.evaluate((stored) => {
      for (const [key, value] of Object.entries(stored))
        localStorage.setItem(key, JSON.stringify(value));
    }, signedIn);
    await reload();
    await page.getByText("What this choice does not change").waitFor();
    // The page looks up the country first.
    await page.waitForTimeout(1_000);
    expect(await question.count()).toBe(0);
    // A browser tells a page only of what another one changed.
    await page.evaluate((keys) => {
      const tab = document.body.appendChild(document.createElement("iframe"));
      for (const key of keys) tab.contentWindow!.localStorage.removeItem(key);
    }, Object.keys(signedIn));
    await question.waitFor();
  },
  60_000,
);
