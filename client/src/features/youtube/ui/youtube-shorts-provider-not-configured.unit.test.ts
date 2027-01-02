import type { Window as TestWindow } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import type { SaveContentFunctionInput } from "@app/common/features/page-interactions/handlers/types";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/core/utils/social-provider-error-code";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  json,
  setUpCloudFunctionsService,
} from "@/features/cloud-functions/services/test-fixtures/cloud-functions-service-setup";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { createOutbox } from "@/features/page-interactions/logic/test-save-outbox";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import { renderCapturedShortsDom } from "./test-captured-shorts-dom";
import { YoutubeShortsContentScriptLogic } from "./youtube-shorts-content-script-logic";

describe("YouTube Shorts missing social provider error", () => {
  it.each([true, false])(
    "settles the Short and only tells its owner, account changed: %s",
    async (changed) => {
      const outbox = createOutbox();
      const app = await setupSharedReadApp({ localArea: outbox.localArea });
      app.storage.saveOutbox = outbox.storage;
      const page = window as unknown as TestWindow;
      for (const name of [
        "Element",
        "HTMLElement",
        "HTMLButtonElement",
        "MutationObserver",
      ] as const)
        vi.stubGlobal(name, page[name]);
      let user = app.first.user;
      const { service, requests } = setUpCloudFunctionsService({
        signedIn: true,
        replies: [
          () => {
            if (changed) user = app.second.user;
            return json(
              {
                error:
                  "Saving YouTube and X content is not set up on this server.",
                errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
                processingRequestId: crypto.randomUUID(),
              },
              409,
            );
          },
        ],
      });
      app.cloud.setMockResponse(
        "save-content-entity",
        (input: SaveContentFunctionInput) =>
          service.callFunction("save-content-entity", input),
      );
      renderCapturedShortsDom();
      const uiEvents = new EventEmitter<ExtUIEvent>();
      const emitted: ExtUIEvent[] = [];
      uiEvents.listen((event) => {
        emitted.push(event);
      });
      const captureError = vi.fn();
      const requestUpgradeFlow = vi.fn();
      const fakeWindow = {
        location: {
          hostname: "www.youtube.com",
          href: "https://www.youtube.com/shorts/qO_k1cFiMBM",
        },
      } as unknown as Window;

      const deps = {
        window: fakeWindow,
        document,
        readSaveAccount: createPageStateAccountReader(() => user),
        getServices: () => ({ upgradeFlow: { requestUpgradeFlow } }),
        bgModules: {
          errorHandling: { events: { emitDetached: captureError } },
          settings: {
            getSettingsForSettingsRoute: async () => ({
              youtubeShortsIntegration: { enabledSaveTypes: ["like"] },
            }),
          },
          pageInteractions: app.modules.pageInteractions,
        },
      } as unknown as ContentScriptServicesDeps;

      const logic = new YoutubeShortsContentScriptLogic(deps);
      logic.attachEvents(uiEvents);
      await logic.initialize();

      (document.querySelector("#shorts-like-btn") as HTMLElement).click();

      await vi.waitFor(() => expect(requests).toHaveLength(1));
      const { rows } = await app.sql.query<{ id: string }>(
        "select id from public.user_tags where user_id = $1 and special_type = 'like'",
        [app.first.user.id],
      );
      expect(rows).toHaveLength(1);
      expect(await requests[0].json()).toMatchObject({
        responseMode: "receipt",
        tag_ids: [rows[0].id],
      });
      await vi.waitFor(() =>
        expect(emitted).toContainEqual(
          expect.objectContaining({
            type: "showSaveNotification",
            status: "error",
            saveRequest: expect.objectContaining({ errorHandled: true }),
          }),
        ),
      );
      const errors = emitted.filter(
        (event) =>
          event.type === "showError" &&
          event.errorCode === SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
      );
      expect(errors).toHaveLength(changed ? 0 : 1);
      expect(emitted).not.toContainEqual({ type: "hideSaveNotification" });
      expect(await outbox.rows()).toEqual([]);
      expect(captureError).not.toHaveBeenCalled();
      expect(requestUpgradeFlow).not.toHaveBeenCalled();

      await logic.cleanup();
    },
  );
});
