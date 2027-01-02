import { expect, it } from "vitest";
import { DEFAULT_AI_CHAT_SELECTED_MODEL_IDS } from "@app/common/features/ai-chat/types";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

runOnTestServer();

it("keeps server connection and model details when the toolbar is disabled during a refresh", async () => {
  const app = await setupSharedReadApp();
  const { auth, settings } = app.bgModules;
  await auth.refreshCurrentUser(false);
  const modelId = DEFAULT_AI_CHAT_SELECTED_MODEL_IDS[0];
  await app.sql.query(
    "insert into public.openrouter_models(id,provider,name) values ($1,'openai',$1) on conflict (id) do nothing",
    [modelId],
  );
  app.answerOnServer("get-current-user-settings");
  const gate = app.holdNext("memex_get_current_user_settings");
  const refresh = settings.refreshSettings();
  await gate.reached;
  await settings.disableYoutubeToolbar({ expectedUserId: app.firstUser.id });
  gate.release();

  const refreshed = await refresh;
  const cached = await auth.readCachedCurrentUserForBoot();
  for (const result of [refreshed, cached?.settings]) {
    expect(
      result?.inpageUi.find((item) => item.id === "youtubeToolbar")?.config
        ?.enabled,
    ).toBe(false);
    expect(result?.mcpConnected).toEqual({
      codex: false,
      claude: false,
      grok: false,
    });
    expect(
      result?.aiChat.config.selectedModelDetails?.map(({ id }) => id),
    ).toContain(modelId);
  }
}, 30_000);
