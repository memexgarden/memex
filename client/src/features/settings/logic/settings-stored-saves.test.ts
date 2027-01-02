import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { hydrateUserSettingsFromStorage } from "@app/common/features/core/utils/settings/user-settings-serialization";
import {
  DEFAULT_ACTION_RIBBON_ORDER,
  SETTINGS_CONFIG,
  type UserSettings,
} from "@app/common/features/users/types";
import { createDatabaseService } from "@/features/core/live/storage/database-service";
import { setupStorage } from "@/features/core/live/storage";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import {
  SettingsBackgroundLogic,
  type Deps,
} from "./settings-background-logic";
import type { SettingsBackgroundEvent } from "./types";

const { hideScrollbars, mcpServer, mobileApp } = SETTINGS_CONFIG;

/** An account with stored settings, and the background of one client. */
async function openAccount() {
  const app = await setupSharedReadApp();
  const { firstUser, modules, services, sql, storage } = app;
  const initial = structuredClone(SETTINGS_CONFIG) as UserSettings;
  Object.assign(sectionOf(initial, "sidebarTrigger"), {
    localConfig: { position: "top", size: "large" },
  });
  await Effect.runPromise(storage.user.setUserSettings(firstUser.id, initial));
  const storedRow = async () => {
    const { rows } = await sql.query<{
      settings: Record<string, Record<string, unknown>>;
    }>("select settings from public.user_profiles where id=$1", [firstUser.id]);
    return rows[0].settings;
  };
  return {
    ...app,
    settings: modules.settings,
    storedRow,
    storedSettings: async () =>
      hydrateUserSettingsFromStorage(await storedRow()),
    /** Another device of the account, with its own reads and no cache. */
    openSecondClient: () =>
      new SettingsBackgroundLogic({
        services,
        storage: setupStorage({ database: createDatabaseService(app.db) }),
        getCachedCurrentUser: async () => null,
      } as unknown as Deps),
  };
}

function sectionOf(settings: UserSettings, id: string) {
  const section = settings.inpageUi.find((item) => item.id === id);
  if (!section) throw new Error(`Expected the ${id} settings`);
  return section;
}

/** The stored settings without the one that a save changes. */
function without(
  row: Record<string, Record<string, unknown>>,
  changedId: string,
) {
  const { [changedId]: _changed, ...others } = row;
  expect(Object.keys(others)).not.toEqual([]);
  return others;
}

it("keeps a second client's edits when saving a stale settings page", async () => {
  const { settings, firstUser, storedSettings, openSecondClient } =
    await openAccount();
  const second = openSecondClient();
  const firstPage = (await settings.getSettingsForSettingsRoute())!;
  const secondPage = (await second.getSettingsForSettingsRoute())!;
  firstPage.hideScrollbars.config.enabled = true;
  Object.assign(sectionOf(secondPage, "sidebarMode"), {
    localConfig: { sidebarWidth: 520 },
  });

  await settings.updateSettings(firstPage, {
    expectedUserId: firstUser.id,
    fields: { [hideScrollbars.id]: ["enabled"] },
  });
  const shown = await second.updateSettingsForSettingsRoute(secondPage, {
    expectedUserId: firstUser.id,
    fields: { sidebarMode: ["sidebarWidth"] },
  });

  expect(shown.hideScrollbars.config.enabled).toBe(true);
  const stored = await storedSettings();
  expect(stored.hideScrollbars.config.enabled).toBe(true);
  expect(sectionOf(stored, "sidebarMode").localConfig).toMatchObject({
    sidebarWidth: 520,
  });
}, 30_000);

it("stores only the new order of the sidebar buttons", async () => {
  const { settings, storedRow } = await openAccount();
  const before = await storedRow();
  const order = DEFAULT_ACTION_RIBBON_ORDER.toReversed();

  await settings.updateActionRibbonOrder(order);

  const after = await storedRow();
  expect(after.sidebarTrigger).toEqual({
    ...before.sidebarTrigger,
    actionRibbonOrder: order,
  });
  expect(after.sidebarTrigger).toMatchObject({ position: "top" });
  expect(without(after, "sidebarTrigger")).toEqual(
    without(before, "sidebarTrigger"),
  );
}, 30_000);

it("stores a new MCP key and shows only its mask", async () => {
  const { settings, storedRow } = await openAccount();
  const before = await storedRow();

  const { apiKey } = await settings.generateMcpApiKey();

  const after = await storedRow();
  expect(after[mcpServer.id]).toEqual({ ...before[mcpServer.id], apiKey });
  expect(without(after, mcpServer.id)).toEqual(without(before, mcpServer.id));
  const { mcpApiKey } = await settings.getSensitiveSettingHints();
  expect(mcpApiKey).toMatch(/\*+$/);
  expect(mcpApiKey).not.toContain(apiKey);
}, 30_000);

it("stores the first use of the mobile app only", async () => {
  const { settings, storedRow } = await openAccount();
  const lastSeenAt = async () => (await storedRow())[mobileApp.id]?.lastSeenAt;
  expect(await lastSeenAt()).toBeNull();

  await settings.markMobileAppSeen();
  const first = await lastSeenAt();
  expect(first).toEqual(expect.any(String));
  await new Promise((resolve) => setTimeout(resolve, 5));
  await settings.markMobileAppSeen();

  expect(await lastSeenAt()).toBe(first);
}, 30_000);

it("keeps a stored save and tells the app when the browser cannot cache it", async () => {
  const { settings, modules, services, webExtAPIs, storedSettings } =
    await openAccount();
  await modules.auth.getCurrentUser();
  const events: SettingsBackgroundEvent[] = [];
  settings.events.listen((event) => {
    events.push(event);
  });
  const reports = vi.spyOn(services.errorHandling, "captureError");
  const page = (await settings.getSettingsForSettingsRoute())!;
  page.hideScrollbars.config.enabled = true;
  const failure = new Error("Resource::kQuotaBytes quota exceeded");
  webExtAPIs.storage.local.set = async () => {
    throw failure;
  };

  const saved = await settings.updateSettings(page);

  expect((await storedSettings()).hideScrollbars.config.enabled).toBe(true);
  expect(events).toMatchObject([{ type: "settingsChanged", settings: saved }]);
  expect(reports.mock.calls).toEqual([
    [failure, { context: "settings-save-cache", errorClass: "yellow" }],
  ]);
}, 30_000);
