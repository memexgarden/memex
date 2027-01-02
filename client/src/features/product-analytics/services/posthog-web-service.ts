import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { Effect, Semaphore } from "effect";
import type {
  CaptureResult,
  PostHog,
  PostHogConfig,
} from "posthog-js/dist/module.no-external";
import { getControlName } from "../utils/control-name";
import { toSafeEvent } from "../utils/event-privacy";
import { isProductAnalyticsEventName } from "../utils/event-names";
import {
  hideAttribute,
  hideText,
  RECORDING_BLOCK_SELECTOR,
} from "../utils/recording-privacy";
import { isSavedAddress, toSafePageUrl } from "../utils/safe-values";
import {
  createStyleClassCheck,
  type IsStyleClass,
} from "../utils/style-classes";
import type {
  AnalyticsAccess,
  AnalyticsContext,
  ProductAnalyticsServiceInterface,
} from "./types";

type OutgoingEvent = CaptureResult | null;

type StoredAccess = Extract<
  AnalyticsAccess,
  { mode: "visitor" | "identified" }
>;

const isRecorded = (access: AnalyticsAccess) =>
  access.mode === "identified" && access.isRecorded;

const CLICK_EVENTS = new Set(["$autocapture", "$rageclick", "$dead_click"]);
const MAX_WAITING_EVENTS = 50;
const MAX_CLICKS = 20;

/** PostHog in a page of Memex. Loads its library only when something may be sent. */
export class PostHogWebService implements ProductAnalyticsServiceInterface {
  private access: AnalyticsAccess = { mode: "off" };
  private posthog: PostHog | null = null;
  private waiting: ProductAnalyticsEvent[] = [];
  private clicks: Array<{ at: number; control: string }> = [];
  private endTimer: number | undefined;
  /** A page that opened during a pause. It counts for whoever turns out to use it. */
  private hasMissedPage = false;
  /** The open page was counted without an ID, before a yes. */
  private isPageCountedWithoutId = false;
  private readonly turn = Semaphore.makeUnsafe(1);
  private readonly isStyleClass: IsStyleClass;
  /** The page before Memex, when this visit may tell its site. */
  private readonly referrer: string | undefined;

  constructor(
    private readonly deps: {
      projectKey: string;
      apiHost: string;
      window: Window;
      now: () => number;
      getContext: () => AnalyticsContext;
    },
  ) {
    this.isStyleClass = createStyleClassCheck(deps.window.document);
    this.referrer = this.readReferrer();
  }

  /**
   * The browser keeps the page before the first one through later pages and
   * reloads. So it counts only for a new visit that began at a page of Memex.
   */
  private readReferrer(): string | undefined {
    const { document, location, performance } = this.deps.window;
    const [load] = performance.getEntriesByType("navigation");
    const isVisit = (load as PerformanceNavigationTiming)?.type === "navigate";
    return isVisit && !isSavedAddress(location.href)
      ? document.referrer
      : undefined;
  }

  applyAccess(access: AnalyticsAccess): Effect.Effect<void, unknown> {
    this.access = access;
    const isOff = access.mode === "off" || access.mode === "paused";
    const keepsVisitor = access.mode === "paused" && access.keepsVisitor;
    if (isOff) this.dropWaiting();
    this.endInTime(access);
    return this.turn.withPermit(
      Effect.gen({ self: this }, function* () {
        // A newer call replaced this one while it waited.
        if (this.access !== access || keepsVisitor) return;
        if (isOff) {
          this.leaveStoredMode();
          return;
        }
        const posthog = yield* this.load({
          recording: isRecorded(access),
        });
        if (this.access !== access) return;
        if (access.mode === "anonymous") {
          this.isPageCountedWithoutId = true;
          if (posthog.get_explicit_consent_status() !== "pending")
            this.leaveStoredMode();
        } else {
          this.enterStoredMode(posthog, access);
        }
        if (this.hasMissedPage) posthog.capture("$pageview");
        this.hasMissedPage = false;
        for (const event of this.waiting.splice(0)) this.send(posthog, event);
      }),
    );
  }

