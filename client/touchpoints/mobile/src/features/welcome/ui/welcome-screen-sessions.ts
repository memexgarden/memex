import type { HostEnvironment } from "@app/common/features/ui-environment/utils/host-environment";
import type {
  MobileBrowserNavigationStateMessage,
  MobileSidebarCommandMessage,
} from "@app/common/features/mobile-browser/types";
import {
  PendingExternalOAuthState,
  MobileBrowserWebViewSurface,
  ChildContentScriptInjectionAttempt,
} from "../utils/web-view-state-types";
import {
  SaveUrlRequestState,
  FeaturebaseJwtRequestState,
} from "../utils/save-url-request-values";
import type {
  ForwardedImageShare,
  MobileSidebarRelayMessage,
  PendingChildWebViewOpen,
  FileShareRead,
  SharedPhoto,
  WelcomeScreenOperationBase,
  WelcomeScreenReactionSnapshot,
} from "./welcome-screen-state";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { type MobileDashboardReturnState } from "./mobile-navigation-stack";
import { createMobileDocumentKey } from "./welcome-screen-helpers";
import type { MobileSharedPayloadItem } from "../utils/mobile-share-payload";

/**
 * The private mutable values of `WelcomeScreenLogic`, in one record for each
 * part of the screen. The Logic owns these records. The operation modules
 * read and write only the records that their dependency type names.
 */
