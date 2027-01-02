import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OpenRouterApiError } from "../../open-router/types";
import {
  imported,
  save,
  setUpQueue as setUp,
} from "./test-content-processing-queue";

const MINUTE = 60_000;
const noCredits = () =>
  new OpenRouterApiError(
    "Insufficient credits. Add more using https://openrouter.ai/settings/credits",
    402,
    "",
  );

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-30T12:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

test("new saves come before imports, and imports take turns", async () => {
  const { started, pass } = setUp([
    imported("a1", "import-a"),
    imported("a2", "import-a"),
    imported("a3", "import-a"),
    imported("b1", "import-b"),
    imported("b2", "import-b"),
    save("own"),
  ]);
  await pass(1_000);

  expect(started.filter((entry) => entry.endsWith(":enrichment"))).toEqual(
    ["own", "a1", "b1", "a2", "b2", "a3"].map((id) => `${id}:enrichment`),
  );
});

test("continues an interrupted item with its first open stage", async () => {
  const { started, pass, row } = setUp([
    save("cut-off", {
      indexing_status: "running",
      enrichment_status: "completed",
      auto_tagging_status: "pending",
    }),
    save("tagging", {
      indexing_status: "running",
      enrichment_status: "completed",
      auto_tagging_status: "running",
      auto_tagging_attempts: 3,
    }),
  ]);
  await pass(1_000);

  expect(started).toEqual([
    "cut-off:indexing",
    "cut-off:auto_tagging",
    "tagging:indexing",
  ]);
  expect(row("cut-off").overall_status).toBe("completed");
  expect(row("tagging")).toMatchObject({
    indexing_status: "completed",
    auto_tagging_status: "failed",
  });
});

test("a parked item stays where it is", async () => {
  const { started, pass, row } = setUp([
    save("parked", { overall_status: "queued" }),
  ]);
  await pass(60 * MINUTE);

  expect(started).toEqual([]);
  expect(row("parked").overall_status).toBe("queued");
});

test("the fetched items of a paused import wait until it goes on", async () => {
  const paused = new Set(["import-a"]);
  const { pass, row } = setUp(
    [imported("a1", "import-a"), imported("b1", "import-b")],
    { paused },
  );
  await pass(60 * MINUTE);
  expect(row("a1").enrichment_attempts).toBe(0);
  expect(row("b1").overall_status).toBe("completed");

  paused.clear();
  await pass(6 * MINUTE);
  expect(row("a1").overall_status).toBe("completed");
});

test("takes only as many items as it has places, and one at a time for a page", async () => {
  const { started, pass, readMostRunning } = setUp(
    [
      save("one", { content_entity_id: "same" }),
      save("two", { content_entity_id: "same" }),
      save("three"),
      save("four"),
    ],
    {
      concurrency: 2,
      work: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
    },
  );
  await pass(500);
  expect(started).toEqual(["one:enrichment", "three:enrichment"]);

  await pass(20_000);
  expect(readMostRunning()).toBe(2);
  expect(started).toHaveLength(8);
});

test("an item that a save still holds is taken when the save ends", async () => {
  const busy = new Set(["held"]);
  const { started, pass, row } = setUp([save("held")], { busy });
  await pass(500);
  busy.clear();
  expect(started).toEqual([]);

  await pass(1_000);
  expect(row("held").overall_status).toBe("completed");
});

test("an item whose wait ends while the queue looks for work is taken at once", async () => {
  const busy = new Set(["held"]);
  const { logic, pass, row } = setUp([save("held")], { busy, lookupMs: 10 });
  await pass(500);
  busy.clear();
  // Another save wakes the queue just before the wait of a second ends.
  await pass(505);
  logic.wake();

  await pass(1_000);
  expect(row("held").overall_status).toBe("completed");
});

