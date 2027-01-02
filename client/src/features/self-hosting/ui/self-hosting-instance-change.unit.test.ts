// @vitest-environment happy-dom
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstanceStorageSettings } from "@app/common/features/self-hosting/utils/storage-settings";
import { AdminUpdateService } from "../services/admin-update-service";
import { FeatureSettingsGlobalPlugin } from "./feature-settings-global-plugin";
import { SelfHostingAdminLogic } from "./self-hosting-admin-logic";
import { ServerUpdateNoticeLogic } from "./server-update-notice-logic";
import { StorageCardLogic } from "./storage-card-logic";

const ORIGIN_A = "https://alpha.memex.example";
const ORIGIN_B = "https://beta.memex.example";
const auth = { refreshIdToken: async () => ({ accessToken: "token-1" }) };

const runtime = (publicOrigin: string) => ({
  instanceId: publicOrigin,
  publicOrigin,
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ServerUpdateNoticeLogic", () => {
  it("reports settings that fail to open after the notice closes", async () => {
    const opened = Promise.withResolvers<unknown>();
    const captureError = vi.fn();
    vi.stubGlobal("chrome", {
      runtime: {
        id: "extension",
        sendMessage: ({ action }: { action: string }) =>
          action === "status" ? Promise.resolve({ ok: true }) : opened.promise,
      },
    });
    const logic = new ServerUpdateNoticeLogic({
      bgModules: { errorHandling: { events: { emitDetached: captureError } } },
    } as never);
    await logic.initialize();
    const opening = logic.openSettings();
    await logic.cleanup();
    opened.reject(new Error("No tab"));
    await opening;
    expect(captureError).toHaveBeenCalledTimes(1);
  });
});

describe("ServerUpdateNoticeLogic access", () => {
  it.each([
    ["unknown", null, null],
    ["signed out", false, false],
  ])("keeps %s access apart", async (_name, isAdmin, signedIn) => {
    vi.stubGlobal("chrome", {
      runtime: {
        id: "extension",
        sendMessage: async () => ({
          ok: true,
          required: true,
          isAdmin,
          signedIn,
        }),
      },
    });
    const logic = new ServerUpdateNoticeLogic({
      bgModules: { errorHandling: { events: { emitDetached: vi.fn() } } },
    } as never);
    await logic.initialize();
    expect(logic.state).toMatchObject({ required: true, isAdmin, signedIn });
    await logic.cleanup();
  });
});

describe("StorageCardLogic", () => {
  it("does not offer the settings of the previous instance for a save", async () => {
    const settings: InstanceStorageSettings = {
      mode: "local",
      endpoint: "",
      bucket: "alpha",
      region: "",
      editable: true,
      restartRequired: false,
    };
    const saveStorage = vi.fn();
    const logic = new StorageCardLogic({
      adminUpdate: {
        getStorage: ({ publicOrigin }: { publicOrigin: string }) =>
          publicOrigin === ORIGIN_A ? Effect.succeed(settings) : Effect.never,
        saveStorage,
      },
      errorHandling: { events: { emitDetached: vi.fn() } },
      initialInputs: { auth, publicOrigin: ORIGIN_A },
    } as never);
    await logic.initialize();
    logic.receiveInputs({ auth, publicOrigin: ORIGIN_B } as never);
    expect(logic.state.settings).toBeNull();
    await logic.save();
    expect(saveStorage).not.toHaveBeenCalled();
    await logic.cleanup();
  });
});

describe("SelfHostingAdminLogic", () => {
  it("sends an accepted update to its own instance and frees the new one", async () => {
    const token = Promise.withResolvers<{ accessToken: string }>();
    let refreshIdToken = auth.refreshIdToken;
    const sharedAuth = { refreshIdToken: () => refreshIdToken() };
    const fetchMock = vi.fn(async (url: string) => {
      const { hostname, pathname } = new URL(url);
      if (pathname.endsWith("/status")) {
        return Response.json({ capabilities: {}, operations: null });
      }
      if (pathname.endsWith("/backups")) {
        return Response.json({
          settings: { mode: "folder", folder: `/${hostname}` },
          backups: [`backup-of-${hostname}`],
        });
      }
      return Response.json({ state: {}, release: { version: "1.1.0" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const errorHandling = { events: { emitDetached: vi.fn() } };
    const features = new FeatureSettingsGlobalPlugin({
      services: {
        adminUpdate: new AdminUpdateService(),
        auth: { getCurrentSession: auth.refreshIdToken },
      },
      api: { background: { errorHandling } },
    } as never);
    await features.initialize();
    const logic = new SelfHostingAdminLogic({
      errorHandling,
      features: features.reader,
      initialInputs: { auth: sharedAuth, runtime: runtime(ORIGIN_A) },
    } as never);
    await logic.initialize();
    await vi.advanceTimersByTimeAsync(0);
    expect(logic.state.status).not.toBeNull();
    expect(logic.state.backups).toEqual(["backup-of-alpha.memex.example"]);

    refreshIdToken = () => token.promise;
    const updating = logic.requestUpdate();
    expect(logic.state.activeAction).toBe("update");
    logic.receiveInputs({
      auth: sharedAuth,
      runtime: runtime(ORIGIN_B),
    } as never);
    expect(logic.state).toMatchObject({
      status: null,
      activeAction: null,
      backups: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(logic.state.backups).toEqual(["backup-of-beta.memex.example"]);

    token.resolve({ accessToken: "token-1" });
    await updating;
    const posts = fetchMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url.endsWith("/updates/request"));
    expect(posts).toEqual([`${ORIGIN_A}/api/admin/updates/request`]);
    expect(logic.state.notice).toBeNull();
    await logic.cleanup();
    await features.cleanup();
  });
});