export interface WelcomeScreenSessions {
  nativeBridge: { isInstanceSelectionInFlight: boolean };
  /** The website view: its main frame, document, errors and mounting. */
  child: {
    childErrorReportTimes: number[];
    /** Changes with every main-frame document of the website view. */
    childDocumentKey: string;
    /** Open chunk requests of the website view's current document. */
    childChunkRequests: { documentKey: string; inFlight: number };
    childWebViewHasOpenOverlay: boolean;
    /** When iOS last ended the web content process and the app reloaded. */
    childProcessRecoveredAt: number | null;
    /** The website view's main-frame URL and title, from native events only. */
    childMainFrameUrl: string | null;
    childMainFrameTitle: string | null;
    childWebViewMountFrame: number | null;
    pendingChildWebViewOpen: PendingChildWebViewOpen | null;
    /** The document whose page helper posted its bridge ready. */
    childPageHelperReadyDocumentKey: string | null;
    /** The device when the website view opened, or null while it is closed. */
    hostEnvironment: HostEnvironment | null;
  };
  /** The main web view: its native URL, navigation, back state and ready state. */
  main: {
    dashboardReturnState: MobileDashboardReturnState | null;
    /** The main web view's top-level URL, from native events only. */
    mainWebViewNativeUrl: string | null;
    dashboardCanConsumeBack: boolean;
    /** Whether the page in each webview has an overlay that back should close. */
    mainWebViewHasOpenOverlay: boolean;
    /** Whether a reload of the main web view would lose typed text. */
    mainWebViewHasUnsavedInput: boolean;
    /** When iOS last ended the web content process and the app reloaded. */
    mainProcessRecoveredAt: number | null;
    isMainWebViewBridgeReady: boolean;
    mainWebViewReadyFallbackTimeout: ReturnType<typeof setTimeout> | null;
    pendingDashboardRefreshAfterLinkSave: boolean;
    latestMainNavigationState: MobileBrowserNavigationStateMessage | null;
  };
  /** The content script runtime of the website view: its source and injections. */
  runtime: {
    lastChildContentScriptInjection: string | null;
    // The last document the runtime went into, with its source and version.
    // A load start keeps it: document ids are unique, and a document that
    // already got the runtime must not get it again.
    injectedChildDocumentKey: string | null;
    failedChildContentScriptInjection: string | null;
    childContentScriptInjectionAttempt: ChildContentScriptInjectionAttempt | null;
    lastChildContentScriptRetryAt: number;
    lastChildRuntimeInjectionGateLogKey: string | null;
    lastChildContentScriptUnavailableReport: string | null;
    hasStartedContentScriptCache: boolean;
    mobileContentScriptSourceLoad: number;
    isLoadingMobileContentScriptSource: boolean;
  };
  /** Save requests of links and native shares, and their timers. */
  save: {
    nativeShareSaveReturnTimeout: ReturnType<typeof setTimeout> | null;
    saveUrlRequests: Record<string, SaveUrlRequestState>;
    saveUrlRequestTimeouts: Record<string, ReturnType<typeof setTimeout>>;
    saveUrlSentPillTimeout: ReturnType<typeof setTimeout> | null;
    nativeShareSaveStartedAt: number;
    nativeShareSaveCompletedForCurrentChild: boolean;
    featurebaseJwtRequests: Record<string, FeaturebaseJwtRequestState>;
  };
  /** The sidebar view: its page, readiness and held messages. */
  sidebar: {
    sidebarVisibilityRequest: LatestRequest;
    /** The latest choice, until its save ends. */
    unsavedVisibility: { isVisible: boolean } | null;
    /** The sidebar view's top-level URL, from native events only. */
    sidebarViewNavigationUrl: string | null;
    isSidebarViewReady: boolean;
    sidebarViewHasOpenOverlay: boolean;
    pendingSidebarMessages: (
      MobileSidebarRelayMessage | MobileSidebarCommandMessage
    )[];
    pendingSidebarMessagesLength: number;
    lastSentSidebarPageContext: string | null;
  };
  /** Share intents, forwarded share items and image shares. */
  share: {
    hasResolvedInitialShareIntent: boolean;
    lastInjectedShareNonce: string | null;
    shareAccountGeneration: number;
    forwardedImageShare: ForwardedImageShare | null;
    cancelledImageShareIds: Set<string>;
    lastHandledShareSignature: string | null;
    /** The photo reads that have not ended. Each one belongs to its own share. */
    fileShareReads: Set<FileShareRead>;
    /** Adds a read to the running task; null while no task runs. */
    startFileShareRead: ((read: FileShareRead) => void) | null;
    /** The read of the share that the share library still holds. */
    currentFileShareRead: { signature: string; signal: AbortSignal } | null;
    /** Photos that wait until the dashboard has the shared image link. */
    waitingPhotos: SharedPhoto[];
    nativeShareIntentHandledForWebViewUrl: string | null | undefined;
    shareIntentRequest: LatestRequest;
    lastHandledRouteParamUrl: string | null;
    shareAccountId: string | null;
    /** The first account seen for photos that were shared before sign-in was restored. */
    firstPhotoAccounts: WeakMap<MobileSharedPayloadItem[], string>;
  };
  /** The state reactions: the last snapshot and the scheduled run. */
  reactions: {
    reactionSnapshot: WelcomeScreenReactionSnapshot | null;
    isStateReactionScheduled: boolean;
    didNotifyInitialPresentationReady: boolean;
  };
  /** The sign-in view and the auth prompt. */
  auth: {
    /** The auth web view's top-level page, as its navigation reports it. */
    authWebViewNavigationUrl: string | null;
    pendingAuthRequired: {
      reason?: string;
      openerSurface: MobileBrowserWebViewSurface;
    } | null;
    lastAuthSessionAcceptedAt: number;
    lastCompletedAuthWebViewSessionKey: string | null;
    /** The person asked to read the stored session again after a failure. */
    isRetryingSessionRead: boolean;
  };
  /** Native OAuth sign-ins and their callbacks. */
  oauth: {
    nativeSignInInFlight: boolean;
    pendingNativeOAuthResume: string | null;
    pendingExternalOAuth: PendingExternalOAuthState | null;
    lastHandledOAuthCallbackUrl: string | null;
    resumedNativeOAuthUrl: string | null;
  };
}

/**
 * The live values of the Logic and its private records. Only
 * `WelcomeScreenLogic` holds all of them. Each operation function names the
 * members that it and its callees use with `Pick<WelcomeScreenContext, ...>`.
 */
