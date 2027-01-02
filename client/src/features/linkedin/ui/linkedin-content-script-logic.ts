import { Effect } from "effect";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type {
  SiteButtonsHost,
  SitePressListener,
} from "@/features/core/live/site-buttons/types";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { Logic } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { linkedInButtons, type LinkedInPostRequest } from "./linkedin-buttons";

type LinkedInContentScriptLogicDeps = ContentScriptServicesDeps & {
  services: { logger: LoggerServiceInterface };
};

type TagPickerRequest = Extract<
  ExtUIEvent,
  { type: "linkedinPostTagPickerRequested" }
>;

/** Answers the menu items that `linkedin-buttons.ts` adds to the page. */
export class LinkedInContentScriptLogic extends Logic<
  LinkedInContentScriptLogicDeps,
  Record<string, never>
> {
  private uiEvents?: EventEmitter<ExtUIEvent>;
  /** True while the presses from before the app run. */
  private isConnecting = false;
  /** Such a press, when the runtime did not give its events yet. */
  private earlyTagPicker: TagPickerRequest | null = null;

  constructor(deps: LinkedInContentScriptLogicDeps) {
    super({ deps, initialState: {} });
  }

  attachEvents(events: EventEmitter<ExtUIEvent>): void {
    this.uiEvents = events;
    if (this.earlyTagPicker) events.emitDetached(this.earlyTagPicker);
    this.earlyTagPicker = null;
  }

  protected override async onInitialize(): Promise<void> {
    this.isConnecting = true;
    this.registerCleanup(
      connectSiteButtons(linkedInButtons, {
        document: this.deps.document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
    );
    this.isConnecting = false;
  }

  protected override async onCleanup(): Promise<void> {
    this.earlyTagPicker = null;
  }

  private readonly host: SiteButtonsHost<LinkedInPostRequest> = {
    // A save needs only this Logic. The tag picker loads when it opens.
    prepare: () => {},
    use: (request, onChange = () => {}) => {
      const { postUrl } = request;
      if (!postUrl) {
        onChange("failed");
        this.logLostPost(request.action);
      } else if (request.action === "save") {
        this.savePost({ ...request, postUrl }, onChange);
      } else if (request.action === "tag") {
        this.openTagPicker(postUrl, request.pill);
        onChange("done");
      }
    },
    // No item opens a page of Memex.
    openTab: () => {},
  };

  private logLostPost(action: LinkedInPostRequest["action"]): void {
    const { logger } = this.deps.services;
    if (action === "save") {
      logger.error("Memex: Could not find LinkedIn post URL to save");
    } else if (action === "tag") {
      logger.error("Memex: Could not find LinkedIn post URL to tag");
    } else {
      logger.error("Memex: Could not find LinkedIn post URL to open");
    }
  }

  private openTagPicker(postUrl: string, targetElement: HTMLElement): void {
    const request: TagPickerRequest = {
      type: "linkedinPostTagPickerRequested",
      postUrl,
      targetElement,
    };
    if (this.uiEvents) {
      this.uiEvents.emitDetached(request);
    } else if (this.isConnecting) {
      this.earlyTagPicker = request;
    } else {
      this.deps.services.logger.error(
        "Memex: Could not open LinkedIn tag picker",
      );
    }
  }

  private savePost(
    post: { postUrl: string; quotedPostUrl?: string },
    onChange: SitePressListener,
  ): void {
    onChange("running");
    void runBoundaryEffect(
      saveLinkedInPostEffect({
        ...post,
        onChange,
        deps: this.deps,
        getUiEvents: () => this.uiEvents,
      }),
    );
  }
}

/** The save and its result finish also after the script stops. */
function saveLinkedInPostEffect({
  postUrl,
  quotedPostUrl,
  onChange,
  deps,
  getUiEvents,
}: {
  postUrl: string;
  quotedPostUrl?: string;
  onChange: SitePressListener;
  deps: LinkedInContentScriptLogicDeps;
  getUiEvents: () => EventEmitter<ExtUIEvent> | undefined;
}): Effect.Effect<void> {
  const { bgModules, services } = deps;
  const saveRequest = { id: generateUUID(), url: postUrl };
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const { userId } = yield* deps.readSaveAccount();
      getUiEvents()?.emitDetached({
        type: "showSaveNotification",
        notificationType: "linkedin",
        status: "saving",
        saveRequest,
      });
      const entity = yield* Effect.tryPromise({
        try: () =>
          bgModules.pageInteractions.saveContentEntity({
            data: {
              type: "linkedin",
              url: postUrl,
              ...(quotedPostUrl ? { quoted_post_url: quotedPostUrl } : {}),
            },
            responseMode: "content",
            waitForFetch: true,
            waitForEnrichment: false,
            expectedUserId: userId,
          }),
        catch: (error) => error,
      });
      onChange("done");
      getUiEvents()?.emitDetached({
        type: "showSaveNotification",
        notificationType: "linkedin",
        status: "success",
        saveRequest: { ...saveRequest, entity },
      });
      getUiEvents()?.emitDetached({
        type: "onboarding_completeSubsteps",
        substepIds: ["save-content-linkedin"],
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          onChange("failed");
          bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "linkedin:save-post",
              errorClass: "red",
            },
          });
          getUiEvents()?.emitDetached({
            type: "showSaveNotification",
            notificationType: "linkedin",
            status: "error",
            saveRequest,
          });
          services.logger.error("Memex: Failed to save LinkedIn post", {
            error,
          });
        }),
      ),
    ),
  );
}
