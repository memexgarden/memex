// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { getAiSearchSetupCopy } from "./copy";
import {
  createHarness,
  ORIGIN,
  auth,
  NO_KEY_SETTINGS,
  ACTIVE_KEY_SETTINGS,
  KEY_NEEDS_RESTART_SETTINGS,
  MEMEX_CREDITS_SETTINGS,
  fakeSubmitEvent,
} from "./test-backfill-prompt";

describe("Backfill confirmation after adding an AI search key", () => {
  it("asks in the Set up dialog when an already-active key has unindexed items and queues only after yes", async () => {
    const h = createHarness({
      initialSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 4,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();

    h.aiSearchSetup.open();
    await vi.waitFor(() => expect(h.aiSearchSetup.state.step).toBe("backfill"));
    expect(h.aiSearchSetup.state.unindexedItems).toBe(4);
    expect(h.aiSearchSetup.state.needsRestart).toBe(false);
    expect(getAiSearchSetupCopy(h.aiSearchSetup.state).description).toContain(
      "Do you also want to index 4 items that you saved before?",
    );
    expect(h.backfillPostCount()).toBe(0);

    h.aiSearchSetup.submit(fakeSubmitEvent());
    await vi.waitFor(() => expect(h.backfillPostCount()).toBe(1));
    expect(h.aiSearchSetup.state.step).toBe("ready");
    expect(h.aiSearchSetup.state.backfill).toBe(true);
  });

  it("does nothing after declining in the Set up dialog for an already-active key", async () => {
    const h = createHarness({
      initialSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 4,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();

    h.aiSearchSetup.open();
    await vi.waitFor(() => expect(h.aiSearchSetup.state.step).toBe("backfill"));

    h.aiSearchSetup.finishWithoutBackfill();
    await vi.waitFor(() => expect(h.aiSearchSetup.state.step).toBe("ready"));
    expect(h.backfillPostCount()).toBe(0);
    expect(h.aiSearchSetup.state.backfill).toBe(false);
  });

  it("does not ask in the Set up dialog when an already-active key has no unindexed items", async () => {
    const h = createHarness({
      initialSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 0,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();

    h.aiSearchSetup.open();
    await vi.waitFor(() => expect(h.aiSearchSetup.state.step).toBe("ready"));
    expect(h.backfillPostCount()).toBe(0);
  });

  it("asks in the Set up dialog after saving a new OpenRouter key and queues only after yes", async () => {
    const h = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 3,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();

    h.aiSearchSetup.open();
    await vi.waitFor(() => expect(h.aiSearchSetup.state.step).toBe("choose"));
    h.aiSearchSetup.setPayment("openrouter-key");
    h.aiSearchSetup.submit(fakeSubmitEvent());
    expect(h.aiSearchSetup.state.step).toBe("key");

    h.aiSearchSetup.setApiKey("sk-or-test-key");
    h.aiSearchSetup.submit(fakeSubmitEvent());
    await vi.waitFor(() => expect(h.aiSearchSetup.state.step).toBe("backfill"));
    expect(h.backfillPostCount()).toBe(0);

    h.aiSearchSetup.submit(fakeSubmitEvent());
    await vi.waitFor(() => expect(h.backfillPostCount()).toBe(1));
  });

  it("asks after saving an OpenRouter key via the plain key field when unindexed items exist, and indexes only after yes", async () => {
    const h = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 5,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();
    await h.featureSettings.initialize();

    h.featureSettings.setApiKey("sk-or-plain-field");
    h.featureSettings.saveApiKey(fakeSubmitEvent());

    await vi.waitFor(() => expect(h.aiSearchSetup.state.open).toBe(true));
    expect(h.aiSearchSetup.state.step).toBe("backfill");
    expect(h.aiSearchSetup.state.unindexedItems).toBe(5);
    expect(h.backfillPostCount()).toBe(0);

    h.aiSearchSetup.submit(fakeSubmitEvent());
    await vi.waitFor(() => expect(h.backfillPostCount()).toBe(1));
    expect(h.aiSearchSetup.state.step).toBe("ready");
  });

  it.each([0, 5])(
    "keeps the saved key and retries only the failed count (%i items)",
    async (unindexedItems) => {
      const h = createHarness({
        initialSettings: NO_KEY_SETTINGS,
        afterSaveSettings: KEY_NEEDS_RESTART_SETTINGS,
        unindexedItems,
        failFirstCount: true,
      });
      await h.plugin.initialize();
      await h.aiSearchSetup.initialize();
      await h.featureSettings.initialize();
      h.featureSettings.setApiKey("test-key");
      h.featureSettings.saveApiKey(fakeSubmitEvent());
      await vi.waitFor(() =>
        expect(h.aiSearchSetup.state.offerCheck).toBe("failed"),
      );
      expect(h.featureSettings.state.settings?.openRouter).toEqual(
        KEY_NEEDS_RESTART_SETTINGS.openRouter,
      );
      expect(h.aiSearchSetup.state.open).toBe(false);
      const before = h.requests.length;
      vi.spyOn(auth, "refreshIdToken").mockResolvedValueOnce({
        ...(await auth.refreshIdToken()),
        accessToken: "retry-token",
      });
      await Promise.all([
        h.aiSearchSetup.retryBackfill(),
        h.aiSearchSetup.retryBackfill(),
      ]);
      expect(h.requests.slice(before)).toEqual([
        "GET /api/admin/search-backfill",
      ]);
      expect(
        new Headers(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).get(
          "Authorization",
        ),
      ).toBe("Bearer retry-token");
      expect(h.aiSearchSetup.state.offerCheck).toBe("idle");
      expect(h.aiSearchSetup.state.open).toBe(unindexedItems > 0);
      expect(h.aiSearchSetup.state.unindexedItems).toBe(unindexedItems);
      expect(h.backfillPostCount()).toBe(0);
    },
  );

  it.each(["switch", "cleanup"])(
    "discards a pending count retry on %s",
    async (action) => {
      const h = createHarness({
        initialSettings: ACTIVE_KEY_SETTINGS,
        unindexedItems: 5,
        failFirstCount: true,
      });
      await h.plugin.initialize();
      await h.aiSearchSetup.initialize();
      await h.aiSearchSetup.offerBackfill();
      expect(h.aiSearchSetup.state.offerCheck).toBe("failed");
      const session = await auth.refreshIdToken();
      const token = Promise.withResolvers<typeof session>();
      const refresh = vi
        .spyOn(auth, "refreshIdToken")
        .mockReturnValueOnce(token.promise);
      const before = h.requests.length;
      const retry = h.aiSearchSetup.retryBackfill();
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      if (action === "switch")
        h.aiSearchSetup.receiveInputs({
          publicOrigin: "https://other.memex.example",
          onReady: h.onReady,
        });
      else await h.aiSearchSetup.cleanup();
      token.resolve(session);
      await retry;
      expect(h.requests.slice(before)).toEqual([]);
      expect(h.aiSearchSetup.state.open).toBe(false);
      if (action === "switch")
        expect(h.aiSearchSetup.state.offerCheck).toBe("idle");
    },
  );

  it("drops a failed count after Admin already restarted the instance", async () => {
    const h = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: KEY_NEEDS_RESTART_SETTINGS,
      unindexedItems: 5,
      failFirstCount: true,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();
    await h.featureSettings.initialize();
    h.featureSettings.setApiKey("test-key");
    h.featureSettings.saveApiKey(fakeSubmitEvent());
    await vi.waitFor(() =>
      expect(h.aiSearchSetup.state.offerCheck).toBe("failed"),
    );
    await h.featureSettings.restart("ai");
    expect(h.featureSettings.state.settings?.openRouter.restartRequired).toBe(
      false,
    );
    await h.aiSearchSetup.retryBackfill();
    expect(h.aiSearchSetup.state.offerCheck).toBe("idle");
    expect(h.aiSearchSetup.state.open).toBe(false);
    expect(h.backfillPostCount()).toBe(0);
  });

  it("keeps the saved key and clears credits after disconnect even if both settings reads fail", async () => {
    const h = createHarness({
      initialSettings: MEMEX_CREDITS_SETTINGS,
      afterSaveSettings: {
        ...ACTIVE_KEY_SETTINGS,
        memexServices: { connected: true },
      },
      failConnectionRefresh: true,
      failDisconnectRefresh: true,
      unindexedItems: 5,
      balanceMicros: 500_000,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();
    await h.featureSettings.initialize();
    await h.plugin.reader.ensureFeatures(ORIGIN);
    await h.memexAccount.initialize();
    h.featureSettings.setApiKey("test-key");
    h.featureSettings.saveApiKey(fakeSubmitEvent());
    await vi.waitFor(() =>
      expect(h.aiSearchSetup.state.offerCheck).toBe("failed"),
    );
    const confirmation = h.memexAccount.plugins.confirmation;
    const unmount = confirmation.mountDialog();
    const removal = h.memexAccount.disconnect();
    await vi.waitFor(() => expect(confirmation.state.request).not.toBeNull());
    confirmation.confirm();
    await removal;
    unmount();
    await vi.waitFor(() =>
      expect(h.featureSettings.state.loadError).toBeTruthy(),
    );
    expect.soft(h.featureSettings.state.settings).toEqual(ACTIVE_KEY_SETTINGS);
    await h.aiSearchSetup.retryBackfill();
    expect(h.aiSearchSetup.state.open).toBe(true);
    expect(h.aiSearchSetup.state.payment).toBe("openrouter-key");
    expect(h.backfillPostCount()).toBe(0);
  });

  it.each([
    { failFirstCount: false, failDisconnect: false },
    { failFirstCount: true, failDisconnect: false },
    { failFirstCount: true, failDisconnect: true },
    {
      failFirstCount: true,
      failDisconnect: false,
      failConnectionRefresh: true,
    },
  ])(
    "keeps the credit offer until disconnect succeeds (%o)",
    async ({ failFirstCount, failDisconnect, failConnectionRefresh }) => {
      const h = createHarness({
        initialSettings: NO_KEY_SETTINGS,
        afterSaveSettings: MEMEX_CREDITS_SETTINGS,
        unindexedItems: 5,
        balanceMicros: 500_000,
        failFirstCount,
        failDisconnect,
        failConnectionRefresh,
      });
      await h.plugin.initialize();
      await h.plugin.reader.ensureFeatures(ORIGIN);
      await h.aiSearchSetup.initialize();
      await h.memexAccount.initialize();
      h.memexAccount.setApiKey("mmx-account-key");
      h.memexAccount.saveApiKey(fakeSubmitEvent());
      await vi.waitFor(() => {
        if (failFirstCount)
          expect(h.aiSearchSetup.state.offerCheck).toBe("failed");
        else expect(h.aiSearchSetup.state.open).toBe(true);
      });
      if (failConnectionRefresh) {
        expect(
          h.plugin.state.featuresByOrigin[ORIGIN].memexServices.connected,
        ).toBe(false);
        expect(h.plugin.state.loadErrorByOrigin[ORIGIN]).toBeTruthy();
      }
      const confirmation = h.memexAccount.plugins.confirmation;
      const unmount = confirmation.mountDialog();
      const removal = h.memexAccount.disconnect();
      await vi.waitFor(() => expect(confirmation.state.request).not.toBeNull());
      confirmation.confirm();
      await removal;
      unmount();
      expect(h.memexAccount.state.account?.balanceMicros).toBe(
        failDisconnect ? 500_000 : null,
      );
      expect(h.aiSearchSetup.state.offerCheck).toBe(
        failDisconnect ? "failed" : "idle",
      );
      await h.aiSearchSetup.retryBackfill();
      expect(h.aiSearchSetup.state.open).toBe(failDisconnect);
      expect(h.aiSearchSetup.state.unindexedItems).toBe(failDisconnect ? 5 : 0);
      expect(
        h.requests.filter(
          (request) => request === "PUT /api/admin/memex-services/api-key",
        ),
      ).toHaveLength(1);
      expect(h.backfillPostCount()).toBe(0);
    },
  );

  it.each([false, true])(
    "forgets a failed count when the key is removed, retry pending: %s",
    async (inFlight) => {
      const count = Promise.withResolvers<Response>();
      const h = createHarness({
        initialSettings: NO_KEY_SETTINGS,
        afterSaveSettings: KEY_NEEDS_RESTART_SETTINGS,
        unindexedItems: 5,
        failFirstCount: true,
        pendingCount: count.promise,
      });
      await h.plugin.initialize();
      await h.aiSearchSetup.initialize();
      await h.featureSettings.initialize();
      h.featureSettings.setApiKey("test-key");
      h.featureSettings.saveApiKey(fakeSubmitEvent());
      await vi.waitFor(() =>
        expect(h.aiSearchSetup.state.offerCheck).toBe("failed"),
      );
      const countRequests = () =>
        h.requests.filter((x) => x === "GET /api/admin/search-backfill");
      const retry = inFlight ? h.aiSearchSetup.retryBackfill() : undefined;
      if (inFlight)
        await vi.waitFor(() => expect(countRequests()).toHaveLength(2));

      const confirmation = h.featureSettings.plugins.confirmation;
      const unmount = confirmation.mountDialog();
      const removal = h.featureSettings.removeApiKey();
      await vi.waitFor(() => expect(confirmation.state.request).not.toBeNull());
      confirmation.confirm();
      await removal;
      unmount();
      expect(h.featureSettings.state.settings?.openRouter.configured).toBe(
        false,
      );
      count.resolve(Response.json({ unindexedItems: 5, pdfsWithoutKey: 0 }));
      await retry;
      await h.aiSearchSetup.retryBackfill();
      expect(h.aiSearchSetup.state.open).toBe(false);
      expect(h.aiSearchSetup.state.offerCheck).toBe("idle");
      expect(countRequests()).toHaveLength(inFlight ? 2 : 1);
      expect(h.backfillPostCount()).toBe(0);
    },
  );

  it("does not index after declining the prompt from the plain key field", async () => {
    const h = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: KEY_NEEDS_RESTART_SETTINGS,
      unindexedItems: 5,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();
    await h.featureSettings.initialize();

    h.featureSettings.setApiKey("sk-or-plain-field");
    h.featureSettings.saveApiKey(fakeSubmitEvent());

    await vi.waitFor(() => expect(h.aiSearchSetup.state.open).toBe(true));
    expect(h.aiSearchSetup.state.step).toBe("backfill");
    expect(h.aiSearchSetup.state.needsRestart).toBe(true);
    expect(h.backfillPostCount()).toBe(0);

    h.aiSearchSetup.finishWithoutBackfill();
    await vi.waitFor(() =>
      expect(h.requests.includes("POST /api/admin/restart")).toBe(true),
    );
    expect(h.backfillPostCount()).toBe(0);
  });

  it("does not open a question after saving an OpenRouter key via the plain key field when no unindexed items exist", async () => {
    const h = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 0,
    });
    await h.plugin.initialize();
    await h.aiSearchSetup.initialize();
    await h.featureSettings.initialize();

    h.featureSettings.setApiKey("sk-or-plain-field");
    h.featureSettings.saveApiKey(fakeSubmitEvent());

    await vi.waitFor(() =>
      expect(h.requests.includes("GET /api/admin/search-backfill")).toBe(true),
    );
    expect(h.aiSearchSetup.state.open).toBe(false);
    expect(h.backfillPostCount()).toBe(0);
  });

  it("asks after adding a memex.garden API key when unindexed items exist, and stays closed when none exist", async () => {
    const withItems = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: MEMEX_CREDITS_SETTINGS,
      unindexedItems: 2,
      balanceMicros: 500_000,
    });
    await withItems.plugin.initialize();
    await withItems.aiSearchSetup.initialize();
    await withItems.memexAccount.initialize();

    withItems.memexAccount.setApiKey("mmx-account-key");
    withItems.memexAccount.saveApiKey(fakeSubmitEvent());

    await vi.waitFor(() =>
      expect(withItems.aiSearchSetup.state.open).toBe(true),
    );
    expect(withItems.aiSearchSetup.state.step).toBe("backfill");
    expect(withItems.aiSearchSetup.state.payment).toBe("memex-credits");
    expect(withItems.aiSearchSetup.state.unindexedItems).toBe(2);
    expect(withItems.backfillPostCount()).toBe(0);

    withItems.aiSearchSetup.submit(fakeSubmitEvent());
    await vi.waitFor(() => expect(withItems.backfillPostCount()).toBe(1));

    const withoutItems = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      afterSaveSettings: MEMEX_CREDITS_SETTINGS,
      unindexedItems: 0,
      balanceMicros: 500_000,
    });
    await withoutItems.plugin.initialize();
    await withoutItems.aiSearchSetup.initialize();
    await withoutItems.memexAccount.initialize();

    withoutItems.memexAccount.setApiKey("mmx-account-key");
    withoutItems.memexAccount.saveApiKey(fakeSubmitEvent());

    await vi.waitFor(() =>
      expect(
        withoutItems.requests.includes("GET /api/admin/search-backfill"),
      ).toBe(true),
    );
    expect(withoutItems.aiSearchSetup.state.open).toBe(false);
    expect(withoutItems.backfillPostCount()).toBe(0);
  });

  it("closes the old prompt and cancels its pending check when the instance changes", async () => {
    const { plugin, aiSearchSetup, onReady, requests } = createHarness({
      initialSettings: ACTIVE_KEY_SETTINGS,
      unindexedItems: 7,
    });
    await plugin.initialize();
    await aiSearchSetup.initialize();
    await aiSearchSetup.offerBackfill();
    expect(aiSearchSetup.state.unindexedItems).toBe(7);

    const session = await auth.refreshIdToken();
    const token = Promise.withResolvers<typeof session>();
    const refresh = vi
      .spyOn(auth, "refreshIdToken")
      .mockReturnValueOnce(token.promise);
    const check = aiSearchSetup.offerBackfill();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    const before = requests.slice();
    aiSearchSetup.receiveInputs({
      publicOrigin: "https://other.memex.example",
      onReady,
    });
    token.resolve(session);
    await check;

    expect(aiSearchSetup.state.open).toBe(false);
    expect(aiSearchSetup.state.unindexedItems).toBe(0);
    expect(requests).toEqual(before);
  });

  it("finishes a submitted key save only on its original instance", async () => {
    const { plugin, aiSearchSetup, onReady } = createHarness({
      initialSettings: NO_KEY_SETTINGS,
      unindexedItems: 0,
    });
    await plugin.initialize();
    await aiSearchSetup.initialize();
    aiSearchSetup.open();
    await vi.waitFor(() => expect(aiSearchSetup.state.step).toBe("choose"));
    aiSearchSetup.setPayment("openrouter-key");
    aiSearchSetup.submit(fakeSubmitEvent());
    expect(aiSearchSetup.state.step).toBe("key");

    const session = await auth.refreshIdToken();
    const token = Promise.withResolvers<typeof session>();
    const refresh = vi
      .spyOn(auth, "refreshIdToken")
      .mockReturnValueOnce(token.promise);
    aiSearchSetup.setApiKey("sk-or-origin-bound");
    aiSearchSetup.submit(fakeSubmitEvent());
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    aiSearchSetup.receiveInputs({
      publicOrigin: "https://other.memex.example",
      onReady,
    });
    const accessToken = "first-origin-save-token";
    token.resolve({ ...session, accessToken });
    await vi.waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(
            ([, init]) =>
              new Headers(init?.headers).get("Authorization") ===
              `Bearer ${accessToken}`,
          )
          .map(([input]) => new URL(String(input)).origin),
      ).toEqual([ORIGIN]),
    );
    expect(aiSearchSetup.state.apiKey).toBe("");
    expect(aiSearchSetup.state.open).toBe(false);
  });
});
