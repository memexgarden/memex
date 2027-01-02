import { Effect } from "effect";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AiRuntimeConnection } from "@app/common/features/ai-runtime/types";
import type { InstanceBackupSettings } from "@app/common/features/self-hosting/utils/backup-settings";
import { AiRuntimeClientService } from "@/features/ai-runtime/services/ai-runtime-client-service";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { AdminUpdateService } from "@/features/self-hosting/services/admin-update-service";
import { attempt } from "@/features/self-hosting/utils/attempt";
import type {
  AdminStatus,
  InstanceBackupsResponse,
} from "@/features/self-hosting/services/types";
import { FeatureSettingsGlobalPlugin } from "@/features/self-hosting/ui/feature-settings-global-plugin";
import { SettingsLogic } from "./logic";

const ORIGIN = "https://memex.example";

const backupSettings = (
  overrides: Partial<InstanceBackupSettings> = {},
): InstanceBackupSettings => ({
  mode: "off",
  folder: "",
  endpoint: "",
  bucket: "",
  region: "",
  editable: true,
  includesFiles: true,
  ...overrides,
});

/** The server of the instance. It answers when the test says so. */
class HeldAdminServer extends AdminUpdateService {
  readonly asked: PromiseWithResolvers<AdminStatus | null>[] = [];
  readonly backupReads: PromiseWithResolvers<InstanceBackupsResponse>[] = [];
  readonly backupSaves: PromiseWithResolvers<InstanceBackupSettings>[] = [];

  override status() {
    const answer = Promise.withResolvers<AdminStatus | null>();
    this.asked.push(answer);
    return attempt(() => answer.promise);
  }

  override getBackups() {
    const answer = Promise.withResolvers<InstanceBackupsResponse>();
    this.backupReads.push(answer);
    return attempt(() => answer.promise);
  }

  override saveBackups() {
    const answer = Promise.withResolvers<InstanceBackupSettings>();
    this.backupSaves.push(answer);
    return attempt(() => answer.promise);
  }
}

/** The provider runtime. A validation ends when the test says so. */
class HeldRuntime extends AiRuntimeClientService {
  readonly validations: PromiseWithResolvers<AiRuntimeConnection>[] = [];
  preferenceReads = 0;

  override validateConnection() {
    const answer = Promise.withResolvers<AiRuntimeConnection>();
    this.validations.push(answer);
    return answer.promise;
  }

  override getTaskPreferenceEffect() {
    return Effect.sync(() => {
      this.preferenceReads++;
      return null;
    });
  }
}

