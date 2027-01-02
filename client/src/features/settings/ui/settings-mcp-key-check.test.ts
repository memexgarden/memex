import { expect, it } from "vitest";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { SettingsLogic } from "./logic";

it("keeps the stored MCP key while the page cannot check for one, and checks again", async () => {
  const app = await setupSharedReadApp();
  const { bgModules, globalLogic, sql, firstUser } = app;
  const storedKey = async () => {
    const { rows } = await sql.query<{ key: string }>(
      "select settings->'mcpServer'->>'apiKey' as key from public.user_profiles where id=$1",
      [firstUser.id],
    );
    return rows[0].key;
  };
  const { apiKey } = await bgModules.settings.generateMcpApiKey();
  const reports: unknown[] = [];
  bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") reports.push(event.options?.context);
  });
  const goOnline = app.failRequests("user_profiles");
  const { logic } = await setupLogicTest(
    {},
    () =>
      new SettingsLogic({
        services: app.uiServices,
        bgModules,
        globalLogic,
        storage: {} as never,
        initialInputs: {
          events: globalLogic.events,
          uiCapabilities: createAppUICapabilities(),
          userProfileImageService: app.uiServices.userProfileImage,
        },
      }),
  );
  await expect
    .poll(() => logic.state.sensitiveSettingHintsError)
    .toBe("Memex could not check if you already have a key.");
  expect(reports).toContain("settings-load-key-hints");
  goOnline();

  await logic.generateMcpApiKey();
  expect(await storedKey()).toBe(apiKey);
  expect(logic.state.revealedMcpApiKey).toBeNull();

  logic.retryKeyHints();
  await expect
    .poll(() => logic.state.sensitiveSettingHints?.mcpApiKey)
    .toMatch(/\*+$/);
  expect(logic.state.sensitiveSettingHintsError).toBeNull();

  await logic.generateMcpApiKey();
  expect(logic.state.revealedMcpApiKey).not.toBe(apiKey);
  expect(await storedKey()).toBe(logic.state.revealedMcpApiKey);
}, 30_000);