  capture(event: ProductAnalyticsEvent): void {
    if (!this.mayCount()) return;
    if (this.posthog) {
      this.send(this.posthog, event);
    } else if (this.waiting.length < MAX_WAITING_EVENTS) {
      this.waiting.push(event);
    }
  }

  private mayCount(): boolean {
    const { access, deps } = this;
    if (access.mode === "off" || access.mode === "paused") return false;
    if (access.mode === "visitor" || access.endsAt === null) return true;
    return deps.now() < access.endsAt;
  }

  /**
   * Ends the recording and forgets the ID on a page that stays open.
   * `beforeSend` drops what a late timer lets through.
   */
  private endInTime(access: AnalyticsAccess): void {
    const { window, now } = this.deps;
    window.clearTimeout(this.endTimer);
    if (!("endsAt" in access) || access.endsAt === null) return;
    this.endTimer = window.setTimeout(() => {
      this.access = { mode: "off" };
      this.dropWaiting();
      this.leaveStoredMode();
    }, access.endsAt - now());
  }

  private dropWaiting(): void {
    this.waiting = [];
    this.hasMissedPage = false;
  }

  private send(posthog: PostHog, event: ProductAnalyticsEvent): void {
    const { name, ...properties } = event;
    posthog.capture(name, properties);
  }

