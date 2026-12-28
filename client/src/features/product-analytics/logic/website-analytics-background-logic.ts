import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { isDemoUserId } from "@app/common/features/demo-mode/types";
import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { Effect } from "effect";
import type { MemexAuthSession } from "@/features/auth/types";
import type {
  AnalyticsAccess,
  ProductAnalyticsServiceInterface,
} from "../services/types";
import type { AnalyticsChoiceStorage } from "../storage/analytics-choice-storage";
import {
  getAnalyticsAccess,
  getChoiceAfterSignOut,
  NO_ANALYTICS_CHOICE,
  withoutAnalyticsId,
  type AnalyticsChoice,
} from "../utils/access";
import { getDecisionTime } from "../utils/answer";
import type { BeforeAnswer, WebsiteUsageQuestionState } from "./types";

interface WebsiteAnalyticsBackgroundDeps {
  beforeAnswer: BeforeAnswer;
  /** False in a browser that already says no to all tracking. */
  mayAsk: boolean;
  /** The page that explains the measuring always offers the choice. */
  isExplanation: boolean;
  /** The session that this browser holds. It can be unreadable, without a user. */
  readSession: () => Partial<Pick<MemexAuthSession, "user">> | null;
  analytics: ProductAnalyticsServiceInterface;
  choiceStorage: AnalyticsChoiceStorage;
  logger: Pick<LoggerServiceInterface, "warn">;
  now: () => number;
}

/**
 * Measures visits to the website, and asks where the law wants a yes before a
 * visit is connected to a later account. The website does not load the account,
 * so it follows the choice that the app leaves in this browser, also while the
 * page is open.
 */
export class WebsiteAnalyticsBackgroundLogic extends Logic<
  WebsiteAnalyticsBackgroundDeps,
  WebsiteUsageQuestionState
> {
  private choice: AnalyticsChoice = NO_ANALYTICS_CHOICE;

  constructor(deps: WebsiteAnalyticsBackgroundDeps) {
    super({
      deps,
      initialState: {
        isOpen: false,
        consent: null,
        beforeAnswer: deps.beforeAnswer,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    this.registerCleanup(
      this.deps.choiceStorage.subscribe(() => {
        void runBoundaryEffect(this.follow()).catch(this.reportFailure);
      }),
    );
    await runBoundaryEffect(this.follow());
  }

  choose = (consent: NonNullable<AnalyticsConsent>): void => {
    this.choice = {
      consent,
      decidedAt: getDecisionTime(this.deps.now(), this.choice),
      account: null,
      isUnsaved: true,
    };
    this.deps.choiceStorage.write(this.choice);
    void runBoundaryEffect(this.apply()).catch(this.reportFailure);
  };

  private follow(): Effect.Effect<void> {
    return Effect.suspend(() => {
      const { choiceStorage } = this.deps;
      const stored = choiceStorage.read();
      // The app could close before it noticed the sign-out.
      const isLeft = stored.account !== null && !this.isSignedIn();
      this.choice = isLeft ? getChoiceAfterSignOut(stored) : stored;
      if (isLeft) choiceStorage.write(this.choice);
      return this.apply();
    });
  }

  private apply(): Effect.Effect<void> {
    const { analytics, beforeAnswer, choiceStorage, now } = this.deps;
    return Effect.suspend(() => {
      const { choice } = this;
      this.setState({
        isOpen: this.isQuestionOpen(choice),
        consent: choice.consent,
      });
      const access: AnalyticsAccess = this.isUnknownAccount(choice)
        ? { mode: "paused", keepsVisitor: beforeAnswer === "connected" }
        : getAnalyticsAccess(choice, now(), beforeAnswer);
      // The code goes with the reason to keep it, such as after a journey.
      if (choice.account?.analyticsId && access.mode !== "identified")
        choiceStorage.write(withoutAnalyticsId(choice));
      return analytics.applyAccess(access);
    }).pipe(
      Effect.catch((error) => Effect.sync(() => this.reportFailure(error))),
    );
  }

  /**
   * Somebody who signed in and gave no answer. The website does not know whether
   * the first days of the account are over, so it counts nothing and leaves
   * the visit to the app.
   */
  private isUnknownAccount({ account, consent }: AnalyticsChoice): boolean {
    return !account && !consent && this.isSignedIn();
  }

  /**
   * To an account. A guest of a shared link and the visitor of the demo have
   * none. A session that nobody can read can still be one of an account.
   */
  private isSignedIn(): boolean {
    const session = this.deps.readSession();
    if (!session) return false;
    const { user } = session;
    return !user?.is_anonymous && !isDemoUserId(user?.id);
  }

  /** A person with an account answers in the app. */
  private isQuestionOpen(choice: AnalyticsChoice): boolean {
    const { beforeAnswer, isExplanation, mayAsk } = this.deps;
    const { account, consent } = choice;
    if (account || beforeAnswer === "nothing" || this.isUnknownAccount(choice))
      return false;
    const isNeeded = mayAsk && beforeAnswer === "counted" && consent === null;
    return isExplanation || isNeeded;
  }

  private reportFailure = (error: unknown): void =>
    this.deps.logger.warn("Website analytics failed", { error });
}
