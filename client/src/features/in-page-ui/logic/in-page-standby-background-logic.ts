import { Effect, Result } from "effect";
import {
  createFeatureFlagAccessContext,
  isFeatureFlagEnabled,
} from "@app/common/features/core/utils/settings/feature-flag-access";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { normalizeOnboardingPath } from "@app/common/features/core/utils/onboarding/onboarding-path";
import type { RuntimeConfig } from "@app/common/features/core/utils/runtime-config";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import { SHARING_VIEWS_FEATURE_FLAG_ID } from "@app/common/features/feature-flags/types";
import type {
  SidebarTriggerLocalConfig,
  UserDoc,
  UserSettings,
} from "@app/common/features/users/types";
import { LogicWithRPC } from "@/features/core/utils/rpc/logic-with-rpc";
import { runRpcRead } from "@/features/core/utils/rpc/run-rpc-read";
import type {
  InPageStandbyBackgroundEvent,
  InPageStandbyBackgroundRemoteInterface,
  PageStandbyPlan,
  PageStandbySettings,
  PageStandbyStatus,
  PageWakeCheckResult,
  PageWakeSettings,
  PersonalPageStatus,
} from "../types";
import {
  getDefaultHighlightColor,
  getHighlightColorValue,
} from "../utils/highlight-tooltip-settings";
import { preparseShortcut } from "../utils/preparsed-shortcuts";
import {
  canPageHaveUnsavedNote,
  type UnsavedNote,
} from "../utils/unsaved-note-page";

export interface InPageStandbyBackgroundDeps {
  runtimeConfig: Pick<RuntimeConfig, "isEmulator">;
  readCurrentUser(): Promise<UserDoc | null>;
  readSessionUser(): Promise<{ uid: string } | null>;
  readPersonalPageStatus(params: {
    externalId: string;
    normalizedUrl: string;
  }): Promise<PersonalPageStatus>;
  /** The settings with the defaults for everything that is not stored. */
  completeSettings(stored: UserSettings | undefined): UserSettings;
  readThemePreference(): Promise<unknown>;
  isPermissionRequestPending(): Promise<boolean>;
  /** The notes of all accounts that this browser still has to save. */
  readUnsavedNotes(): Effect.Effect<UnsavedNote[], unknown>;
  /** Pages of a connected Memex server talk to the extension. */
  isMemexOrigin(url: string): Promise<boolean>;
  /** Clears the extension badge for an unsaved page while the UI stays asleep. */
  clearPageBadge(): Promise<void>;
  /** Reports a non-fatal error when clearing the badge fails. */
  onBadgeError(error: unknown): void;
}

const read = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/** Tells a page whether its in-page UI can wait until somebody uses it. */
export class InPageStandbyBackgroundLogic extends LogicWithRPC<
  InPageStandbyBackgroundDeps,
  Record<string, never>,
  InPageStandbyBackgroundEvent,
  InPageStandbyBackgroundRemoteInterface
