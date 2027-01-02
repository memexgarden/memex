import { afterEach, expect, it, vi } from "vitest";
import { AdminUpdateService } from "../../services/admin-update-service";
import { SelfHostingUpdateOverlayLogic } from "./self-hosting-update-overlay-logic";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["reports a failed check", 502, undefined, 1],
  ["stays silent for a member", 403, "NOT_INSTANCE_ADMIN", 0],
])("%s and stays closed", async (_name, status, code, reports) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ message: "Refused", code }, { status })),
  );
  const captureError = vi.fn();
  const logic = new SelfHostingUpdateOverlayLogic({
    bgModules: { errorHandling: { events: { emitDetached: captureError } } },
    adminUpdate: new AdminUpdateService(),
    initialInputs: {
      auth: { refreshIdToken: async () => ({ accessToken: "token-1" }) },
      runtime: { instanceId: "alpha", publicOrigin: "https://alpha.example" },
    },
  } as never);
  await logic.initialize();
  expect(captureError).toHaveBeenCalledTimes(reports);
  expect(logic.state.visible).toBe(false);
  await logic.cleanup();
});
