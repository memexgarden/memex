import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/ui/content-script-global-ui-logic";
import {
  pressAlt,
  setupIdlePage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import { createRpcServer } from "@/features/web-extension-rpc/utils/web-extension-rpc";
import {
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
  HOSTED_ID,
  HOSTED_ORIGIN,
} from "@/features/self-hosting/utils/extension/test-backend-profile-runtime";
import { EXTENSION_ID } from "@/features/self-hosting/utils/extension/test-extension-browser";
import {
  FAILED_WAKE_CHECK,
  WAKE_CHECK_MESSAGE,
} from "@/features/in-page-ui/utils/wake-check-message";
import { main } from "./content-script-shared";
import { wakeBackground } from "./test-background-worker";

// Only an extension build writes this file.
vi.mock("./generated-static-sync-token", () => ({
  extensionStaticSyncToken: "test",
}));

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

it("replays the first shortcut only when the sidebar listens, also when it mounts last", async () => {
  const standby = await setupIdlePage();
  const { received, starts } = standby;
  pressAlt("S");
  const [{ handoff }] = starts;
  // The UI makes its own connection to the background.
  const background = new WebExtensionRpcTransport({});
  const stopServer = createRpcServer(background, {
    ...standby.modules,
    inPageStandby: standby.inPageStandby,
  });
  onTestFinished(() => {
    stopServer();
    background.destroy();
  });
  const host = globalThis as Partial<Record<"__memex_cleanup", () => void>>;
  onTestFinished(() => host.__memex_cleanup?.());

  let globalLogic!: ContentScriptGlobalUILogic;
  let handleSidebarReady: (() => void) | undefined;
  const start = main({
    standby: handoff,
    mountUi: async (context) => {
      ({ globalLogic, onSidebarReady: handleSidebarReady } = context);
      return { dispose: async () => {} };
    },
  });
  await vi.waitFor(() =>
    expect(globalLogic?.state).toMatchObject({
      loadState: "success",
      csLoadState: "success",
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  globalLogic.events.listen((event) => void received.push(event));
  expect(received).toEqual([]);

  handleSidebarReady?.();
  await start;
  expect(
    received.filter(({ type }) => type === "shortcutTriggered"),
  ).toMatchObject([{ shortcutId: "savePage" }]);
});

describe("the check of a page while the service worker is stopped", () => {
  let runtime: ReturnType<typeof createBackendProfileRuntime>;

  const check = () =>
    runtime.browser.send(
      {
        type: WAKE_CHECK_MESSAGE,
        url: "https://en.wikipedia.org/wiki/Hypertext",
      },
      { id: EXTENSION_ID },
    );

  beforeEach(() => {
    runtime = createBackendProfileRuntime();
    runtime.addServer(HOSTED_ORIGIN, HOSTED_ID);
  });

  afterEach(async () => {
    await endExtensionLocks();
    vi.restoreAllMocks();
    disposeBackendProfileRuntime();
  });

  it("answers the check that wakes it, once its modules are there", async () => {
    const profileStore = await wakeBackground(runtime.browser);
    let answer: unknown;
    const answered = check().then((result) => (answer = result));
    await vi.advanceTimersByTimeAsync(100);
    expect(answer).toBeUndefined();
    profileStore.resolve();
    await answered;
    expect(answer).toMatchObject({
      plan: { kind: "signed-out" },
      page: { userId: null, status: { unsaved: true } },
    });
  }, 60_000);

  it("loads the UI, which shows the error, when the background cannot start", async () => {
    await withExpectedConsoleCalls({
      expectations: [
        {
          method: "error",
          messageIncludes: "Failed to initialize background script",
          maxCalls: 1,
        },
      ],
      run: async () => {
        const profileStore = await wakeBackground(runtime.browser);
        const answer = check();
        profileStore.reject(new Error("The profile store is broken"));
        expect(await answer).toEqual(FAILED_WAKE_CHECK);
      },
    });
  }, 60_000);
});
