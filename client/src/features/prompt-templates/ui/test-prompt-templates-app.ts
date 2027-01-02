import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { PromptTemplatesLogic } from "./prompt-templates-logic";

/** The template list with its real background, Storage and database. */
export async function setupTemplateList() {
  const app = await setupSharedReadApp();
  const { bgModules, globalLogic, sql, first } = app;
  const reports: unknown[] = [];
  bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") reports.push(event.options?.context);
  });
  const { logic } = await setupLogicTest(
    { skipInitialization: true },
    () =>
      new PromptTemplatesLogic({
        bgModules,
        globalLogic,
        services: app.uiServices,
        storage: {} as never,
        initialInputs: {
          events: globalLogic.events,
          uiCapabilities: createAppUICapabilities(),
        },
      }),
  );
  return {
    ...app,
    logic,
    reports,
    holdNextRequest: () => app.holdNext("user_prompt_templates"),
    countStored: async () => {
      const { rows } = await sql.query<{ count: number }>(
        "select count(*)::int as count from public.user_prompt_templates where user_id=$1",
        [first.user.id],
      );
      return rows[0].count;
    },
  };
}