test("without credits the queue waits, alerts once and loses no try", async () => {
  let hasCredits = false;
  const { alerts, awake, events, pass, row, started } = setUp(
    [save("first"), save("second")],
    {
      work: async ({ id }) => {
        if (hasCredits) return;
        events.get(id)!.onProviderFailure(noCredits());
        throw noCredits();
      },
    },
  );
  await pass(MINUTE);

  expect(started).toEqual(["first:enrichment"]);
  expect(row("first")).toMatchObject({
    overall_status: "running",
    enrichment_status: "pending",
    enrichment_error: null,
    enrichment_attempts: 0,
    last_error_message: null,
  });
  await pass(45 * MINUTE);
  expect(started.length).toBeLessThan(6);
  expect(alerts).toEqual([
    "Content processing waits because OpenRouter has no credits",
  ]);
  // The workers may sleep while nothing can run.
  expect(awake.at(-1)).toBe(false);

  hasCredits = true;
  await pass(20 * MINUTE);
  expect(row("first").overall_status).toBe("completed");
  expect(row("second").overall_status).toBe("completed");
});

test("an empty key of one user stops only the items of that user", async () => {
  const error = noCredits();
  error.usedUserKey = true;
  const { alerts, awake, events, pass, row } = setUp(
    [save("empty", { user_id: "own-key" }), save("other")],
    {
      work: async ({ id }) => {
        if (id !== "empty") return;
        events.get(id)!.onProviderFailure(error);
        throw error;
      },
    },
  );
  await pass(MINUTE);

  expect(row("empty").overall_status).toBe("running");
  expect(row("other").overall_status).toBe("completed");
  expect(alerts).toEqual([]);
  await pass(5 * 60 * MINUTE);
  expect(row("empty").overall_status).toBe("running");
  expect(awake.at(-1)).toBe(false);
});

test("a partly indexed item is indexed again after the credits return", async () => {
  let hasCredits = false;
  const { events, pass, row } = setUp(
    [save("partial", { enrichment_status: "completed" })],
    {
      work: async (stored) => {
        stored.result_payload = {
          indexing: hasCredits
            ? { outcome: "done" }
            : {
                outcome: "incomplete",
                embeddingIssue: { message: noCredits().message },
              },
        };
        if (!hasCredits) events.get(stored.id)!.onProviderFailure(noCredits());
      },
    },
  );
  await pass(MINUTE);
  expect(row("partial")).toMatchObject({
    overall_status: "running",
    indexing_status: "pending",
    result_payload: {},
  });

  hasCredits = true;
  await pass(15 * MINUTE);
  expect(row("partial")).toMatchObject({
    overall_status: "completed",
    result_payload: { indexing: { outcome: "done" } },
  });
});

test("a short outage is retried, and an item that never works fails", async () => {
  let tries = 0;
  const { pass, row } = setUp([save("short"), save("broken")], {
    work: async ({ id }) => {
      if (id === "broken") throw new Error("OpenRouter request timed out");
      tries += 1;
      if (tries === 1) throw new TypeError("fetch failed");
    },
  });
  await pass(30 * MINUTE);

  expect(row("short").overall_status).toBe("completed");
  expect(row("broken")).toMatchObject({
    overall_status: "failed",
    enrichment_attempts: 3,
    enrichment_error: "OpenRouter request timed out",
  });
});

test("a permanent failure is not repeated", async () => {
  const { pass, row, started } = setUp([save("bad")], {
    work: async () => {
      throw new Error("Overly large image");
    },
  });
  await pass(30 * MINUTE);

  expect(started).toEqual(["bad:enrichment"]);
  expect(row("bad").overall_status).toBe("failed");
});

test("a long outage pauses the queue and fails no item", async () => {
  let isDown = true;
  const items = Array.from({ length: 8 }, (_unused, index) => `item-${index}`);
  const { alerts, awake, pass, row } = setUp(
    items.map((id) => save(id)),
    {
      work: async () => {
        if (isDown) throw new Error("Qdrant request timed out after 30000ms");
      },
    },
  );
  await pass(MINUTE);
  const before = awake.length;
  await pass(3 * 60 * MINUTE);
  expect(awake.slice(before)).not.toContain(false);
  expect(items.map((id) => row(id).overall_status)).toEqual(
    items.map(() => "running"),
  );
  expect(new Set(alerts)).toEqual(
    new Set(["Content processing waits because a provider is down"]),
  );

  isDown = false;
  await pass(60 * MINUTE);
  expect(items.map((id) => row(id).overall_status)).toEqual(
    items.map(() => "completed"),
  );
});

test("an outage does not fail an item that waits alone", async () => {
  let isDown = true;
  const { pass, row } = setUp([save("alone")], {
    work: async () => {
      if (isDown) throw new TypeError("fetch failed");
    },
  });
  await pass(180 * MINUTE);
  expect(row("alone").overall_status).toBe("running");

  isDown = false;
  await pass(20 * MINUTE);
  expect(row("alone").overall_status).toBe("completed");
});

