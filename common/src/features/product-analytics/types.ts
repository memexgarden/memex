import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "../self-hosting/types.js";

/**
 * The project token of Memex at PostHog. Public by design, and no secret: each
 * page that sends events shows it, and it gives no access to the data that is
 * there (https://posthog.com/docs/privacy). Self-hosted copies use it too, once
 * a person agreed. Reviewed: RX-16
 */
export const POSTHOG_PROJECT_KEY =
  "phc_qkdFLFAAmTQoMhGUpvNLS9snQEWgkiSisCmYHTgo8ZvZ";

/** Where PostHog keeps that project. The privacy policy names this region. */
const POSTHOG_REGION = "us";
export const POSTHOG_EVENTS_ORIGIN = `https://${POSTHOG_REGION}.i.posthog.com`;
export const POSTHOG_API_ORIGIN = `https://${POSTHOG_REGION}.posthog.com`;

/** False for a build without a key. Then no usage data exists. */
export const isPostHogProjectKey = (key: string): boolean =>
  /^phc_[A-Za-z0-9]{20,}$/.test(key);

/** The kind of server that an app or extension works with. */
export type MeasuredServer = "hosted" | "self-hosted";

/**
 * Null when this server measures no use. Then nobody is asked and nothing is
 * sent. A self-hosted server has to say that it takes part: its owner can
 * switch it off, and an older version cannot delete the data again.
 */
export function getMeasuredServer({
  publicOrigin,
  posthogProjectKey,
  selfHostedUsageData,
}: {
  publicOrigin: string | undefined;
  posthogProjectKey: string;
  /** What the self-hosted server announces in its capabilities. */
  selfHostedUsageData: boolean | undefined;
}): MeasuredServer | null {
  if (!publicOrigin || !isPostHogProjectKey(posthogProjectKey)) return null;
  if (publicOrigin === HOSTED_MEMEX_PUBLIC_ORIGIN) return "hosted";
  return selfHostedUsageData === true ? "self-hosted" : null;
}

/** Null until the person chooses. */
export type AnalyticsConsent = "granted" | "denied" | null;

export interface ProductAnalyticsConfig {
  consent: AnalyticsConsent;
  decidedAt: string | null;
  /**
   * Random, and made with the first yes on a self-hosted server. The data goes
   * under its hash, so memex.garden deletes the data for nobody else. It stays
   * after a later no, because the data from before has to go with the account.
   */
  deletionKey: string | null;
}

export const DEFAULT_PRODUCT_ANALYTICS_CONFIG: ProductAnalyticsConfig = {
  consent: null,
  decidedAt: null,
  deletionKey: null,
};

/** A stored value that is not a clear yes or no counts as no choice. */
export function normalizeProductAnalyticsConfig(
  stored: Record<string, unknown> | undefined,
): ProductAnalyticsConfig {
  const consent =
    stored?.consent === "granted" || stored?.consent === "denied"
      ? stored.consent
      : null;
  const decidedAt =
    consent && typeof stored?.decidedAt === "string" ? stored.decidedAt : null;
  return {
    consent,
    decidedAt,
    deletionKey:
      typeof stored?.deletionKey === "string" ? stored.deletionKey : null,
  };
}

/** Nothing of an account is measured later than this after its creation. */
export const MEASURED_DAYS = 14;

export type SetupScreen =
  "welcome" | "agents" | "browser-extension" | "mobile-app" | "integrations";

/**
 * Every named event. The values are fixed words, counts and flags: never add
 * a title, an address, a search text or an ID of something a person saved.
 */
export type ProductAnalyticsEvent =
  | { name: "setup_screen_viewed"; screen: SetupScreen }
  | { name: "setup_finished" }
  | { name: "install_clicked" }
  | { name: "install_popup_blocked" }
  | { name: "tutorial_step_completed"; step: string }
  | { name: "agent_setup_opened"; provider: string }
  | { name: "item_saved"; content_type: string }
  | { name: "search_run"; mode: string; outcome: string; result_count: number }
  | { name: "error_happened"; context: string; severity: string }
  | { name: "consent_granted" }
  | { name: "extension_installed" }
  | {
      name: "extension_action";
      action: string;
      succeeded: boolean;
      duration_ms: number;
    };

export type ProductAnalyticsEventName = ProductAnalyticsEvent["name"];
