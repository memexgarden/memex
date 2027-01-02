import { describe, expect, test } from "vitest";
import { WebFetchFailedError } from "../types";
import {
  URL,
  paragraphs,
  html,
  article,
  fetched,
  createRetrieval,
} from "./test-page-content-retrieval";

describe("a page with a browser copy", () => {
  const browserHtml = article;

  test("is the fetched page when both copies have the same text", async () => {
    const backend = createRetrieval({ origin: fetched() });

    await expect(backend.retrieve({ browserHtml })).resolves.toMatchObject({
      kind: "public",
    });
    expect(backend.summaries).toMatchObject([
      { winner: "origin", hadBrowserCopy: true, proseContainment: 1 },
    ]);
    expect(backend.states).toHaveLength(1);
  });

  test("is the fetched page when the site has a script before its body", async () => {
    const page = article.replace("<body>", "<script>start()</script><body>");
    const backend = createRetrieval({ origin: fetched({ html: page }) });

    await expect(
      backend.retrieve({ browserHtml: page }),
    ).resolves.toMatchObject({ kind: "public" });
  });

  test("is a personal copy when the fetched page has other text", async () => {
    const backend = createRetrieval({
      origin: fetched({ html: html(paragraphs(20, 30)) }),
    });

    await expect(backend.retrieve({ browserHtml })).resolves.toMatchObject({
      winner: "browser_personal",
      html: expect.stringContaining("word0x0"),
      sourceHtml: browserHtml,
      evidence: { reasonCode: "content_mismatch", proseContainment: 0 },
    });
    expect(backend.providerCalls).toEqual([]);
  });

  test.each([
    ["same_page_complete", undefined, "passed"],
    ["missing_main_content", "browser_personal", "content_mismatch"],
    ["different_or_blocked_page", "browser_personal", "wrong_page"],
  ])(
    "asks about copies that share half of the text: %s",
    async (copyDecision, winner, originOutcome) => {
      const backend = createRetrieval({
        origin: fetched({ html: html(paragraphs(0, 6)) }),
        copyDecision,
      });

      const result = await backend.retrieve({ browserHtml });

      expect("winner" in result ? result.winner : undefined).toBe(winner);
      expect(backend.summaries).toMatchObject([
        { originOutcome, jevGreyZoneDecision: copyDecision },
      ]);
      expect(backend.states[0]).toMatchObject({
        scoreBasis: "prose",
        browserOnlyText: expect.stringContaining("word6x0"),
      });
    },
  );

  test("does not accept the fetched page when the page check rejects it", async () => {
    const backend = createRetrieval({
      origin: fetched(),
      decisions: ["wrong_page", "usable"],
    });

    await expect(backend.retrieve({ browserHtml })).resolves.toMatchObject({
      winner: "browser_personal",
      evidence: { reasonCode: "wrong_page" },
    });
  });

  test("does not accept a redirect to the home page, but a save by URL does", async () => {
    const origin = fetched({ url: "https://example.com/" });

    await expect(
      createRetrieval({ origin }).retrieve({ browserHtml }),
    ).resolves.toMatchObject({ winner: "browser_personal" });
    await expect(createRetrieval({ origin }).retrieve()).resolves.toMatchObject(
      { kind: "public" },
    );
  });

  test("needs the provider when the browser copy has no readable text", async () => {
    const options = {
      origin: new WebFetchFailedError("Forbidden", 403, "origin"),
      decisions: ["uncertain", "usable"],
    };

    await expect(
      createRetrieval({
        ...options,
        provider: [fetched({ title: "Provider" })],
      }).retrieve({ browserHtml }),
    ).resolves.toMatchObject({ content: { title: "Provider" } });
    const result = await createRetrieval({
      ...options,
      provider: [new WebFetchFailedError("Provider down", 500, "provider")],
    }).retrieve({ browserHtml });
    expect(result).toMatchObject({ winner: "browser_personal" });
    expect(result).toHaveProperty("html", undefined);
  });

  test("is rejected when the browser copy is an access barrier", async () => {
    const backend = createRetrieval({
      origin: new WebFetchFailedError("Forbidden", 403, "origin"),
      decisions: ["blocked"],
    });

    await expect(backend.retrieve({ browserHtml })).rejects.toMatchObject({
      message: "The site blocked access to this page",
      reasonCode: "blocked",
    });
  });

  describe("on a server without a key for the page check", () => {
    const paywall = (data: object) =>
      `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

    test("is the fetched page when it has the text of the browser copy", async () => {
      const backend = createRetrieval({
        origin: fetched(),
        hasNoPageCheckKey: true,
      });

      await expect(backend.retrieve({ browserHtml })).resolves.toMatchObject({
        kind: "public",
      });
      expect(backend.summaries).toMatchObject([{ winner: "origin" }]);
      expect(backend.reports).toEqual([]);
    });

    const shortPage = html(
      `<p>${"Please confirm that you are a person. ".repeat(7)}</p>`,
    );
    test.each([
      [
        "the server cannot read the page",
        new WebFetchFailedError("Forbidden", 403, "origin"),
        browserHtml,
      ],
      [
        "the fetched page has other text",
        fetched({ html: html(paragraphs(20, 30)) }),
        browserHtml,
      ],
      [
        "the copies share half of the text",
        fetched({ html: html(paragraphs(0, 6)) }),
        browserHtml,
      ],
      [
        "the page says that it has a paywall",
        fetched({
          html: html(
            paragraphs(0, 10),
            paywall({ isAccessibleForFree: false }),
          ),
        }),
        browserHtml,
      ],
      [
        "the page lacks the article that it declares",
        fetched({
          html: html(
            paragraphs(0, 10),
            paywall({ articleBody: paragraphs(20, 30) }),
          ),
        }),
        browserHtml,
      ],
      [
        "both copies are as short as an access barrier",
        fetched({ html: shortPage }),
        shortPage,
      ],
    ])("is the private copy of its user when %s", async (_, origin, sent) => {
      const backend = createRetrieval({ origin, hasNoPageCheckKey: true });

      await expect(
        backend.retrieve({ browserHtml: sent }),
      ).resolves.toMatchObject({
        kind: "personal",
        winner: "browser_unchecked",
        html: expect.stringContaining("<p"),
        evidence: { type: "self-hosted-browser-copy" },
      });
      await expect(
        backend.retrieve({ browserHtml: sent, userId: null }),
      ).rejects.toThrow("Authentication required for a personal page copy");
    });
  });

  test("does not hide another failure of the page check", async () => {
    const backend = createRetrieval({
      origin: fetched({ html: browserHtml }),
      decisions: ["not a decision"],
    });

    await expect(backend.retrieve({ browserHtml })).rejects.toThrow(
      "Page content validation is unavailable",
    );
  });
});