  private load({
    recording,
  }: {
    recording: boolean;
  }): Effect.Effect<PostHog, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (recording)
        yield* Effect.tryPromise(
          () => import("posthog-js/dist/posthog-recorder"),
        );
      if (this.posthog) return this.posthog;
      const [{ posthog }] = yield* Effect.tryPromise(() =>
        Promise.all([
          import("posthog-js/dist/module.no-external"),
          import("posthog-js/dist/dead-clicks-autocapture"),
        ]),
      );
      this.deps.window.document.addEventListener("click", this.noteClick, {
        capture: true,
        passive: true,
      });
      posthog.init(this.deps.projectKey, this.getConfig());
      this.posthog = posthog;
      return this.posthog;
    });
  }

  /** The browser keeps an ID. PostHog joins the one of a visitor to the account. */
  private enterStoredMode(posthog: PostHog, access: StoredAccess): void {
    // Otherwise the way of this person would begin at their second page.
    this.hasMissedPage ||= this.isPageCountedWithoutId;
    this.isPageCountedWithoutId = false;
    const analyticsId =
      access.mode === "identified" ? access.analyticsId : null;
    if (this.holdsOtherAccount()) posthog.reset(true);
    posthog.set_config({
      disable_session_recording: !isRecorded(access),
    });
    if (posthog.get_explicit_consent_status() !== "granted")
      posthog.opt_in_capturing({ captureEventName: false });
    if (analyticsId && posthog.get_distinct_id() !== analyticsId)
      posthog.identify(analyticsId);
  }

  /** The library still has the ID of an account that is not the one of now. */
  private holdsOtherAccount(): boolean {
    const { access, posthog } = this;
    const analyticsId =
      access.mode === "identified" ? access.analyticsId : null;
    return (
      posthog?.get_property("$user_state") === "identified" &&
      posthog.get_distinct_id() !== analyticsId
    );
  }

  /** Ends the recording and leaves nothing in the browser. */
  private leaveStoredMode(): void {
    const { posthog } = this;
    posthog?.set_config({
      disable_session_recording: true,
      opt_out_capturing_by_default: true,
    });
    posthog?.opt_out_capturing();
    // Without a stored choice the library counts without storage.
    posthog?.clear_opt_in_out_capturing();
    const { projectKey, window } = this.deps;
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (const key of Object.keys(storage)) {
        if (key.includes(projectKey)) storage.removeItem(key);
      }
    }
  }

  private noteClick = (event: Event): void => {
    this.clicks.push({
      at: Date.now(),
      control: getControlName(event.composedPath()[0] ?? event.target),
    });
    if (this.clicks.length > MAX_CLICKS) this.clicks.shift();
  };

  private getClickedControl(event: CaptureResult): string {
    const at = event.properties.$dead_click_event_timestamp;
    if (typeof at !== "number") return this.clicks.at(-1)?.control ?? "other";
    const click = this.clicks.findLast((candidate) => candidate.at <= at + 50);
    return click?.control ?? "other";
  }

  /** The library sends nothing that this does not return. When it throws, the event is dropped. */
  private beforeSend = (event: OutgoingEvent): OutgoingEvent => {
    const { access } = this;
    if (!event) return null;
    // The account can change while the library loads.
    const isEarly = access.mode === "paused" || this.holdsOtherAccount();
    if (isEarly || !this.mayCount()) {
      this.hasMissedPage ||= isEarly && event.event === "$pageview";
      return null;
    }
    if (event.event === "$snapshot" && !isRecorded(access)) return null;
    // In this mode only events without an ID may leave.
    if (
      access.mode === "anonymous" &&
      event.properties.$cookieless_mode !== true
    )
      return null;
    const context = this.deps.getContext();
    if (event.event !== "$snapshot") Object.assign(event.properties, context);
    if (CLICK_EVENTS.has(event.event))
      event.properties.control = this.getClickedControl(event);
    return toSafeEvent(event, {
      isKnownEvent: isProductAnalyticsEventName,
      referrer: context.server === "hosted" ? this.referrer : undefined,
      isStyleClass: this.isStyleClass,
    });
  };

  private getConfig(): Partial<PostHogConfig> {
    const { mode } = this.access;
    return {
      api_host: this.deps.apiHost,
      before_send: this.beforeSend,
      // With this pair, a person whom we may only count starts without storage.
      cookieless_mode: "on_reject",
      opt_out_capturing_by_default: mode !== "visitor" && mode !== "identified",
      person_profiles: "identified_only",
      persistence: "localStorage",
      // Both come from `toSafeEvent`. After a yes, the library still keeps the
      // first address of a session in this browser, and `beforeSend` drops it.
      save_campaign_params: false,
      save_referrer: false,
      disable_session_recording: true,
      session_recording: {
        // Raw events, so that beforeSend can filter them. The request is
        // compressed as a whole.
        compress_events: false,
        maskAllInputs: true,
        maskInputFn: hideText,
        maskTextSelector: "*",
        maskTextFn: hideText,
        maskAttributeFn: (name, value) =>
          hideAttribute(name, value, this.isStyleClass),
        blockSelector: RECORDING_BLOCK_SELECTOR,
        maskCapturedNetworkRequestFn: (request) => ({
          ...request,
          name: toSafePageUrl(request.name),
        }),
        slimDOMOptions: "all",
        collectFonts: false,
        captureJsonLd: false,
        captureCanvas: { recordCanvas: false },
        recordCrossOriginIframes: false,
        recordHeaders: false,
        recordBody: false,
      },
      enable_recording_console_log: false,
      capture_pageview: "history_change",
      capture_pageleave: true,
      capture_dead_clicks: true,
      rageclick: true,
      autocapture: {
        dom_event_allowlist: ["click"],
        capture_copied_text: false,
      },
      mask_all_text: true,
      mask_all_element_attributes: true,
      mask_personal_data_properties: true,
      capture_exceptions: false,
      capture_heatmaps: false,
      capture_performance: false,
      disable_surveys: true,
      disable_product_tours: true,
      disable_conversations: true,
      disable_external_dependency_loading: true,
      advanced_disable_feature_flags: true,
      advanced_disable_feature_flags_on_first_load: true,
      advanced_disable_toolbar_metrics: true,
    };
  }
}
