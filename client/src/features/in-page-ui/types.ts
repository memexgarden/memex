import type {
  SaveNotificationState,
  SaveNotificationTagPickerState,
} from "@/features/global-ui-state/types";
import type { TagEntity } from "@app/common/features/page-interactions/types";
import type {
  KeyboardShortcut,
  ShortcutActionId,
  UserSettings,
} from "@app/common/features/users/types";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { StandingSiteButtons } from "@/features/core/live/site-buttons/types";
import type { BackgroundModuleRemoteInterface } from "@/features/core/live/background-worker/common";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { KeyboardShortcutsServiceInterface } from "@/features/keyboard-shortcuts/types";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import type {
  RpcCallOptions,
  RpcRuntimeEvents,
} from "@/features/web-extension-rpc/types";
import type { StandbySelectionState } from "./ui/standby/standby-text-selection";

export type Tab =
  | "notes"
  | "search"
  | "ask-search"
  | "agent-chat"
  | "reader"
  | "settings"
  | "help"
  | "videoTranscript";

export const MOBILE_SYSTEM_TOOLTIP_KEY = "mobile-system-tooltip";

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
  /** The settings are for what the person does while the UI loads. */
  | { kind: "load-ui"; settings?: PageStandbySettings }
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

/** A shortcut of the settings as the fields of its `keydown` event. */
export interface PreparsedShortcut {
  id: ShortcutActionId;
  code: string;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  /** Also runs with Shift down, which changes what the action does. */
  anyShift: boolean;
}

/** What a page without the in-page UI needs from the settings. */
export interface PageWakeSettings extends Pick<
  PageStandbySettings,
  "theme" | "trigger" | "opensOnSelection" | "highlightColor"
> {
  /** Only the ones that run on this page. */
  shortcuts: PreparsedShortcut[];
}

type PageWakePlan =
  /** The same as in `PageStandbyPlan`. */
  | { kind: "load-ui"; settings?: PageWakeSettings }
  | { kind: "signed-out" }
  | { kind: "standby"; settings: PageWakeSettings };

export interface PageWakeCheckResult {
  plan: PageWakePlan;
  /** Null when the background could not read it. */
  page: PageStandbyStatus | null;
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
  /** The plan and the status in one answer. A failed status loads the UI. */
  readPageWakeCheck(
    params: { url: string },
    options?: RpcCallOptions,
  ): Promise<PageWakeCheckResult>;
}

/** A key that waits for the shortcuts, with the page of that moment. */
export interface EarlyKey {
  event: KeyboardEvent;
  url: string;
  /** The person can select other text before the key runs. */
  selection: Range | null;
}

/** What the in-page UI takes over from the standby that loaded it. */
export interface InPageStandbyHandoff {
  /**
   * Brings the calls and the events of the background to the UI. The standby
   * answers until `handleUiReady`, and then the UI gets what waited.
   */
  runtimeEvents: RpcRuntimeEvents;
  /** The keys from before the standby knew the shortcuts, once. */
  takeEarlyKeys?(): EarlyKey[];
  /** Without it the UI uses its own. */
  keyboardShortcuts?: KeyboardShortcutsServiceInterface;
  /**
   * The saved status that the standby read for this page, once. Undefined
   * when it read none for this account and page. Aborting the signal stops
   * waiting for the pending read without cancelling the underlying background
   * message.
   */
  takePageStatus(params: {
    userId: string;
    externalId: string;
    signal: AbortSignal;
  }): Promise<PersonalPageStatus | undefined>;
  trigger?: StandbyTriggerHandoff;
  /** The buttons of the site that stand on the page already. */
  siteButtons?: StandingSiteButtons;
  /**
   * The settings of the page, and the selection as the person sees it now. For
   * the site shell, which follows selections as the standby does. Null while
   * the background did not answer.
   */
  passOnSelection?(): {
    settings: PageWakeSettings;
    selection: StandbySelectionState;
  } | null;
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
  /** The button of the UI shows. Returns what the keyboard did before it. */
  release(): StandbyTriggerKeyboard;
}

interface StandbyTriggerKeyboard {
  hasFocus: boolean;
  /** Space went down and did not come up yet. */
  isSpaceDown: boolean;
}