export interface WelcomeScreenContext
  extends WelcomeScreenOperationBase, WelcomeScreenSessions {}

export const createWelcomeScreenSessions = (
  getSignal: () => AbortSignal,
): WelcomeScreenSessions => ({
  nativeBridge: { isInstanceSelectionInFlight: false },
  child: {
    childErrorReportTimes: [],
    childDocumentKey: createMobileDocumentKey(),
    childChunkRequests: { documentKey: "", inFlight: 0 },
    childWebViewHasOpenOverlay: false,
    childProcessRecoveredAt: null,
    childMainFrameUrl: null,
    childMainFrameTitle: null,
    childWebViewMountFrame: null,
    pendingChildWebViewOpen: null,
    childPageHelperReadyDocumentKey: null,
    hostEnvironment: null,
  },
  main: {
    dashboardReturnState: null,
    mainWebViewNativeUrl: null,
    dashboardCanConsumeBack: false,
    mainWebViewHasOpenOverlay: false,
    mainWebViewHasUnsavedInput: false,
    mainProcessRecoveredAt: null,
    isMainWebViewBridgeReady: false,
    mainWebViewReadyFallbackTimeout: null,
    pendingDashboardRefreshAfterLinkSave: false,
    latestMainNavigationState: null,
  },
  runtime: {
    lastChildContentScriptInjection: null,
    injectedChildDocumentKey: null,
    failedChildContentScriptInjection: null,
    childContentScriptInjectionAttempt: null,
    lastChildContentScriptRetryAt: 0,
    lastChildRuntimeInjectionGateLogKey: null,
    lastChildContentScriptUnavailableReport: null,
    hasStartedContentScriptCache: false,
    mobileContentScriptSourceLoad: 0,
    isLoadingMobileContentScriptSource: false,
  },
  save: {
    nativeShareSaveReturnTimeout: null,
    saveUrlRequests: {},
    saveUrlRequestTimeouts: {},
    saveUrlSentPillTimeout: null,
    nativeShareSaveStartedAt: 0,
    nativeShareSaveCompletedForCurrentChild: false,
    featurebaseJwtRequests: {},
  },
  sidebar: {
    sidebarVisibilityRequest: new LatestRequest(getSignal),
    unsavedVisibility: null,
    sidebarViewNavigationUrl: null,
    isSidebarViewReady: false,
    sidebarViewHasOpenOverlay: false,
    pendingSidebarMessages: [],
    pendingSidebarMessagesLength: 0,
    lastSentSidebarPageContext: null,
  },
  share: {
    hasResolvedInitialShareIntent: false,
    lastInjectedShareNonce: null,
    shareAccountGeneration: 0,
    forwardedImageShare: null,
    cancelledImageShareIds: new Set<string>(),
    lastHandledShareSignature: null,
    fileShareReads: new Set(),
    startFileShareRead: null,
    currentFileShareRead: null,
    waitingPhotos: [],
    nativeShareIntentHandledForWebViewUrl: undefined,
    shareIntentRequest: new LatestRequest(getSignal),
    lastHandledRouteParamUrl: null,
    shareAccountId: null,
    firstPhotoAccounts: new WeakMap(),
  },
  reactions: {
    reactionSnapshot: null,
    isStateReactionScheduled: false,
    didNotifyInitialPresentationReady: false,
  },
  auth: {
    authWebViewNavigationUrl: null,
    pendingAuthRequired: null,
    lastAuthSessionAcceptedAt: 0,
    lastCompletedAuthWebViewSessionKey: null,
    isRetryingSessionRead: false,
  },
  oauth: {
    nativeSignInInFlight: false,
    pendingNativeOAuthResume: null,
    pendingExternalOAuth: null,
    lastHandledOAuthCallbackUrl: null,
    resumedNativeOAuthUrl: null,
  },
});
