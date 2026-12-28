import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { CryptoServiceInterface } from "@app/common/features/core/services/types";
import type {
  AnalyticsConsent,
  MeasuredServer,
  ProductAnalyticsEvent,
} from "@app/common/features/product-analytics/types";
import type {
  AuthBackgroundEvent,
  AuthBackgroundRemoteInterface,
} from "@/features/auth/logic/types";
import type {
  BackgroundModuleDeps,
  BackgroundModuleRemoteInterface,
} from "@/features/core/live/background-worker/common";
import type {
  SettingsBackgroundEvent,
  SettingsBackgroundRemoteInterface,
} from "@/features/settings/logic/types";
import type { ProductAnalyticsServiceInterface } from "../services/types";
import type { AnalyticsChoiceStorage } from "../storage/analytics-choice-storage";

/** What Memex sends of a person who gave no answer yet. */
export type BeforeAnswer =
  /** On a self-hosted server, in the mobile app and in the extension. */
  | "nothing"
  /** Counts without an ID, where the law asks for a yes before more. */
  | "counted"
  /** Under a code and without recordings, so that the first visit belongs to the account. */
  | "connected";

export type ProductAnalyticsBackgroundEvent = {
  type: "statusChanged";
  status: ProductAnalyticsStatus;
};

export interface ProductAnalyticsStatus {
  /**
   * False where nothing is ever sent, such as in the Obsidian plugin, for an
   * account that is no longer measured, and for a guest, who has no account to
   * save a choice to.
   */
  canChoose: boolean;
  consent: AnalyticsConsent;
  /** The person made no choice yet, and may be asked for one. */
  shouldAsk: boolean;
  beforeAnswer: BeforeAnswer;
}

/** The question to a visitor of the website, who has no account yet. */
export interface WebsiteUsageQuestionState {
  isOpen: boolean;
  /** On the page that explains it, the question stays after an answer. */
  consent: AnalyticsConsent;
  beforeAnswer: BeforeAnswer;
}

export interface ProductAnalyticsBackgroundRemoteInterface extends BackgroundModuleRemoteInterface<ProductAnalyticsBackgroundEvent> {
  /** Never fails. What the person does not allow is dropped. */
  track(event: ProductAnalyticsEvent): Promise<void>;
  getStatus(): Promise<ProductAnalyticsStatus>;
  /**
   * A yes applies when it is saved, and a no at once. Fails when the account
   * cannot save it. Then the answer from before applies again.
   */
  setConsent(consent: NonNullable<AnalyticsConsent>): Promise<void>;
  /**
   * This page sends nothing more of the account, which says no for its other
   * devices, if it can save that. True when something can be on its way.
   */
  endForDeletion(options: { userId: string }): Promise<boolean>;
}

export interface ProductAnalyticsBackgroundDeps {
  services: Pick<BackgroundModuleDeps["services"], "errorHandling"> & {
    crypto: Pick<CryptoServiceInterface, "digest" | "randomBytes">;
  };
  storage: {
    user: Pick<BackgroundModuleDeps["storage"]["user"], "updateUserSettings">;
  };
  auth: Pick<
    AuthBackgroundRemoteInterface,
    "getCurrentAuthUser" | "getCurrentUser"
  > & { events: Pick<EventEmitter<AuthBackgroundEvent>, "listen"> };
  settings: Pick<SettingsBackgroundRemoteInterface, "refreshSettings"> & {
    events: Pick<EventEmitter<SettingsBackgroundEvent>, "listen">;
  };
  /** Null when this copy of Memex measures no use. */
  server: MeasuredServer | null;
  beforeAnswer: BeforeAnswer;
  analytics: ProductAnalyticsServiceInterface;
  choiceStorage: AnalyticsChoiceStorage;
  now: () => number;
}
