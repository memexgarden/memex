import { describe, expect, it, vi } from "vitest";
import { setupProviderRuntimeChat } from "./test-fixtures/ai-chat-accounts-app";
import { runOnProviderRuntime } from "./test-fixtures/ai-chat-provider-run";

runOnProviderRuntime();

const QUESTION = "What does Steve Jobs show first?";
const FIRST_PART = "First comes the iPod";
const SECOND_PART = " and then the Mac.";
const lost = () => new TypeError("Failed to fetch");

/** The service and its database take longer than the default second. */
const waitFor = <Value>(check: () => Value | Promise<Value>) =>
  vi.waitFor(check, { timeout: 15_000 });

/** A chat with a run that has written its first part. */
async function setup() {
  const app = await setupProviderRuntimeChat();
  // The preparation of each message logs how long it took.
  vi.spyOn(app.services.logger, "warn").mockReturnValue();
  const logic = await app.openChat();
  const reports: unknown[] = [];
  app.bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") reports.push(event.options?.context);
  });
  const sending = logic.sendMessage(1, {
    queuedContent: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: QUESTION }] },
      ],
    },
    bypassClientActionGate: true,
  });
  await waitFor(() => expect(app.server.runs).toHaveLength(1));
  const [run] = app.server.runs;
  run.write(FIRST_PART);
  await waitFor(() => expect(logic.state.streamingMarkdown).toBe(FIRST_PART));
  const connections = () =>
    app.server.requests.filter((path) => path === "stream").length;
  /** The connection ends, and no later one succeeds. */
  const loseConnection = async () => {
    app.server.loseRequests("stream");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      run.dropConnections(lost());
      for (let index = 2; index <= 6; index += 1) {
        // The lost requests need no timer, so the wait does not end them.
        for (let second = 0; connections() < index; second += 1) {
          if (second === 120) throw new Error(`No connection ${index}`);
          await vi.advanceTimersByTimeAsync(1_000);
        }
      }
    } finally {
      vi.useRealTimers();
    }
    await sending;
  };
  /** The turns with the text or the error that the user sees. */
  const turns = () =>
    logic.state.messages.flatMap(({ llmMessage, error }) =>
      llmMessage || error
        ? [[llmMessage?.role, llmMessage?.content, error].filter(Boolean)]
        : [],
    );
  return {
    ...app,
    logic,
    run,
    sending,
    reports,
    turns,
    connections,
    loseConnection,
  };
}

describe("AIChatLogic lost connection of a reply", { timeout: 60_000 }, () => {
  it.each([
    { drop: "fails", error: lost() },
    { drop: "ends early", error: undefined },
  ])(
    "continues a reply after its last event when the stream $drop",
    async ({ error }) => {
      const { logic, run, reports, ...app } = await setup();
      run.dropConnections(error);
      run.write(SECOND_PART);

      await waitFor(() =>
        expect(logic.state.streamingMarkdown).toBe(FIRST_PART + SECOND_PART),
      );
      run.finish();
      await app.sending;

      expect(app.turns()).toEqual([
        ["user", expect.stringContaining(QUESTION)],
        ["assistant", FIRST_PART + SECOND_PART],
      ]);
      expect(app.connections()).toBe(2);
      expect(app.server.runs).toHaveLength(1);
      expect(reports).toEqual([]);
      expect(logic.state.messages.at(-1)?.content).toEqual({
        type: "doc",
        content: [],
      });
    },
  );

  it("does not put the prompt back when a run can go on without its view", async () => {
    const { logic, run, ...app } = await setup();

    await app.loseConnection();

    expect(await run.status()).toBe("running");
    expect(app.turns().flat()).toContainEqual(
      expect.stringContaining("the reply can still finish"),
    );
    expect(logic.state.messages.at(-1)?.content).toEqual({
      type: "doc",
      content: [],
    });
  });

  it("stops at once while the reply waits for its connection", async () => {
    const { logic, run, ...app } = await setup();
    run.dropConnections(lost());

    await logic.stopStream({ preservePartialResponse: true });
    await app.sending;

    expect(app.connections()).toBe(1);
    expect(logic.state.isStreaming).toBe(false);
    await waitFor(async () => expect(await run.status()).toBe("cancelled"));
  });

  it("keeps the partial reply and reports the lost connection of a run that ended", async () => {
    const { logic, run, reports, ...app } = await setup();
    app.server.loseRequests("stream");
    run.dropConnections(lost());
    // Another device stops the run, which this view cannot see.
    await app.server.service.cancelExecution(run.executionId);
    await waitFor(async () => expect(await run.status()).toBe("cancelled"));

    await app.sending;

    expect(logic.state).toMatchObject({
      isStreaming: false,
      loadState: "error",
    });
    expect(app.turns()).toEqual([
      ["user", expect.stringContaining(QUESTION)],
      ["assistant", FIRST_PART],
      ["assistant", "Failed to fetch"],
    ]);
    expect(reports).toEqual(["AI chat streaming response failed"]);
  });
});
