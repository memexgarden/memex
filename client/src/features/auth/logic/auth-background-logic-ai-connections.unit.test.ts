import { expect, it } from "vitest";
import type { AiProviderConnectionSummary } from "@app/common/features/ai-runtime/types";
import {
  SETTINGS_CONFIG,
  type UserSettings,
} from "@app/common/features/users/types";
import {
  authUser,
  createAuthBackground,
  userDoc,
} from "../utils/test-auth-background";

const CODEX: AiProviderConnectionSummary = {
  id: "6355afcd-9a8f-4c6b-b346-57ce4c2a7f36",
  provider: "codex",
  authMode: "subscription",
  status: "connected",
};

function settingsWith(
  aiProviderConnections: AiProviderConnectionSummary[],
): UserSettings {
  const settings = structuredClone(SETTINGS_CONFIG) as UserSettings;
  settings.aiChat.config.aiProviderConnections = aiProviderConnections;
  return settings;
}

const connectionsOf = (user: { settings?: UserSettings } | null | undefined) =>
  user?.settings?.aiChat.config.aiProviderConnections;

it("keeps the connected AI account when it reads the profile again, until a refresh finds it gone", async () => {
  // The profile of the server names no connected AI account.
  const t = createAuthBackground({
    signedInAs: authUser("a"),
    users: [userDoc("a", { settings: settingsWith([]), updated_at: 20 })],
    cachedUser: userDoc("a", { settings: settingsWith([CODEX]) }),
  });
  await t.logic.initialize();
  await t.logic.refreshCurrentUser();
  const cached = await t.logic.readCachedCurrentUserForBoot();
  expect(cached?.updated_at).toBe(20);
  expect(connectionsOf(cached)).toEqual([CODEX]);

  await t.logic.updateCachedCurrentUserSettings({
    userId: "a",
    settings: settingsWith([]),
    isSave: false,
  });
  await t.logic.refreshCurrentUser();
  expect(connectionsOf(await t.logic.readCachedCurrentUserForBoot())).toEqual(
    [],
  );
});

it("does not give the AI account of one person to the next", async () => {
  const t = createAuthBackground({
    signedInAs: authUser("b"),
    users: [userDoc("b", { settings: settingsWith([]) })],
    cachedUser: userDoc("a", { settings: settingsWith([CODEX]) }),
  });
  await t.logic.initialize();
  await t.logic.refreshCurrentUser();
  const cached = await t.logic.readCachedCurrentUserForBoot();
  expect(cached?.id).toBe("b");
  expect(connectionsOf(cached)).toEqual([]);
});
