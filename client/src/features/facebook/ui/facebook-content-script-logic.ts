import { Cause, Effect } from "effect";
import type { FacebookReelSaveType } from "@app/common/features/content-tags/types";
import { hydrateUserSettingsFromStorage } from "@app/common/features/core/utils/settings/user-settings-serialization";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { Logic } from "@app/common/features/core/logic/logic";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type { SiteButtonsHost } from "@/features/core/live/site-buttons/types";
import { KeyedSavesPlugin } from "@/features/core/logic/keyed-saves-plugin";
import { isAccountChangedError } from "@/features/core/utils/require-current-account";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  failedFeedSaveRequest,
  reportFeedSaveFailureEffect,
} from "@/features/social-media/utils/report-feed-save-failure";
import { facebookButtons, type FacebookReelRequest } from "./facebook-buttons";

/** Answers what `facebook-buttons.ts` hears on the page. */
export class FacebookContentScriptLogic extends Logic<
  ContentScriptServicesDeps,
  Record<string, never>,
  never,
  { saves: KeyedSavesPlugin }
> {
  private uiEvents?: EventEmitter<ExtUIEvent>;

  constructor(deps: ContentScriptServicesDeps) {
    super({
      deps,
      initialState: {},
      plugins: { saves: () => new KeyedSavesPlugin() },
    });
  }

  protected override async onInitialize(): Promise<void> {
    this.registerCleanup(
      connectSiteButtons(facebookButtons, {
        document: this.deps.document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
    );
  }

  private readonly host: SiteButtonsHost<FacebookReelRequest> = {
    // This Logic is all that a save needs.
    prepare: () => {},
    // Facebook shows its own state, and the message of the save tells the rest.
    use: ({ url, saveType }) => this.startSave(url, saveType),
    // No button on Facebook opens a page of Memex.
    openTab: () => {},
  };

  attachEvents(events: EventEmitter<ExtUIEvent>): void {
    this.uiEvents = events;
  }

  private startSave(url: string, saveType: FacebookReelSaveType): void {
    const saveKey = `${saveType}:${url}`;
    if (this.plugins.saves.state.pendingByKey[saveKey]) {
      return;
    }
    void this.plugins.saves.save(saveKey, () =>
      this.saveReelEffect(url, saveType).pipe(
        Effect.tapCause((cause) => this.reportDefectEffect(cause)),
      ),
    );
  }

  /** The save handles its own failures, so only a defect gets here. */
  private reportDefectEffect(cause: Cause.Cause<never>): Effect.Effect<void> {
    return Effect.sync(() =>
      this.deps.bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error: Cause.squash(cause),
        options: { context: "cs-facebook-reel-save", errorClass: "red" },
      }),
    );
  }

  /** The save and its result finish also after the script stops. */
  private saveReelEffect(
    url: string,
    saveType: FacebookReelSaveType,
  ): Effect.Effect<void> {
    let saveRequest: { id: string; url: string } | undefined;
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const account = yield* this.deps.readSaveAccount();
        const storedSettings = yield* Effect.tryPromise({
          try: () => this.deps.bgModules.settings.getSettingsForSettingsRoute(),
          catch: (error) => error,
        });
        const settings = yield* Effect.try({
          try: () => hydrateUserSettingsFromStorage(storedSettings),
          catch: (error) => error,
        });
        if (
          !settings.facebookReelsIntegration.config.enabledSaveTypes.includes(
            saveType,
          )
        ) {
          return;
        }
        yield* account.requireSame();

        const pendingRequest = { id: generateUUID(), url };
        saveRequest = pendingRequest;
        this.uiEvents?.emitDetached({
          type: "showSaveNotification",
          notificationType: "facebook",
          status: "saving",
          saveRequest: pendingRequest,
        });
        const entity = yield* Effect.tryPromise({
          try: () =>
            this.deps.bgModules.pageInteractions.saveFacebookReelFromFeed({
              url,
              saveType,
              expectedUserId: account.userId,
            }),
          catch: (error) => error,
        });
        this.uiEvents?.emitDetached({
          type: "showSaveNotification",
          notificationType: "facebook",
          status: "success",
          saveRequest: { ...pendingRequest, entity },
        });
      }).pipe(
        Effect.catch((error) => {
          // The next account does not see a failure of this one.
          if (saveRequest || !isAccountChangedError(error)) {
            this.uiEvents?.emitDetached({
              type: "showSaveNotification",
              notificationType: "facebook",
              status: "error",
              saveRequest: failedFeedSaveRequest(saveRequest, error),
            });
          }
          return reportFeedSaveFailureEffect({
            error,
            context: "cs-facebook-reel-save",
            upgrade: { source: "facebook-reel-save" },
            deps: this.deps,
            uiEvents: this.uiEvents,
          });
        }),
      ),
    );
  }
}