test("items that never work do not hold up later saves", async () => {
  const broken = ["broken-1", "broken-2"];
  const { add, pass, row } = setUp(
    broken.map((id) => save(id)),
    {
      work: async ({ id }) => {
        if (broken.includes(id))
          throw new Error("OpenRouter request timed out");
      },
    },
  );
  await pass(180 * MINUTE);
  add(save("later"));
  add(imported("import", "import-a"));
  await pass(60 * MINUTE);

  expect(row("later").overall_status).toBe("completed");
  expect(row("import").overall_status).toBe("completed");
  expect(broken.map((id) => row(id).overall_status)).toEqual([
    "failed",
    "failed",
  ]);
});

test("a success in the tagging does not end an outage of the search", async () => {
  const { add, pass, row } = setUp(
    [save("page", { enrichment_status: "completed" })],
    {
      work: async (_row, stage) => {
        if (stage === "indexing") throw new TypeError("fetch failed");
      },
    },
  );
  await pass(30 * MINUTE);
  for (const id of ["tags-1", "tags-2", "tags-3"]) {
    add(
      save(id, {
        enrichment_status: "completed",
        indexing_status: "completed",
        auto_tagging_status: "pending",
      }),
    );
    await pass(30 * MINUTE);
    expect(row(id).overall_status).toBe("completed");
  }

  expect(row("page").overall_status).toBe("running");
});

test("a partly indexed item keeps its tries in an outage of the search", async () => {
  let isDown = true;
  const error = new Error("OpenRouter request timed out");
  const { events, pass, row } = setUp([save("partial")], {
    work: async (stored, stage) => {
      if (stage !== "indexing") return;
      stored.result_payload = {
        indexing: isDown
          ? {
              outcome: "incomplete",
              embeddingIssue: { message: error.message },
            }
          : { outcome: "done" },
      };
      if (isDown) events.get(stored.id)!.onProviderFailure(error);
    },
  });
  await pass(120 * MINUTE);
  expect(row("partial").overall_status).toBe("running");

  isDown = false;
  await pass(20 * MINUTE);
  expect(row("partial")).toMatchObject({
    overall_status: "completed",
    result_payload: { indexing: { outcome: "done" } },
  });
});

test("an earlier failure of the analysis uses up no try of the indexing", async () => {
  let isAnalysisDown = true;
  const { add, pass, row } = setUp([save("page")], {
    work: async ({ id }, stage) => {
      if (stage === "indexing") throw new TypeError("fetch failed");
      if (id === "page" && isAnalysisDown) throw new TypeError("fetch failed");
    },
  });
  await pass(20 * MINUTE);
  add(save("other", { indexing_status: "skipped" }));
  await pass(MINUTE);
  expect(row("other").overall_status).toBe("completed");

  isAnalysisDown = false;
  await pass(120 * MINUTE);
  expect(row("page")).toMatchObject({
    overall_status: "running",
    enrichment_status: "completed",
  });
});

test("indexing that runs again after an analysis uses up no try", async () => {
  let runs = 0;
  let failedIndexing = false;
  const { pass, row } = setUp([save("page")], {
    work: async ({ indexing_attempts: tries }, stage) => {
      if (stage === "enrichment") {
        runs += 1;
        if (runs < 3) throw new TypeError("fetch failed");
      } else if (stage === "indexing" && !failedIndexing) {
        expect(tries).toBe(1);
        failedIndexing = true;
        throw new TypeError("fetch failed");
      }
    },
  });
  row("page").indexing_attempts = 2;
  await pass(30 * MINUTE);
  expect(row("page")).toMatchObject({
    overall_status: "completed",
    indexing_attempts: 2,
  });
});

