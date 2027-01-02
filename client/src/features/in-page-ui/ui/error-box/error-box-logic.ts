import { Effect } from "effect";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { Logic } from "@app/common/features/core/logic/logic";
import type { TaskState } from "@app/common/features/core/logic/logic";
import { runTask } from "@app/common/features/core/logic/logic-task";
import { MEMEX_ADMIN_SETTINGS_PATH } from "@app/common/features/core/utils/public-endpoints";
import { SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/self-hosting/types";
import type { UserDoc } from "@app/common/features/users/types";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import {
  getFeaturebaseHelpUrl,
  hasFeaturebaseJwtToken,
} from "@/features/core/utils/featurebase-url";
import { toastManager } from "@/features/core/ui/coss/toast";

// A toast shows a few lines at most; the full error is in the error system.
const MAX_TOAST_MESSAGE_LENGTH = 240;
const SOCIAL_PROVIDER_ADMIN_MESSAGE =
  "Saving YouTube and X requires a social provider on this server.";
const SOCIAL_PROVIDER_MEMBER_MESSAGE =
  "Saving YouTube and X is not set up on this server. Ask the server admin to add a social provider.";

function openAdminSettings(settingsUrl: string): void {
  if (window.location.origin === new URL(settingsUrl).origin) {
    window.location.assign(settingsUrl);
    return;
  }
  window.open(settingsUrl, "_blank", "noopener,noreferrer");
}

function capToastMessage(message: string): string {
  return message.length > MAX_TOAST_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_TOAST_MESSAGE_LENGTH - 1).trimEnd()}…`
    : message;
}

type ShownError = {
  id: string;
  message: string;
};

export interface ErrorBoxLogicState {
  errors: ShownError[];
  openHelpDeskState: TaskState;
  openHelpDeskError: string | null;
}

export interface ErrorBoxLogicDependencies extends ExtUIContextType<BaseGlobalUILogicType> {}

type ErrorBoxLogicInputs = Omit<
  ErrorBoxLogicDependencies,
  | "services"
  | "globalLogic"
  | "bgModules"
  | "storage"
  | "globalState"
  | "events"
> & {
  onListening?: (signal: AbortSignal) => void;
  /** Replaces the help desk, which needs the user's account. */
  onOpenHelpDesk?: () => void;
  readUser: () =>
    Pick<UserDoc, "id" | "featurebaseJwtToken"> | null | undefined;
};

export class ErrorBoxLogic extends Logic<
  Pick<
    ErrorBoxLogicDependencies,
    "services" | "bgModules" | "storage" | "events"
  > & {
    initialInputs: ErrorBoxLogicInputs;
  },
  ErrorBoxLogicState
> {
  private readonly adminCheck = new LatestRequest(() => this.signal);
  private keyboardListenerCleanup: (() => void) | null = null;

  constructor(
    deps: Pick<
      ErrorBoxLogicDependencies,
      "services" | "bgModules" | "storage" | "events"
    > & {
      initialInputs: ErrorBoxLogicInputs;
    },
  ) {
    super({
      deps,
      initialState: {
        errors: [],
        openHelpDeskState: "pristine",
        openHelpDeskError: null,
      },
    });
  }

  protected async onInitialize() {
    this.listen(this.deps.events, (event) => {
      if (event.type === "clearErrors") {
        this.closeMessagesOfEarlierAccount();
        return;
      }

      if (event.type === "showError" && event.errorCategory === "red") {
        if (event.errorCode === SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE) {
          void this.showSocialProviderNotConfiguredError();
          return;
        }
        this.showError(event);
      }
    });

    this.currentInputs.onListening?.(this.signal);
    this.addKeyboardListeners();
  }

  private showSocialProviderNotConfiguredError(): Promise<void> {
    const signal = this.adminCheck.start();
    return runTask({
      name: "socialProviderNotConfigured",
      deps: this.deps,
      signal,
      task: () => this.showSocialProviderNotConfiguredErrorEffect(signal),
    }).then(() => undefined);
  }

  private showSocialProviderNotConfiguredErrorEffect(
    signal: AbortSignal,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const publicOrigin =
        this.deps.services?.runtimeConfig?.publicOrigin?.replace(/\/+$/, "");
      const adminUpdate = this.deps.services?.adminUpdate;
      const refreshIdToken = this.deps.bgModules?.auth?.refreshIdToken;
      let isAdmin: boolean | undefined;
      if (publicOrigin && adminUpdate?.status && refreshIdToken) {
        const check = yield* Effect.tryPromise({
          try: () => refreshIdToken(),
          catch: (error) => error,
        }).pipe(
          Effect.flatMap(({ accessToken }) => {
            if (signal.aborted) return Effect.interrupt;
            return adminUpdate.status({ publicOrigin, accessToken });
          }),
          Effect.map((status) => status !== null),
          Effect.catch((error) =>
            Effect.sync(() => {
              if (!signal.aborted) {
                this.deps.bgModules?.errorHandling?.events.emitDetached({
                  type: "captureError",
                  error,
                  options: {
                    context: "error-box:social-provider-admin-check",
                    errorClass: "yellow",
                  },
                });
              }
              return undefined;
            }),
          ),
        );
        if (signal.aborted) return;
        isAdmin = check;
      }
      if (isAdmin && publicOrigin) {
        const settingsUrl = `${publicOrigin}${MEMEX_ADMIN_SETTINGS_PATH}`;
        this.showToast({
          message: SOCIAL_PROVIDER_ADMIN_MESSAGE,
          actionProps: {
            children: "Open Settings",
            onClick: () => openAdminSettings(settingsUrl),
          },
        });
        return;
      }
      this.showToast({
        message:
          isAdmin === false
            ? SOCIAL_PROVIDER_MEMBER_MESSAGE
            : "Saving YouTube and X is not set up on this server.",
      });
    });
  }

  private showError({ message }: Omit<ShownError, "id">): void {
    this.showToast({
      message,
      actionProps: {
        children: "Chat with Support",
        onClick: () => void this.openHelpDesk(),
      },
    });
  }

  private showToast({
    message,
    actionProps,
  }: {
    message: string;
    actionProps?: { children: string; onClick: () => void };
  }): void {
    const trimmedMessage = message.trim();
    if (
      !trimmedMessage ||
      this.state.errors.some((error) => error.message === trimmedMessage)
    ) {
      return;
    }
    const id = Date.now().toString() + Math.random();
    this.setState({
      errors: [...this.state.errors, { id, message: trimmedMessage }],
    });
    toastManager.add({
      id,
      type: "error",
      title: capToastMessage(trimmedMessage),
      ...(actionProps ? { actionProps } : {}),
      onClose: () => this.forgetError(id),
    });
  }

  /** Also closes the messages that other parts of the page opened. */
  private closeMessagesOfEarlierAccount(): void {
    this.adminCheck.cancel();
    toastManager.close();
    this.setState({ errors: [] });
  }

  private forgetError = (id: string) => {
    this.setState({
      errors: this.state.errors.filter((error) => error.id !== id),
    });
  };

  removeAllErrors = () => {
    for (const error of this.state.errors) toastManager.close(error.id);
    this.setState({ errors: [] });
  };

  openHelpDesk = async () => {
    if (this.currentInputs.onOpenHelpDesk) {
      this.currentInputs.onOpenHelpDesk();
      return;
    }
    await this.executeTask("openHelpDesk", () => this.openHelpDeskEffect());
  };

  private openHelpDeskEffect(): Effect.Effect<void, unknown> {
    const { signal } = this;
    return Effect.gen({ self: this }, function* () {
      const startUser = this.currentInputs.readUser();
      let jwtToken = startUser?.featurebaseJwtToken;
      if (!hasFeaturebaseJwtToken(jwtToken)) {
        const user = yield* Effect.tryPromise({
          try: () => this.deps.bgModules.auth.refreshCurrentUser(false),
          catch: (error) => error,
        });
        if (signal.aborted) return;
        const currentUser = this.currentInputs.readUser();
        // The token signs its owner in to the help desk, so never use the one
        // of an account that is no longer current.
        if (
          (startUser && currentUser?.id !== startUser.id) ||
          (user && currentUser && user.id !== currentUser.id)
        ) {
          return;
        }
        jwtToken = user?.featurebaseJwtToken;
      }
      yield* Effect.try({
        try: () => window.open(getFeaturebaseHelpUrl({ jwtToken })),
        catch: (error) => error,
      });
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          this.deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: { context: "error-box:open-help-desk", errorClass: "red" },
          });
          this.deps.events.emitDetached({
            type: "showError",
            errorCategory: "red",
            message: "Could not open support. Please try again.",
          });
        }),
      ),
    );
  }

  private handleKeyDown = (event: KeyboardEvent) => {
    if (this.state.errors.length === 0) return;
    if (event.key === "Escape") {
      // This Escape is for the messages, not for a dialog behind them.
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key !== "Enter") {
      return;
    }
    this.removeAllErrors();
  };

  private addKeyboardListeners() {
    if (this.keyboardListenerCleanup) {
      return;
    }

    document.addEventListener("keydown", this.handleKeyDown, {
      capture: true,
      signal: this.signal,
    });
    this.keyboardListenerCleanup = () => {
      document.removeEventListener("keydown", this.handleKeyDown, true);
      this.keyboardListenerCleanup = null;
    };
    this.registerCleanup(this.keyboardListenerCleanup);
  }
}