/** The settings page of an instance, for the first of two accounts. */
async function openSettings({ hosted = false }: { hosted?: boolean } = {}) {
  const app = await setupSharedReadApp();
  const { bgModules, globalLogic } = app;
  const runtime = new HeldRuntime({ getAccessToken: async () => "token" });
  app.services.aiRuntime = runtime;
  const adminServer = new HeldAdminServer();
  const failures: unknown[] = [];
  bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") failures.push(event.options?.context);
  });
  const features = new FeatureSettingsGlobalPlugin({
    services: {
      adminUpdate: adminServer,
      auth: { getCurrentSession: async () => ({ accessToken: "token" }) },
    },
    api: { background: { errorHandling: bgModules.errorHandling } },
  } as never);
  await features.initialize();
  onTestFinished(() => features.cleanup());
  const createPage = async () => {
    const beforeAsked = adminServer.asked.length;
    const { logic } = await setupLogicTest(
      { skipInitialization: true },
      () =>
        new SettingsLogic({
          services: { ...app.uiServices, adminUpdate: adminServer },
          bgModules,
          globalLogic,
          storage: {} as never,
          selfHostingFeatures: features.reader,
          initialInputs: {
            events: globalLogic.events,
            uiCapabilities: createAppUICapabilities(),
            userProfileImageService: app.uiServices.userProfileImage,
            ...(hosted
              ? {}
              : {
                  instanceAdminContext: {
                    publicOrigin: ORIGIN,
                    userId: app.firstUser.id,
                  },
                }),
          },
        }),
    );
    const started = logic.initialize();
    if (!hosted) {
      await vi.waitFor(() =>
        expect(adminServer.asked).toHaveLength(beforeAsked + 1),
      );
    } else {
      await started;
    }
    return {
      logic,
      finishStart: async () => {
        adminServer.asked[beforeAsked].resolve({});
        await started;
        failures.length = 0;
      },
    };
  };
  const first = await createPage();
  return {
    logic: first.logic,
    runtime,
    failures,
    adminServer,
    features,
    reopen: createPage,
    /** Ends the first admin check and the other reads of the page. */
    finishStart: first.finishStart,
    signInSecond: async () => {
      await app.switchTo(app.second);
      globalLogic.acceptAuthenticatedUser(app.secondUser);
    },
    startValidation: async () => {
      const validation = first.logic.validateAiRuntimeConnection("c1");
      await vi.waitFor(() => expect(runtime.validations).toHaveLength(1));
      return { validation, reply: runtime.validations[0] };
    },
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("the check of the instance admin", () => {
  it("opens the admin access only on the answer of the server", async () => {
    const page = await openSettings();
    expect(page.logic.state.instanceAdminAccess).toBeNull();
    page.adminServer.asked[0].resolve({});
    await vi.waitFor(() =>
      expect(page.logic.state.instanceAdminAccess).toBe(true),
    );

    const refused = page.logic.checkInstanceAdminAccess();
    expect(page.logic.state.instanceAdminAccess).toBeNull();
    await vi.waitFor(() => expect(page.adminServer.asked).toHaveLength(2));
    page.adminServer.asked[1].resolve(null);
    await refused;
    expect(page.logic.state.instanceAdminAccess).toBe(false);
    expect(page.logic.state.instanceAdminAccessError).toBe(false);
  }, 15000);

  it("does not open the access for the next account", async () => {
    const page = await openSettings();
    await page.signInSecond();
    page.adminServer.asked[0].resolve({});
    await settled();

    expect(page.logic.state.instanceAdminAccess).toBeNull();
  }, 15000);

  it("keeps the access of the newest check", async () => {
    const page = await openSettings();
    await page.finishStart();
    const earlier = page.logic.checkInstanceAdminAccess();
    await vi.waitFor(() => expect(page.adminServer.asked).toHaveLength(2));
    const newest = page.logic.checkInstanceAdminAccess();
    await vi.waitFor(() => expect(page.adminServer.asked).toHaveLength(3));

    page.adminServer.asked[2].resolve(null);
    await newest;
    page.adminServer.asked[1].resolve({});
    await earlier;

    expect(page.logic.state.instanceAdminAccess).toBe(false);
  }, 15000);

  it("closes the access and reports a check that throws", async () => {
    const page = await openSettings();
    await page.finishStart();
    page.adminServer.status = () =>
      attempt(() => {
        throw new Error("no fetch");
      });
    await page.logic.checkInstanceAdminAccess();

    expect(page.logic.state.instanceAdminAccess).toBe(false);
    expect(page.logic.state.instanceAdminAccessError).toBe(true);
    expect(page.failures).toEqual(["settings-instance-admin-access"]);
  }, 15000);
});

describe("the validation of a provider connection", () => {
  it("shows and reports a failure one time", async () => {
    const page = await openSettings();
    await page.finishStart();
    const { validation, reply } = await page.startValidation();
    reply.reject(new Error("The sign-in expired"));
    await validation;

    expect(page.logic.state.aiConnectionErrors).toEqual({
      c1: "Could not check this account. Try again.",
    });
    expect(page.logic.state.aiRuntimeValidatingConnections.c1).toBe(false);
    expect(page.failures).toEqual(["settings-ai-runtime-validation-failed"]);
  }, 15000);

  it("does not show the next account a failure and reads nothing for it", async () => {
    const page = await openSettings();
    await page.finishStart();
    const { validation, reply } = await page.startValidation();
    await page.signInSecond();
    const { preferenceReads } = page.runtime;
    reply.reject(new Error("The sign-in expired"));
    await validation;

    expect(page.logic.state.aiConnectionErrors).toEqual({});
    expect(page.runtime.preferenceReads).toBe(preferenceReads);
    expect(page.failures).toEqual(["settings-ai-runtime-validation-failed"]);
  }, 15000);

  it("reports a failure after the page closes", async () => {
    const page = await openSettings();
    await page.finishStart();
    const { validation, reply } = await page.startValidation();
    const closed = page.logic.cleanup();
    reply.reject(new Error("The sign-in expired"));
    await Promise.all([validation, closed]);

    await vi.waitFor(() =>
      expect(page.failures).toEqual(["settings-ai-runtime-validation-failed"]),
    );
  }, 15000);
});

describe("the reminder for backups", () => {
  it("shows while backups are off for an admin and disappears once a location is saved", async () => {
    const page = await openSettings();
    expect(page.logic.state.showBackupReminder).toBe(false);
    expect(page.adminServer.backupReads).toHaveLength(0);

    await page.finishStart();
    await vi.waitFor(() =>
      expect(page.adminServer.backupReads).toHaveLength(1),
    );
    expect(page.logic.state.showBackupReminder).toBe(false);

    page.adminServer.backupReads[0].resolve({
      settings: backupSettings(),
      backups: [],
    });
    await vi.waitFor(() =>
      expect(page.logic.state.showBackupReminder).toBe(true),
    );

    const saved = Effect.runPromise(
      page.features.reader.saveBackupsEffect(ORIGIN, {
        mode: "folder",
        folder: "/backups",
      }),
    );
    await vi.waitFor(() =>
      expect(page.adminServer.backupSaves).toHaveLength(1),
    );
    page.adminServer.backupSaves[0].resolve(
      backupSettings({ mode: "folder", folder: "/backups" }),
    );
    await saved;
    expect(page.logic.state.showBackupReminder).toBe(false);
  }, 15000);

  it("stays hidden when loading backups fails and reports the failure", async () => {
    const page = await openSettings();
    await page.finishStart();
    await vi.waitFor(() =>
      expect(page.adminServer.backupReads).toHaveLength(1),
    );

    page.adminServer.backupReads[0].reject(new Error("backups unavailable"));
    await vi.waitFor(() =>
      expect(page.failures).toContain("self-hosting:features-backups-load"),
    );
    expect(page.logic.state.showBackupReminder).toBe(false);
  }, 15000);

  it.each([
    ["managed by the deployment", backupSettings({ editable: false })],
    [
      "already configured",
      backupSettings({
        mode: "s3",
        endpoint: "https://s3.example",
        bucket: "b",
      }),
    ],
  ])(
    "stays hidden when backups are %s",
    async (_label, settings) => {
      const page = await openSettings();
      await page.finishStart();
      await vi.waitFor(() =>
        expect(page.adminServer.backupReads).toHaveLength(1),
      );

      page.adminServer.backupReads[0].resolve({ settings, backups: [] });
      await settled();
      expect(page.logic.state.showBackupReminder).toBe(false);
    },
    15000,
  );

  it("stays hidden and does not load backups on hosted Memex", async () => {
    const hosted = await openSettings({ hosted: true });
    expect(hosted.adminServer.asked).toHaveLength(0);
    expect(hosted.adminServer.backupReads).toHaveLength(0);
    expect(hosted.logic.state.showBackupReminder).toBe(false);
  }, 15000);

  it("stays hidden and does not load backups for non-admins or when admin check fails", async () => {
    const page = await openSettings();
    page.adminServer.asked[0].resolve(null);
    await vi.waitFor(() =>
      expect(page.logic.state.instanceAdminAccess).toBe(false),
    );
    await settled();
    expect(page.adminServer.backupReads).toHaveLength(0);
    expect(page.logic.state.showBackupReminder).toBe(false);

    page.adminServer.status = () =>
      attempt(() => {
        throw new Error("no fetch");
      });
    await page.logic.checkInstanceAdminAccess();
    await settled();
    expect(page.adminServer.backupReads).toHaveLength(0);
    expect(page.logic.state.showBackupReminder).toBe(false);
  }, 15000);

  it("stays hidden while a new read runs on reopen and after a failed reread", async () => {
    const page = await openSettings();
    await page.finishStart();
    await vi.waitFor(() =>
      expect(page.adminServer.backupReads).toHaveLength(1),
    );
    page.adminServer.backupReads[0].resolve({
      settings: backupSettings(),
      backups: [],
    });
    await vi.waitFor(() =>
      expect(page.logic.state.showBackupReminder).toBe(true),
    );
    await page.logic.cleanup();

    // Another admin turned backups on before Settings opened again.
    const second = await page.reopen();
    await second.finishStart();
    await vi.waitFor(() =>
      expect(page.adminServer.backupReads).toHaveLength(2),
    );
    expect(second.logic.state.showBackupReminder).toBe(false);
    page.adminServer.backupReads[1].resolve({
      settings: backupSettings({
        mode: "s3",
        endpoint: "https://s3.example",
        bucket: "b",
      }),
      backups: [],
    });
    await settled();
    expect(second.logic.state.showBackupReminder).toBe(false);
    await second.logic.cleanup();

    // With cached off settings, a failed reread on a later visit shows no reminder.
    const third = await page.reopen();
    await third.finishStart();
    await vi.waitFor(() =>
      expect(page.adminServer.backupReads).toHaveLength(3),
    );
    page.adminServer.backupReads[2].resolve({
      settings: backupSettings(),
      backups: [],
    });
    await vi.waitFor(() =>
      expect(third.logic.state.showBackupReminder).toBe(true),
    );
    await third.logic.cleanup();

    const fourth = await page.reopen();
    await fourth.finishStart();
    await vi.waitFor(() =>
      expect(page.adminServer.backupReads).toHaveLength(4),
    );
    expect(fourth.logic.state.showBackupReminder).toBe(false);
    page.adminServer.backupReads[3].reject(new Error("backups unavailable"));
    await vi.waitFor(() =>
      expect(page.failures).toContain("self-hosting:features-backups-load"),
    );
    expect(fourth.logic.state.showBackupReminder).toBe(false);
  }, 15000);
});