test("an earlier failure of the tagging does not slow down the queue after an outage", async () => {
  let isDown = false;
  let running = 0;
  let mostRunning = 0;
  const { add, pass, row } = setUp(
    [
      save("tags", {
        enrichment_status: "completed",
        indexing_status: "completed",
        auto_tagging_status: "pending",
      }),
    ],
    {
      concurrency: 2,
      work: async (_row, stage) => {
        if (stage === "auto_tagging") throw new TypeError("fetch failed");
        if (isDown) throw new TypeError("fetch failed");
        running += 1;
        mostRunning = Math.max(mostRunning, running);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        running -= 1;
      },
    },
  );
  await pass(MINUTE);
  isDown = true;
  for (const id of ["one", "two", "three"]) add(save(id));
  await pass(30 * MINUTE);
  isDown = false;
  await pass(60 * MINUTE);
  expect(row("three").overall_status).toBe("completed");

  mostRunning = 0;
  for (const id of ["four", "five", "six"]) add(save(id));
  await pass(10 * MINUTE);
  expect(mostRunning).toBe(2);
});

test("a page that cannot be indexed does not slow down the tagging", async () => {
  const items = ["tags-1", "tags-2", "tags-3"];
  const { add, alerts, pass, row } = setUp(
    [save("page", { enrichment_status: "completed" })],
    {
      work: async (_row, stage) => {
        if (stage === "indexing") throw new TypeError("fetch failed");
      },
    },
  );
  await pass(120 * MINUTE);
  for (const id of items) {
    add(
      save(id, {
        enrichment_status: "completed",
        indexing_status: "completed",
        auto_tagging_status: "pending",
      }),
    );
  }
  await pass(6 * MINUTE);

  expect(items.map((id) => row(id).overall_status)).toEqual(
    items.map(() => "completed"),
  );
  expect(alerts).toEqual([]);
});

test("tagging that waits for credits keeps the result of the indexing", async () => {
  const indexing = { outcome: "done" };
  const { events, pass, row } = setUp(
    [
      save("tagged", {
        enrichment_status: "completed",
        indexing_status: "completed",
        auto_tagging_status: "pending",
        result_payload: { indexing },
      }),
    ],
    {
      work: async ({ id }) => {
        events.get(id)!.onProviderFailure(noCredits());
        throw noCredits();
      },
    },
  );
  await pass(MINUTE);

  expect(row("tagged")).toMatchObject({
    overall_status: "running",
    auto_tagging_status: "pending",
    result_payload: { indexing },
  });
});

test("an item that waits for its transcript gives its place to the next", async () => {
  const transcript = Promise.withResolvers<void>();
  const { events, pass, row, started } = setUp([save("video"), save("page")], {
    work: async ({ id }, stage) => {
      if (id !== "video" || stage !== "enrichment") return;
      // Its images have no description, which does not stop the analysis.
      events.get(id)!.onProviderFailure(new Error("No description"));
      events.get(id)!.onWait();
      await transcript.promise;
    },
  });
  await pass(MINUTE);
  expect(row("page").overall_status).toBe("completed");
  expect(started).not.toContain("video:indexing");

  transcript.resolve();
  await pass(MINUTE);
  expect(row("video").overall_status).toBe("completed");
});

test("an item without credits pauses the queue once, before it waits", async () => {
  let hasCredits = false;
  const items = Array.from({ length: 8 }, (_, item) => save(`item${item}`));
  const { events, pass, row, started } = setUp(items, {
    work: async ({ id }) => {
      if (hasCredits) return;
      const error = noCredits();
      events.get(id)!.onProviderFailure(error);
      events.get(id)!.onWait();
      await new Promise((resolve) => setTimeout(resolve, 15 * MINUTE));
      throw error;
    },
  });
  await pass(9 * MINUTE);
  expect(started).toEqual(["item0:enrichment"]);

  hasCredits = true;
  await pass(5 * MINUTE);
  expect(row("item7").overall_status).toBe("completed");
  // The first item ends now, and its old failure starts no other pause.
  await pass(5 * MINUTE);
  expect(row("item0").overall_status).toBe("completed");
});

test("the tagging of a second save waits for the analysis of the first", async () => {
  const { pass, row, started } = setUp(
    [
      save("first", { content_entity_id: "page" }),
      save("second", {
        content_entity_id: "page",
        enrichment_status: "skipped",
        indexing_status: "skipped",
        auto_tagging_status: "pending",
      }),
    ],
    { busy: new Set(["first"]) },
  );
  await pass(MINUTE);
  expect(started).toEqual([]);

  // The media is there, so the open indexing of the first save does not matter.
  row("first").enrichment_status = "completed";
  await pass(MINUTE);
  expect(started).toEqual(["second:auto_tagging"]);
});
