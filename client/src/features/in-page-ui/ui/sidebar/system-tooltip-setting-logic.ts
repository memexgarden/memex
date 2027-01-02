import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type {
  BaseGlobalUILogicType,
  ExtUIContextType,
} from "@/features/core/live/ui/types";
import { KeyedSavesPlugin } from "@/features/core/logic/keyed-saves-plugin";
import { MOBILE_SYSTEM_TOOLTIP_KEY } from "../../types";

type AppContext = ExtUIContextType<BaseGlobalUILogicType>;

interface SystemTooltipSettingState {
  isEnabled: boolean;
  loadState: TaskState;
  loadError: string | null;
}

/** Until the first read ends, a tap could write the opposite of what the reader wants. */
export const isLoadingSetting = (state: { loadState: TaskState }): boolean =>
  state.loadState === "pristine" || state.loadState === "running";

interface SystemTooltipSettingInputs {
  savedChoice?: boolean;
}

type SystemTooltipSettingDeps = Pick<AppContext, "bgModules" | "events"> & {
  initialInputs?: SystemTooltipSettingInputs;
};

/**
 * The device preference for the phone's own selection menu. A host that already
 * knows the saved choice passes it, so its switch shows it at once.
 */
export class SystemTooltipSettingLogic extends Logic<
  SystemTooltipSettingDeps,
  SystemTooltipSettingState,
  never,
  { saves: KeyedSavesPlugin }
> {
  private saved: boolean;
  private choice = 0;
  private changes = 0;

  constructor(deps: SystemTooltipSettingDeps) {
    const savedChoice = deps.initialInputs?.savedChoice;
    super({
      deps,
      initialState: {
        isEnabled: savedChoice === true,
        loadState: savedChoice === undefined ? "pristine" : "success",
        loadError: null,
      },
      plugins: { saves: () => new KeyedSavesPlugin() },
    });
    this.saved = savedChoice === true;
  }

  protected override async onInitialize(): Promise<void> {
    // Another switch, or a save that an earlier menu started, can end later.
    this.registerCleanup(
      this.deps.events.listen((event) => {
        if (event.type !== "systemTooltipChanged") return;
        // The newest choice of this switch waits for its own save.
        if (this.plugins.saves.state.pendingByKey[MOBILE_SYSTEM_TOOLTIP_KEY])
          return;
        this.changes += 1;
        this.saved = event.enabled;
        this.setState({ isEnabled: event.enabled });
      }),
    );
    if (this.state.loadState === "pristine") void this.load();
  }

  private load(): Promise<void> {
    const { signal } = this;
    const { settings } = this.deps.bgModules;
    const atStart = this.changes;
    return this.executeTask("load", () =>
      Effect.tryPromise({
        try: () => settings.getLocalSetting(MOBILE_SYSTEM_TOOLTIP_KEY),
        catch: (error) => error,
      }).pipe(
        Effect.map((value) => {
          // A change that arrived meanwhile is newer than this read.
          if (signal.aborted || this.changes !== atStart) return;
          this.saved = value === true;
          this.setState({ isEnabled: this.saved });
        }),
        Effect.tapError((error) =>
          Effect.sync(() =>
            this.report(
              error,
              "Could not load the system tooltip setting.",
              !signal.aborted,
            ),
          ),
        ),
      ),
    );
  }

  toggle = (): Promise<boolean> => {
    if (isLoadingSetting(this.state)) return Promise.resolve(false);
    const { signal } = this;
    const { bgModules, events } = this.deps;
    const isEnabled = !this.state.isEnabled;
    const choice = ++this.choice;
    this.setState({ isEnabled });
    return this.plugins.saves.save(MOBILE_SYSTEM_TOOLTIP_KEY, () =>
      Effect.tryPromise({
        try: () =>
          bgModules.settings.setLocalSetting(
            MOBILE_SYSTEM_TOOLTIP_KEY,
            isEnabled,
          ),
        catch: (error) => error,
      }).pipe(
        Effect.map(() => {
          this.saved = isEnabled;
          // oxlint-disable-next-line architecture/logic-signal, stack/logic-signal -- Rule W: the open page follows the saved choice also after the menu closes.
          events.emitDetached({
            type: "systemTooltipChanged",
            enabled: isEnabled,
          });
        }),
        Effect.catch((error) => {
          const isLatest = choice === this.choice;
          if (!signal.aborted && isLatest) {
            this.setState({ isEnabled: this.saved });
          }
          this.report(
            error,
            "Could not save the system tooltip setting.",
            isLatest,
          );
          // Each choice is absolute, so a newer one can still succeed.
          return isLatest ? Effect.fail(error) : Effect.void;
        }),
      ),
    );
  };

  private report(error: unknown, message: string, shouldNotify: boolean) {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "sidebar:system-tooltip", errorClass: "red" },
    });
    if (!shouldNotify) return;
    this.deps.events.emitDetached({
      type: "showError",
      errorCategory: "red",
      message,
    });
  }
}
