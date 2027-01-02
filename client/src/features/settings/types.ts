import type { GlobalReader } from "@/features/core/logic/global-reader";
import type {
  ProductAnalyticsBackgroundRemoteInterface,
  ProductAnalyticsStatus,
  WebsiteUsageQuestionState,
} from "@/features/product-analytics/logic/types";
import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import type { Effect } from "effect";
import type { LogicStateStore } from "@app/common/features/core/logic/use-logic-state";
import type {
  LogicPluginLifecycle,
  TaskState,
} from "@app/common/features/core/logic/logic";
import type { AiProviderConnectionSummary } from "@app/common/features/ai-runtime/types";
import type {
  FeatureFlagsConfig,
  KeyboardShortcut,
  ShortcutActionId,
  SidebarModeLocalConfig,
  UserSettings,
} from "@app/common/features/users/types";
import type { ExtGlobalUIState } from "@/features/global-ui-state/types";
import type { XSyncStatus } from "@app/common/features/x-sync/types";

export type UsageDataChoiceClient = Pick<
  ProductAnalyticsBackgroundRemoteInterface,
  "events" | "getStatus" | "setConsent"
>;

export interface UsageDataState {
  /** Null until something on the page needs it. */
  status: ProductAnalyticsStatus | null;
}

export type UsageDataReader = GlobalReader<
  UsageDataState,
  never,
  {
    /** Reads the status again. Later changes arrive by themselves. */
    ensureStatus(): Effect.Effect<void>;
    /** Shows the choice at once, and takes it back when it could not be saved. */
    saveChoice(
      consent: NonNullable<AnalyticsConsent>,
    ): Effect.Effect<void, unknown>;
  }
>;

export interface UsageDataGlobalPluginInterface
  extends LogicPluginLifecycle, LogicStateStore<UsageDataState> {
  readonly reader: UsageDataReader;
  /** Drops the status of the earlier account. */
  reset(): void;
}

export interface UsageDataPromptProps {
  usageData: UsageDataReader;
  /** The phone library has a bar at the bottom, the other one a bar at the left. */
  place: "setup" | "phone-library" | "library";
}

export interface WebsiteUsageQuestionProps {
  question: LogicStateStore<WebsiteUsageQuestionState> & {
    choose: (consent: NonNullable<AnalyticsConsent>) => void;
  };
  /** The element of the page that shows it. */
  placeId: string;
}

export interface SettingsGlobalLogicPluginState {
  settings?: UserSettings;
  xSyncStatus?: XSyncSettingsStatus;
  settingsLoadState: TaskState;
  settingsLoadError: string | null;
  aiProviderConnectionsLoadState: TaskState;
  aiProviderConnectionsLoadError: string | null;
  settingsMutationState: TaskState;
  settingsMutationError: string | null;
}

export type ScrollbarPreferenceReader = LogicStateStore<{
  settings?: Pick<UserSettings, "hideScrollbars">;
}>;

export type XSyncSettingsStatus =
  | { state: "loaded"; userId: string; status: XSyncStatus }
  | { state: "signed-out" }
  | { state: "error" };

export type SettingsReader = GlobalReader<
  SettingsGlobalLogicPluginState,
  never
>;

export interface SettingsComponentHandle {
  hasUnsavedEdits(): boolean;
  saveUnsavedEdits(): Promise<boolean>;
}

export const AI_RUNTIME_PROVIDER_LABELS: Record<
  AiProviderConnectionSummary["provider"],
  string
> = {
  codex: "ChatGPT",
  claude: "Claude",
  grok: "Grok",
  muse: "Muse Code",
  kimi: "Kimi",
  qwen: "Qwen",
  openrouter: "OpenRouter",
};

/** The settings plugin of the global UI Logic, as other features use it. */
export interface SettingsGlobalPluginInterface
  extends
    LogicPluginLifecycle,
    LogicStateStore<SettingsGlobalLogicPluginState> {
  readonly reader: SettingsReader;
  applyViewerBridgeSnapshot(
    update: Partial<SettingsGlobalLogicPluginState>,
  ): void;
  loadXSyncStatus(): Promise<void>;
  loadSettings(): Promise<void>;
  refreshDeferredSettings(): Promise<void>;
  syncFromUserProfile(
    user: ExtGlobalUIState["user"] | null,
    fetchedSettings?: UserSettings | null,
  ): Promise<void>;
  /**
   * The settings on the page, when they belong to this account. A component
   * passes the state it shows, or the React Compiler keeps the first answer.
   */
  getSettingsOf(
    userId: string | undefined,
    state?: SettingsGlobalLogicPluginState,
  ): UserSettings | undefined;
  updateSettingConfig(
    settingId: string,
    config: Partial<Record<string, unknown>>,
  ): Promise<void>;
  loadMissingProviderRuntimeModels(): Promise<void>;
  updateFeatureFlagConfig(config: FeatureFlagsConfig): Promise<void>;
  updateShortcutActionConfig(
    actionId: ShortcutActionId,
    config: { enabled: boolean; shortcut: KeyboardShortcut },
  ): Promise<void>;
  refreshShortcutBindings(): void;
  updateHighlightColorsConfig(config: {
    defaultColor?: number;
    colorId?: string;
    colorValue?: string;
  }): Promise<void>;
  updateSidebarModeLocalConfig(
    config: Partial<SidebarModeLocalConfig>,
  ): Promise<void>;
  updateSidebarTriggerPosition(position: "top" | "bottom"): Promise<void>;
  updateSidebarTriggerSize(size: "small" | "medium" | "large"): Promise<void>;
  updateHighlightDefaultColorLocal(defaultColor: number): Promise<void>;
}
