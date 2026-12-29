import type {
  SaveNotificationState,
  SaveNotificationTagPickerState,
} from "@/features/global-ui-state/types";
import type { TagEntity } from "@app/common/features/page-interactions/types";
import type {
  KeyboardShortcut,
  UserSettings,
} from "@app/common/features/users/types";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { BackgroundModuleRemoteInterface } from "@/features/core/live/background-worker/common";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { KeyboardShortcutsServiceInterface } from "@/features/keyboard-shortcuts/types";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import type {
  RpcCallOptions,
  RpcRuntimeEvents,
} from "@/features/web-extension-rpc/types";

export type Tab =
  | "notes"
  | "search"
  | "ask-search"
  | "agent-chat"
  | "reader"
  | "settings"
  | "help"
  | "videoTranscript";

export const YOUTUBE_STORAGE_KEYS = {
  isInterfaceVisible: "memex-youtube-interface-visible",
  playbackSpeed: "memex-youtube-playback-speed",
};

export interface SaveNotificationProps {
  notification?: SaveNotificationState;
  onClose?: () => void;
  onAddCredits?: () => void;
  tagPicker?: SaveNotificationTagPickerState;
  onAddTag?: () => void;
  onTagSelected?: (tag: TagEntity) => void;
  onCloseTagPicker?: () => void;
  onInteractionChange?: (kind: "hover" | "focus", active: boolean) => void;
  tagShortcut?: KeyboardShortcut;
  /** Room for a bar at the top of the page. */
  topInset?: string;
}

/** What the standby needs from the account to stand in for the in-page UI. */
export interface PageStandbySettings {
  userId: string;
  theme: "light" | "dark" | "system";
  /** Null when the settings hide the corner button on this page. */
  trigger: {
    position: "top" | "bottom";
    size: "small" | "medium" | "large";
  } | null;
  /** Whether a text selection opens the highlight tooltip on this page. */
  opensOnSelection: boolean;
  /** The colour value of the next highlight. */
  highlightColor: string | undefined;
  shortcuts: UserSettings["shortcuts"];
}

export type PageStandbyPlan =
  | { kind: "load-ui" }
  | { kind: "signed-out" }
  | { kind: "standby"; settings: PageStandbySettings };

export type PersonalPageStatus = Awaited<
  ReturnType<PageInteractionsBackgroundRemoteInterface["getPersonalPageStatus"]>
>;

export interface PageStandbyStatus {
  /** Null when nobody is signed in. */
  userId: string | null;
  externalId: string;
  status: PersonalPageStatus;
}

export type InPageStandbyBackgroundEvent = { type: "nothing" };

export interface InPageStandbyBackgroundRemoteInterface extends BackgroundModuleRemoteInterface<InPageStandbyBackgroundEvent> {
  /** Reads only local data, unless the profile was never cached. */
  readPagePlan(
    params: { url: string },
    options?: RpcCallOptions,
  ): Promise<PageStandbyPlan>;
  /** A failed read for an account that has since changed returns null. */
  readPageStatus(
    params: { url: string },
    options?: RpcCallOptions,
  ): Promise<PageStandbyStatus | null>;
}

/** What the in-page UI takes over from the standby that loaded it. */
export interface InPageStandbyHandoff {
  /**
   * Brings the calls and the events of the background to the UI. The standby
   * answers until `handleUiReady`, and then the UI gets what waited.
   */
  runtimeEvents: RpcRuntimeEvents;
  keyboardShortcuts: KeyboardShortcutsServiceInterface;
  /**
   * The saved status that the standby read for this page, once. Undefined
   * when it read none for this account and page. The signal stops the read
   * from then on, because the read can outlive the standby.
   */
  takePageStatus(params: {
    userId: string;
    externalId: string;
    signal: AbortSignal;
  }): Promise<PersonalPageStatus | undefined>;
  /** The corner button that stays until the button of the in-page UI shows. */
  trigger: StandbyTriggerHandoff;
  /** The toolbar of a selection handles its events from now on. */
  handleToolbarReady(
    events: EventEmitter<ExtUIEvent>,
    isOpenPage: IsOpenPage,
  ): void;
  /**
   * That toolbar is on the page, so the standby takes its own away. Returns
   * the position of the button that had the focus of the keyboard.
   */
  handleToolbarShown(): number | null;
  /** The in-page UI handles its events from now on. */
  handleUiReady(events: EventEmitter<ExtUIEvent>, isOpenPage: IsOpenPage): void;
}

/**
 * Whether this address is the page that is open now. The in-page UI brings it,
 * because its rules for addresses would be more code in each tab.
 */
export type IsOpenPage = (url: string) => boolean;

export interface StandbyTriggerHandoff {
  isRevealed(): boolean;
  /** Takes the button away. Returns what the keyboard did on it. */
  release(): StandbyTriggerKeyboard;
}

interface StandbyTriggerKeyboard {
  hasFocus: boolean;
  /** Space went down and did not come up yet. */
  isSpaceDown: boolean;
}
