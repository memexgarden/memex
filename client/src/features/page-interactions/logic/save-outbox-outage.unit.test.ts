import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/core/utils/social-provider-error-code";
import { YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE } from "@app/common/features/youtube/types";
import {
  json,
  setUpCloudFunctionsService,
  type Reply,
} from "@/features/cloud-functions/services/test-fixtures/cloud-functions-service-setup";
import type { SaveContentFunctionInput } from "@app/common/features/page-interactions/handlers/types";
import {
  CONTENT_ID,
  makePageInteractionsRpc as make,
} from "./test-page-interactions-rpc";
import { createOutbox } from "./test-save-outbox";

const MINUTE = 60_000;
const STOPPED = Number.MAX_SAFE_INTEGER;
const page = {
  data: { url: "https://example.com/a" },
  responseMode: "receipt" as const,
};
const saved = { ok: true, processingRequestId: CONTENT_ID };
const unreachable: Reply = () => {
  throw new TypeError("Failed to fetch");
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The real service, whose server gives `reply` until the test changes it. */
function setUp(reply: Reply) {
  let current = reply;
  const { service, requests } = setUpCloudFunctionsService({
    signedIn: true,
    replies: Array.from({ length: 100 }, () => (request) => current(request)),
  });
  return {
    ...make(service),
    requests,
    answerWith: (next: Reply) => {
      current = next;
    },
  };
}

describe("save outbox during an outage", () => {
  it.each<[string, Reply]>([
    ["the network is down", unreachable],
    ["the server is overloaded", () => json({ error: "Too many" }, 429)],
    ["the gateway has no server", () => json({ error: "Down" }, 521)],
  ])("repeats a save with growing pauses while %s", async (_name, reply) => {
    const { logic, outbox, answerWith } = setUp(reply);
    await expect(logic.saveContentEntity(page)).rejects.toThrow();

    const pauses: number[] = [];
    for (let replay = 0; replay < 8; replay++) {
      await logic.replayQueuedSaveRequests();
      const [row] = await outbox.rows();
      expect(row).toMatchObject({ payload: page, attemptCount: 0 });
      pauses.push((row.nextRetryAt - Date.now()) / MINUTE);
      vi.setSystemTime(row.nextRetryAt);
    }
    expect(pauses).toEqual([0, 5, 15, 35, 60, 60, 60, 60]);

    answerWith(() => json(saved));
    await logic.replayQueuedSaveRequests();
    expect(await outbox.rows()).toEqual([]);
    await logic.cleanup();
  });

  it("reports an outage one time until its error changes", async () => {
    const { logic, outbox, answerWith, captureError } = setUp(unreachable);
    await expect(logic.saveContentEntity(page)).rejects.toThrow();
    const replay = async () => {
      await logic.replayQueuedSaveRequests();
      const [row] = await outbox.rows();
      vi.setSystemTime(row.nextRetryAt);
    };

    await replay();
    await replay();
    await replay();
    expect(captureError).toHaveBeenCalledOnce();

    answerWith(() => json({ error: "Too many" }, 429));
    await replay();
    await replay();
    expect(captureError).toHaveBeenCalledTimes(2);
    await logic.cleanup();
  });

  it.each([400, 500])(
    "stops a save that the server refuses two times with %s",
    async (status) => {
      const { logic, outbox, requests } = setUp(() =>
        json({ error: "Refused" }, status),
      );
      await expect(logic.saveContentEntity(page)).rejects.toThrow();
      await logic.replayQueuedSaveRequests();
      await logic.replayQueuedSaveRequests();
      expect(await outbox.rows()).toMatchObject([
        { attemptCount: 2, nextRetryAt: STOPPED },
      ]);

      const sent = requests.length;
      await logic.replayQueuedSaveRequests();
      expect(requests).toHaveLength(sent);
      await logic.cleanup();
    },
  );

  const note = {
    data: { type: "annotation", id: CONTENT_ID },
  } as SaveContentFunctionInput;
  it.each<[string, string, SaveContentFunctionInput, boolean]>([
    [
      "resumes a save that did not reach the server",
      "[CloudFunctionsService] save-content-entity could not reach Memex. Check the connection.",
      page,
      true,
    ],
    [
      "resumes a save that met a gateway error",
      "[CloudFunctionsService] save-content-entity failed (503): Down",
      page,
      true,
    ],
    [
      "leaves a refused save",
      "[CloudFunctionsService] save-content-entity failed (500): Broken",
      page,
      false,
    ],
    ["leaves a save without a clear reason", "Failed to fetch", page, false],
    ["leaves a save that arrived", "Already saved", page, false],
    [
      "leaves an old note, which could replace a newer text",
      "[CloudFunctionsService] save-content-entity could not reach Memex.",
      note,
      false,
    ],
  ])(
    "%s that the earlier version stopped",
    async (_name, errorMessage, payload, isResumed) => {
      const { logic, outbox, requests, user } = setUp(() => json(saved));
      const row = await Effect.runPromise(
        outbox.storage.enqueueSaveRequest({
          functionName: "save-content-entity",
          publicOrigin: "o",
          payload,
          userId: user.uid,
          now: Date.now(),
          attemptCount: 2,
          nextRetryAt: STOPPED,
        }),
      );
      await Effect.runPromise(
        outbox.storage.markSaveRequestFailed({
          id: row.id,
          errorMessage,
          now: Date.now(),
          nextRetryAt: STOPPED,
        }),
      );

      await logic.replayQueuedSaveRequests();

      expect(requests).toHaveLength(isResumed ? 1 : 0);
      expect(await outbox.rows()).toHaveLength(isResumed ? 0 : 1);
      await logic.cleanup();
    },
  );
});

describe("a save that waits in the outbox before it is sent", () => {
  // The browser frees the locks of a background that ends.
  const endedLocks: LockManager = {
    query: async () => ({}),
    request: async (
      _name: string,
      options: LockOptions | LockGrantedCallback<unknown>,
      work?: LockGrantedCallback<unknown>,
    ) => (work ?? (options as LockGrantedCallback<unknown>))(null),
  };

  it("is sent by the next background when the first one ends", async () => {
    const outbox = createOutbox();
    const ended = make(undefined, endedLocks, outbox);
    ended.callFunction.mockReturnValue(new Promise(() => undefined));
    void ended.logic.saveContentEntity(page);
    await vi.waitFor(() => expect(ended.callFunction).toHaveBeenCalledOnce());

    const next = make(undefined, navigator.locks, outbox);
    next.callFunction.mockResolvedValue(saved);
    await next.logic.replayQueuedSaveRequests();
    expect(next.callFunction).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await next.logic.replayQueuedSaveRequests();

    expect(next.callFunction).toHaveBeenCalledExactlyOnceWith(
      "save-content-entity",
      page,
      expect.anything(),
    );
    expect(await outbox.rows()).toEqual([]);
    await next.logic.cleanup();
  });

  it("is not sent by a second background while the first request runs", async () => {
    const outbox = createOutbox();
    const first = make(undefined, navigator.locks, outbox);
    const second = make(undefined, navigator.locks, outbox);
    const reply = Promise.withResolvers<unknown>();
    first.callFunction.mockReturnValue(reply.promise);
    const save = first.logic.saveContentEntity(page);
    await vi.waitFor(() => expect(first.callFunction).toHaveBeenCalledOnce());

    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await second.logic.replayQueuedSaveRequests();
    expect(await outbox.rows()).toHaveLength(1);
    reply.resolve(saved);
    await expect(save).resolves.toEqual(saved);
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await second.logic.replayQueuedSaveRequests();

    expect(second.callFunction).not.toHaveBeenCalled();
    expect(await outbox.rows()).toEqual([]);
    await first.logic.cleanup();
    await second.logic.cleanup();
  });

  it("discards a second copy immediately and keeps a partial replay from restoring the page", async () => {
    const { logic, callFunction, outbox } = make();
    const items = ["a", "b", "c"].map((path) => ({
      data: { url: `https://example.com/${path}` },
    }));
    await expect(logic.saveContentEntityBatch({ items })).rejects.toThrow(
      "offline",
    );
    const reply = Promise.withResolvers<unknown>();
    callFunction.mockReturnValueOnce(reply.promise);
    const replay = logic.replayQueuedSaveRequests();
    await vi.waitFor(() => expect(callFunction).toHaveBeenCalledTimes(2));

    vi.setSystemTime(Date.now() + 1);
    const copy = { data: { url: "https://www.example.com/a" } };
    await expect(logic.saveContentEntity(copy)).rejects.toThrow("offline");
    expect(await outbox.rows()).toHaveLength(2);
    const discard = logic.discardQueuedPageSaves({
      normalizedUrl: "example.com/a",
    });
    try {
      await vi.waitFor(async () => {
        expect(await outbox.rows()).toMatchObject([{ payload: { items } }]);
      });
    } finally {
      reply.resolve({
        results: [
          { ok: false, error: "offline" },
          {
            ok: true,
            queued: true,
            processingRequestId: "item",
            parentProcessingRequestId: "batch",
          },
          { ok: false, error: "offline" },
        ],
      });
      await replay;
      await discard;
      await logic.cleanup();
    }
    expect(await outbox.rows()).toMatchObject([
      { payload: { items: [items[2]] } },
    ]);
  });

  it("is sent one time by two backgrounds that replay it together", async () => {
    const outbox = createOutbox();
    const first = make(undefined, navigator.locks, outbox);
    const second = make(undefined, navigator.locks, outbox);
    await expect(first.logic.saveContentEntity(page)).rejects.toThrow(
      "offline",
    );
    const reply = Promise.withResolvers<unknown>();
    first.callFunction.mockReturnValue(reply.promise);
    const replay = first.logic.replayQueuedSaveRequests();
    await vi.waitFor(() => expect(first.callFunction).toHaveBeenCalledTimes(2));

    // The claim of the first background ends while its request still runs.
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await second.logic.replayQueuedSaveRequests();
    reply.resolve(saved);
    await replay;

    expect(second.callFunction).not.toHaveBeenCalled();
    expect(await outbox.rows()).toEqual([]);
    await first.logic.cleanup();
    await second.logic.cleanup();
  });

  it("queues only the refused items after a partly accepted batch", async () => {
    const { logic, callFunction, outbox } = make();
    const items = ["a", "b"].map((path) => ({
      data: { url: `https://example.com/${path}` },
    }));
    callFunction.mockResolvedValueOnce({
      results: [
        {
          ok: true,
          queued: true,
          processingRequestId: "item",
          parentProcessingRequestId: "batch",
        },
        { ok: false, error: "refused" },
      ],
    });
    await logic.saveContentEntityBatch({ items });
    expect(await outbox.rows()).toMatchObject([
      { payload: items[1], source: "batch-save" },
    ]);
    await logic.cleanup();
  });

  it("is queued after the browser closed the database", async () => {
    const { logic, outbox } = setUp(unreachable);
    await expect(logic.saveContentEntity(page)).rejects.toThrow();
    await outbox.clearDatabase();
    expect(await outbox.rows()).toEqual([]);

    await expect(logic.saveContentEntity(page)).rejects.toThrow();
    expect(await outbox.rows()).toMatchObject([{ payload: page }]);
    await logic.cleanup();
  });

  it("is still sent when the browser refuses the outbox", async () => {
    const { logic, callFunction, outbox } = make();
    await outbox.upgradeDatabase();
    callFunction.mockResolvedValueOnce(saved);
    await expect(logic.saveContentEntity(page)).resolves.toEqual(saved);
    await expect(
      Effect.runPromise(outbox.storage.getSaveRequest(CONTENT_ID)),
    ).rejects.toThrow("less than the existing version");
    await logic.cleanup();
  });

  it("stops replayed YouTube and X saves with SOCIAL_PROVIDER_NOT_CONFIGURED, keeps them in the outbox, and notifies once per replay", async () => {
    const yt1 = {
      data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      responseMode: "receipt" as const,
    };
    const x1 = {
      data: { url: "https://x.com/jack/status/20" },
      responseMode: "receipt" as const,
    };
    const { logic, outbox, requests, answerWith, captureError } =
      setUp(unreachable);
    const events: unknown[] = [];
    logic.events.listen((event) => {
      events.push(event);
    });

    await expect(logic.saveContentEntity(yt1)).rejects.toThrow();
    await expect(logic.saveContentEntity(x1)).rejects.toThrow();
    expect(await outbox.rows()).toHaveLength(2);

    answerWith(() =>
      json(
        {
          error: "Saving YouTube and X content is not set up on this server.",
          errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
        },
        409,
      ),
    );
    await logic.replayQueuedSaveRequests();

    const rows = await outbox.rows();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.nextRetryAt === STOPPED)).toBe(true);
    expect(
      rows.every(
        (row) =>
          row.lastErrorMessage?.includes("not set up on this server") ?? false,
      ),
    ).toBe(true);
    expect(
      events.filter(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          (event as { type?: string }).type === "socialProviderNotConfigured",
      ),
    ).toHaveLength(1);
    expect(captureError).not.toHaveBeenCalled();

    const sentAfterFirstReplay = requests.length;
    await logic.replayQueuedSaveRequests();
    expect(requests).toHaveLength(sentAfterFirstReplay);
    await logic.cleanup();
  });

  it("tells about the missing provider when the server kept every refused item", async () => {
    const { logic, outbox, answerWith } = setUp(unreachable);
    const notices: string[] = [];
    logic.events.listen((event) => {
      if (event.type === "socialProviderNotConfigured")
        notices.push(event.type);
    });
    const item = {
      data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    };
    await expect(
      logic.saveContentEntityBatch({ items: [item] }),
    ).rejects.toThrow();

    answerWith(() =>
      json({
        results: [
          {
            ok: false,
            processingRequestId: CONTENT_ID,
            error: "Saving YouTube and X content is not set up on this server.",
            errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
          },
        ],
      }),
    );
    await logic.replayQueuedSaveRequests();

    expect(await outbox.rows()).toEqual([]);
    expect(notices).toEqual(["socialProviderNotConfigured"]);
    await logic.cleanup();
  });

  it.each([true, false])(
    "stops refused batch items, with a transient failure: %s",
    async (mixed) => {
      const accepted = { data: { url: "https://example.com/ok" } };
      const refused = {
        data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      };
      const transient = { data: { url: "https://example.com/retry" } };
      const { logic, outbox, requests, answerWith } = setUp(unreachable);
      const notices: string[] = [];
      logic.events.listen((event) => {
        if (event.type === "socialProviderNotConfigured")
          notices.push(event.type);
      });
      await expect(
        logic.saveContentEntityBatch({
          items: mixed ? [accepted, refused, transient] : [accepted, refused],
        }),
      ).rejects.toThrow();
      const queued = {
        ok: true,
        queued: true,
        processingRequestId: CONTENT_ID,
        parentProcessingRequestId: "parent",
      };
      answerWith(() =>
        json({
          results: [
            queued,
            {
              ok: false,
              error:
                "Saving YouTube and X content is not set up on this server.",
              errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
            },
            ...(mixed ? [{ ok: false, error: "Try again later" }] : []),
          ],
        }),
      );
      await logic.replayQueuedSaveRequests();
      const rows = await outbox.rows();
      expect(rows).toHaveLength(mixed ? 2 : 1);
      const stopped = rows.find((row) => row.nextRetryAt === STOPPED);
      expect(stopped).toMatchObject({
        payload: { items: [refused] },
        lastErrorMessage:
          "Saving YouTube and X content is not set up on this server.",
      });
      if (mixed) {
        const pending = rows.find((row) => row.nextRetryAt !== STOPPED);
        expect(pending).toMatchObject({ payload: { items: [transient] } });
        vi.setSystemTime(pending!.nextRetryAt);
        answerWith(() => json({ results: [queued] }));
        await logic.replayQueuedSaveRequests();
        expect(await requests.at(-1)!.json()).toMatchObject({
          items: [transient],
        });
      }
      expect(await outbox.rows()).toEqual([stopped]);
      expect(notices).toHaveLength(1);
      await logic.cleanup();
    },
  );

  it.each(["single", "batch"])(
    "keeps a queued %s save with its message when the YouTube video is gone",
    async (kind) => {
      const video = {
        data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      };
      const refusal = {
        error: "This YouTube video is private.",
        errorCode: YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
      };
      const { logic, outbox, requests, answerWith } = setUp(unreachable);
      const events: string[] = [];
      logic.events.listen((event) => {
        events.push(event.type);
      });
      const isBatch = kind === "batch";
      await expect(
        isBatch
          ? logic.saveContentEntityBatch({ items: [video] })
          : logic.saveContentEntity(video),
      ).rejects.toThrow();

      answerWith(() =>
        isBatch
          ? json({ results: [{ ok: false, ...refusal }] })
          : json(refusal, 422),
      );
      await logic.replayQueuedSaveRequests();

      expect(await outbox.rows()).toMatchObject([
        {
          payload: isBatch ? { items: [video] } : video,
          nextRetryAt: STOPPED,
          lastErrorMessage: expect.stringContaining(refusal.error),
        },
      ]);
      expect(events).not.toContain("socialProviderNotConfigured");

      const sent = requests.length;
      await logic.replayQueuedSaveRequests();
      expect(requests).toHaveLength(sent);
      await logic.cleanup();
    },
  );
});