> {
  constructor(deps: InPageStandbyBackgroundDeps) {
    super({ deps, initialState: {} });
  }

  remoteInterface: InPageStandbyBackgroundRemoteInterface =
    this.createRemoteInterface({
      readPagePlan: this.readPagePlan,
      readPageStatus: this.readPageStatus,
      readPageWakeCheck: this.readPageWakeCheck,
      events: this.events,
    });

  readPagePlan({ url }: { url: string }): Promise<PageStandbyPlan> {
    return this.withRpcReadSignal((signal) =>
      runRpcRead(this.pagePlanEffect(url), signal),
    );
  }

  readPageStatus({ url }: { url: string }): Promise<PageStandbyStatus | null> {
    return this.withRpcReadSignal((signal) =>
      runRpcRead(this.pageStatusEffect(url), signal),
    );
  }

  readPageWakeCheck({ url }: { url: string }): Promise<PageWakeCheckResult> {
    return this.withRpcReadSignal((signal) =>
      runRpcRead(this.pageWakeCheckEffect(url), signal),
    );
  }

  private pageWakeCheckEffect(
    url: string,
  ): Effect.Effect<PageWakeCheckResult, unknown> {
    return Effect.gen({ self: this }, function* () {
      const [plan, page] = yield* Effect.all(
        [
          this.pagePlanEffect(url),
          // The in-page UI reads a failed status again, and tells the person.
          this.pageStatusEffect(url).pipe(
            Effect.catch(() => Effect.succeed(null)),
          ),
        ],
        { concurrency: "unbounded" },
      );
      const result: PageWakeCheckResult = (() => {
        const settings =
          plan.kind !== "signed-out" && plan.settings
            ? resolvePageWakeSettings(url, plan.settings)
            : undefined;
        if (
          plan.kind === "load-ui" ||
          !page ||
          !page.status.unsaved ||
          page.status.noteCount > 0
        ) {
          return { plan: { kind: "load-ui", settings }, page };
        }
        return {
          plan: settings
            ? { kind: "standby", settings }
            : { kind: "signed-out" },
          page,
        };
      })();
      // The badge of a saved page comes from its in-page UI.
      if (result.page?.status.unsaved) {
        yield* read(() => this.deps.clearPageBadge()).pipe(
          Effect.catch((error) =>
            Effect.sync(() => this.deps.onBadgeError(error)),
          ),
        );
      }
      return result;
    });
  }

  private pageStatusEffect(
    url: string,
  ): Effect.Effect<PageStandbyStatus | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const user = yield* read(() => this.deps.readCurrentUser());
      const externalId = getContentIdForUrl(url);
      if (!user) {
        return {
          userId: null,
          externalId,
          status: { page: null, unsaved: true, noteCount: 0 },
        };
      }
      const result = yield* Effect.result(
        read(() =>
          this.deps.readPersonalPageStatus({
            externalId,
            normalizedUrl: normalizeUrl(url),
          }),
        ),
      );
      if (Result.isFailure(result)) {
        const current = yield* read(() => this.deps.readSessionUser());
        if (current?.uid !== user.id) return null;
        return yield* Effect.fail(result.failure);
      }
      return { userId: user.id, externalId, status: result.success };
    });
  }

  private pagePlanEffect(url: string): Effect.Effect<PageStandbyPlan, unknown> {
    return Effect.gen({ self: this }, function* () {
      const [isMemexOrigin, isPermissionRequestPending, theme, unsavedNotes] =
        yield* Effect.all(
          [
            read(() => this.deps.isMemexOrigin(url)),
            read(() => this.deps.isPermissionRequestPending()),
            read(() => this.deps.readThemePreference()),
            this.deps.readUnsavedNotes(),
          ],
          { concurrency: "unbounded" },
        );
      if (isMemexOrigin || isPermissionRequestPending) {
        return { kind: "load-ui" };
      }
      const user = yield* read(() => this.deps.readCurrentUser());
      if (!user) return { kind: "signed-out" };
      const settings = this.deps.completeSettings(user.settings);
      const needsUi =
        unsavedNotes.some(
          (note) =>
            note.noteEntity.user_id === user.id &&
            canPageHaveUnsavedNote(note, url),
        ) ||
        isExtensionTutorialRunning(user) ||
        this.canSeeSharedNotes(user, settings);
      return {
        kind: needsUi ? "load-ui" : "standby",
        settings: resolvePageStandbySettings({
          url,
          userId: user.id,
          theme,
          settings,
        }),
      };
    });
  }

  /** Notes that others shared can be on a page that this account never saved. */
  private canSeeSharedNotes(user: UserDoc, settings: UserSettings): boolean {
    return isFeatureFlagEnabled({
      flagId: SHARING_VIEWS_FEATURE_FLAG_ID,
      config: settings.featureFlags.config,
      context: createFeatureFlagAccessContext({
        user,
        runtimeConfig: this.deps.runtimeConfig,
      }),
    });
  }
}

/** The tutorial shows its steps on every page until it is complete. */
function isExtensionTutorialRunning(user: UserDoc): boolean {
  if (!user.onboardingPath) return false;
  const { progress } = normalizeOnboardingPath(user.onboardingPath);
  return (
    progress.questionnaire != null &&
    progress["extension-tutorial-started"] != null &&
    progress.onboarding_complete == null
  );
}

function resolvePageStandbySettings({
  url,
  userId,
  theme,
  settings,
}: {
  url: string;
  userId: string;
  theme: unknown;
  settings: UserSettings;
}): PageStandbySettings {
  const isOnFor = (config: UserSettings["inpageUi"][number]["config"]) =>
    config?.enabled === true &&
    !config.blocklist?.some((item) => url.includes(item));
  const trigger = settings.inpageUi.find(({ id }) => id === "sidebarTrigger");
  const tooltip = settings.inpageUi.find(({ id }) => id === "highlightTooltip");
  const look = trigger?.localConfig as SidebarTriggerLocalConfig | undefined;
  return {
    userId,
    theme: theme === "light" || theme === "dark" ? theme : "system",
    trigger:
      trigger && isOnFor(trigger.config)
        ? {
            position: look?.position ?? "bottom",
            size: look?.size ?? "medium",
          }
        : null,
    opensOnSelection: tooltip != null && isOnFor(tooltip.config),
    highlightColor: getHighlightColorValue(
      settings,
      getDefaultHighlightColor(settings),
    ),
    shortcuts: settings.shortcuts,
  };
}

function resolvePageWakeSettings(
  url: string,
  {
    theme,
    trigger,
    opensOnSelection,
    highlightColor,
    shortcuts,
  }: PageStandbySettings,
): PageWakeSettings {
  const { enabled, blocklist } = shortcuts.config;
  const isAllowed = enabled && !blocklist?.some((item) => url.includes(item));
  return {
    theme,
    trigger,
    opensOnSelection,
    highlightColor,
    shortcuts: isAllowed ? shortcuts.actions.flatMap(preparseShortcut) : [],
  };
}
