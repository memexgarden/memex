// @vitest-environment happy-dom
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { ExtensionPermissionPromptService } from "../services/extension-permission-prompt-service";
import { PermissionPromptLogic } from "./permission-prompt-logic";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

async function openPrompt({
  request,
  onGranted = async () => undefined,
  executeScript = vi.fn(async (): Promise<unknown> => []),
  search = "/?mode=permissions&reason=auto-update",
}: {
  request: () => Promise<boolean>;
  onGranted?: () => Promise<void>;
  executeScript?: ReturnType<typeof vi.fn<() => Promise<unknown>>>;
  search?: string;
}) {
  window.history.replaceState(null, "", search);
  const webExtAPIs = {
    permissions: { request },
    tabs: {
      query: async () => [
        { id: 3, windowId: 1 },
        { id: 7, windowId: 2 },
      ],
    },
    windows: { getCurrent: async () => ({ id: 1 }) },
    scripting: { executeScript },
  };
  const close = vi.fn();
  const captureError = vi.fn();
  const logger = new MemoryLoggerService();
  const logic = new PermissionPromptLogic({
    services: {
      logger,
      permissionPrompt: new ExtensionPermissionPromptService({
        webExtAPIs: webExtAPIs as never,
        window: { close },
      }),
    },
    bgModules: {
      errorHandling: { events: { emitDetached: captureError } },
      onboarding: { onAutoUpdatePermissionGranted: onGranted },
    },
  } as never);
  onTestFinished(() => logic.cleanup());
  await logic.initialize();
  return { logic, close, captureError, executeScript, logger };
}

const settled = () => new Promise((done) => setTimeout(done));

it("updates the open tabs, loads the page script and closes after the grant", async () => {
  const onGranted = vi.fn(async () => undefined);
  const { close, executeScript, captureError } = await openPrompt({
    request: async () => true,
    onGranted,
  });

  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(onGranted).toHaveBeenCalledOnce();
  expect(executeScript).toHaveBeenCalledExactlyOnceWith({
    target: { tabId: 7 },
    files: ["content-script.js"],
  });
  expect(captureError).not.toHaveBeenCalled();
});

it("loads the page script into the tab that asked", async () => {
  const { close, executeScript } = await openPrompt({
    request: async () => true,
    search: "/?mode=permissions&reason=auto-update&tabId=42",
  });

  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(executeScript).toHaveBeenCalledWith(
    expect.objectContaining({ target: { tabId: 42 } }),
  );
});

it("waits for a click when Chrome refuses the request without one", async () => {
  const request = vi
    .fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("No user gesture"))
    .mockResolvedValueOnce(true);
  const { logic, close, captureError } = await openPrompt({ request });
  await vi.waitFor(() => expect(logic.state.grantState).toBe("success"));
  expect(logic.state).toMatchObject({ grantError: null, isGranted: false });
  expect(close).not.toHaveBeenCalled();
  expect(captureError).not.toHaveBeenCalled();

  await logic.grantPermission();

  expect(logic.state.isGranted).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it("asks Chrome during the click, for all pages and for scripts", async () => {
  const request = vi.fn(async () => false);
  const { logic } = await openPrompt({ request });
  await vi.waitFor(() => expect(logic.state.grantState).toBe("success"));
  request.mockClear();

  const granting = logic.grantPermission();
  expect(request).toHaveBeenCalledExactlyOnceWith({
    origins: ["<all_urls>"],
    permissions: ["scripting"],
  });
  await granting;
});

it("stays open when the user denies the access, and closes on cancel", async () => {
  const { logic, close, executeScript } = await openPrompt({
    request: async () => false,
  });
  await vi.waitFor(() => expect(logic.state.grantState).toBe("success"));
  expect(logic.state.isGranted).toBe(false);
  expect(executeScript).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();

  logic.cancel();
  expect(close).toHaveBeenCalledOnce();
});

it("shows and reports a request that fails after the click", async () => {
  const error = new Error("The browser is closing");
  const { logic, captureError } = await openPrompt({
    request: () => Promise.reject(error),
  });
  await vi.waitFor(() => expect(logic.state.grantState).toBe("success"));

  await logic.grantPermission();

  expect(logic.state.grantError).toBe("The browser is closing");
  expect(captureError).toHaveBeenCalledExactlyOnceWith({
    type: "captureError",
    error,
    options: {
      context: "onboarding:grant-page-permission",
      errorClass: "yellow",
    },
  });
});

it("shows and reports a grant that the background cannot use", async () => {
  const { logic, close, captureError } = await openPrompt({
    request: async () => true,
    onGranted: () => Promise.reject(new Error("The background is gone")),
  });

  await vi.waitFor(() => expect(logic.state.grantState).toBe("error"));
  expect(logic.state.grantError).toBe("The background is gone");
  expect(captureError).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
});

it("reports a page script that does not load, and still closes", async () => {
  const { close, captureError } = await openPrompt({
    request: async () => true,
    executeScript: vi.fn(() => Promise.reject(new Error("No tab with id: 7."))),
  });

  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(captureError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      options: expect.objectContaining({
        context: "onboarding:reinject-content-script",
      }),
    }),
  );
});

it("finishes a grant after the page closed, without closing a restarted page", async () => {
  const first = Promise.withResolvers<boolean>();
  const second = Promise.withResolvers<boolean>();
  const request = vi
    .fn<() => Promise<boolean>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { logic, close, executeScript } = await openPrompt({ request });

  await logic.cleanup();
  await logic.initialize();
  first.resolve(true);
  await vi.waitFor(() => expect(executeScript).toHaveBeenCalledOnce());
  await settled();

  expect(close).not.toHaveBeenCalled();
  expect(logic.state).toMatchObject({
    grantState: "running",
    isGranted: false,
  });
});

it("ignores a denial from before a page restart", async () => {
  const first = Promise.withResolvers<boolean>();
  const second = Promise.withResolvers<boolean>();
  const request = vi
    .fn<() => Promise<boolean>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { logic } = await openPrompt({ request });

  await logic.cleanup();
  await logic.initialize();
  first.resolve(false);
  await settled();

  expect(logic.state.grantState).toBe("running");
});
