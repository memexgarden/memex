import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import type { ExtensionPermissionPromptServiceInterface } from "../services/types";

interface PermissionPromptState {
  grantState: TaskState;
  grantError: string | null;
  /** The window closes, so the buttons do not show again. */
  isGranted: boolean;
}

type Dependencies = {
  bgModules: Pick<
    ExtUIContextType["bgModules"],
    "errorHandling" | "onboarding"
  >;
  services: Pick<ExtUIContextType["services"], "logger"> & {
    permissionPrompt: ExtensionPermissionPromptServiceInterface;
  };
};

function getRequestedTabId(): number | null {
  const tabId = Number.parseInt(
    new URLSearchParams(window.location.search).get("tabId") ?? "",
    10,
  );
  return Number.isNaN(tabId) ? null : tabId;
}

export class PermissionPromptLogic extends Logic<
  Dependencies,
  PermissionPromptState
> {
  constructor(deps: Dependencies) {
    super({
      deps,
      initialState: {
        grantState: "pristine",
        grantError: null,
        isGranted: false,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    // Works at once when Chrome already gave the access. Otherwise Chrome
    // needs a click, and the buttons show.
    void this.executeTask("grant", () =>
      this.grantEffect({ isFromClick: false }),
    );
  }

  grantPermission = (): Promise<void> =>
    this.executeTask("grant", () => this.grantEffect({ isFromClick: true }));

  cancel = (): void => this.deps.services.permissionPrompt.closeWindow();

  /** Rule W: the grant is a change of the user, so it finishes after the window closes. */
  private grantEffect({
    isFromClick,
  }: {
    isFromClick: boolean;
  }): Effect.Effect<void, unknown> {
    const { signal } = this;
    const { logger, permissionPrompt } = this.deps.services;
    return Effect.gen({ self: this }, function* () {
      // Chrome needs the click, so nothing can wait before this request.
      const isGranted = yield* permissionPrompt
        .requestPermissions(["<all_urls>"])
        .pipe(
          Effect.catch((error) => {
            if (isFromClick) return Effect.fail(error);
            if (signal.aborted) return Effect.succeed(false);
            logger.info("Chrome needs a click for the page permission", {
              error,
            });
            return Effect.succeed(false);
          }),
        );
      if (!isGranted) return;

      yield* Effect.tryPromise({
        try: () =>
          this.deps.bgModules.onboarding.onAutoUpdatePermissionGranted(),
        catch: (error) => error,
      });
      yield* this.reinjectContentScript();
      if (signal.aborted) return;
      this.setState({ isGranted: true });
      permissionPrompt.closeWindow();
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() =>
          this.captureError(error, "onboarding:grant-page-permission"),
        ),
      ),
      Effect.uninterruptible,
    );
  }

  /** A failure keeps the grant: the page can also load the script again itself. */
  private reinjectContentScript(): Effect.Effect<void> {
    return this.deps.services.permissionPrompt
      .injectContentScript(getRequestedTabId())
      .pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            this.captureError(error, "onboarding:reinject-content-script"),
          ),
        ),
      );
  }

  private captureError(error: unknown, context: string): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });
  }
}
