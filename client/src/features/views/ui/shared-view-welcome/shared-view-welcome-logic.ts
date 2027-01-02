import { Cause, Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { TaskState } from "@app/common/features/core/logic/logic";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { cacheRead } from "@/features/core/utils/cache-read";
import { isCloudOutage } from "@/features/core/utils/is-cloud-outage";
import { isAccountChangedError } from "@/features/core/utils/require-current-account";
import type {
  GetViewOutput,
  JoinViewInput,
} from "@app/common/features/views/types";

export interface SharedViewWelcomeState {
  loadState: TaskState;
  loadError: string | null;
  /** Memex could not be reached or could not answer. A retry can succeed. */
  hasLoadFailed: boolean;
  joinState: TaskState;
  joinError: string | null;
  viewOutput: GetViewOutput | null;
  joinedViewId: string | null;
}

export interface SharedViewWelcomeLogicDeps {
  bgModules: ExtUIContextType["bgModules"];
  token: string;
}

export interface SharedViewWelcomeInputs {
  onNotViewToken: () => void;
}

function normalizeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function getJoinedDashboardViewUrl(viewId: string): string {
  const searchParams = new URLSearchParams();
  searchParams.set("viewId", viewId);

  return `/dashboard?${searchParams.toString()}`;
}

export class SharedViewWelcomeLogic extends Logic<
  SharedViewWelcomeLogicDeps & { initialInputs: SharedViewWelcomeInputs },
  SharedViewWelcomeState
> {
  constructor(
    deps: SharedViewWelcomeLogicDeps & {
      initialInputs: SharedViewWelcomeInputs;
    },
  ) {
    super({
      deps,
      initialState: {
        loadState: "pristine",
        loadError: null,
        hasLoadFailed: false,
        joinState: "pristine",
        joinError: null,
        viewOutput: null,
        joinedViewId: null,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    await this.loadView();
  }

  retryLoad = (): Promise<void> => this.loadView();

  /** An outage keeps the page, because the token can still be right. */
  private async loadView(): Promise<void> {
    const signal = this.signal;
    await this.executeTask("load", () =>
      this.readView().pipe(
        Effect.tapCause((cause) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            const error = Cause.squash(cause);
            if (!isCloudOutage(error)) {
              this.currentInputs.onNotViewToken();
              return;
            }
            this.setState({ hasLoadFailed: true });
            this.deps.bgModules.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "shared-view-welcome:load",
                errorClass: "yellow",
              },
            });
          }),
        ),
      ),
    );
  }

  private readView(): Effect.Effect<void, unknown> {
    const { search } = this.deps.bgModules;
    return cacheRead((signal) =>
      search.getView({ token: this.deps.token }, { signal }),
    ).pipe(
      Effect.map((viewOutput) =>
        this.setState({ viewOutput, hasLoadFailed: false }),
      ),
      // A sign-in while the page opens does not make the token wrong.
      Effect.catch((error) =>
        isAccountChangedError(error) ? this.readView() : Effect.fail(error),
      ),
    );
  }

  joinView = async (role: JoinViewInput["role"]) => {
    if (this.state.joinState === "running") {
      return;
    }
    if (
      role === "writer" &&
      this.state.viewOutput?.canJoinAsCollaborator !== true
    ) {
      return;
    }

    const signal = this.signal;
    await this.executeTask("join", () =>
      Effect.gen({ self: this }, function* () {
        const viewOutput = yield* Effect.tryPromise({
          try: () =>
            this.deps.bgModules.search.joinView({
              token: this.deps.token,
              role,
            }),
          catch: (error) => new Error(normalizeErrorMessage(error)),
        });
        this.setState({
          loadState: "success",
          viewOutput,
          joinedViewId: viewOutput.view.id,
        });
        // The join finishes after the page is left, and then the URL belongs to another page.
        if (!signal.aborted) {
          window.history.replaceState(
            window.history.state,
            "",
            getJoinedDashboardViewUrl(viewOutput.view.id),
          );
        }
      }).pipe(Effect.uninterruptible),
    );
  };
}
