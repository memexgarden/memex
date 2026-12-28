import { isDemoUserId } from "@app/common/features/demo-mode/types";
import {
  DEFAULT_PRODUCT_ANALYTICS_CONFIG,
  type AnalyticsConsent,
  type ProductAnalyticsEvent,
} from "@app/common/features/product-analytics/types";
import {
  SETTINGS_CONFIG,
  type UserDoc,
  type UserSettings,
} from "@app/common/features/users/types";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Effect, Semaphore } from "effect";
import { LogicWithRPC } from "@/features/core/utils/rpc/logic-with-rpc";
import type { AnalyticsAccess } from "../services/types";
import {
  getAnalyticsAccess,
  getChoiceAfterSignOut,
  getEndOfFirstDays,
  isConnected,
  isInFirstDays,
  NO_ANALYTICS_CHOICE,
  withoutAnalyticsId,
  type AnalyticsChoice,
} from "../utils/access";
import { createKeyOfAnswer, getAccountCode } from "../utils/account-code";
import {
  getDecisionTime,
  getNewest,
  isOlder,
  mergeAnswer,
  type Answer,
  type PendingSave,
} from "../utils/answer";
import { getStatus } from "../utils/status";
import { isNewOfOtherTab, settleAnswer } from "../utils/settle-answer";
import type {
  ProductAnalyticsBackgroundDeps,
  ProductAnalyticsBackgroundEvent,
  ProductAnalyticsBackgroundRemoteInterface,
  ProductAnalyticsStatus,
} from "./types";

const MAX_EARLY_EVENTS = 50;

type Account = Pick<UserDoc, "id" | "created_at">;

const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/** Keeps what is sent in step with the account and its choice. */
export class ProductAnalyticsBackgroundLogic extends LogicWithRPC<
  ProductAnalyticsBackgroundDeps,
  Record<string, never>,
  ProductAnalyticsBackgroundEvent,
  ProductAnalyticsBackgroundRemoteInterface
> {
  /** Null for a visitor. Undefined while it is unknown who it is. */
  private account: Account | null | undefined;
  private userId: string | undefined;
  /**
   * The account that is being deleted. This page sends nothing more of it, also
   * when the account cannot save its no. Its other tabs still follow the account.
   */
  private endedId: string | null = null;
  /** Counts the sessions, so that work for an earlier one stops. */
  private session = 0;
  /** Somebody signed in. The account can be known later. */
  private hasSession = false;
  /** Counts each no, which ends the work before it that still waits. */
  private refusals = 0;
  /** False until the access of this session applies. Its events wait. */
  private isSettled = false;
  private early: ProductAnalyticsEvent[] = [];
  private choice: AnalyticsChoice;
  /** The last choice that is being saved. Settings read meanwhile are old. */
  private saving: PendingSave | null = null;
  /** The newest known choice of each account. Older settings can still arrive. */
  private readonly newest = new Map<string, Answer>();
  private readonly turn = Semaphore.makeUnsafe(1);
  private readonly writes = Semaphore.makeUnsafe(1);
  private cancelChoiceEnd = () => {};

  remoteInterface: ProductAnalyticsBackgroundRemoteInterface =
    this.createRemoteInterface({
      events: this.events,
      track: this.track,
      getStatus: this.getStatus,
      setConsent: this.setConsent,
      endForDeletion: this.endForDeletion,
    });

  constructor(deps: ProductAnalyticsBackgroundDeps) {
    super({ deps, initialState: {} });
    this.choice = deps.choiceStorage.read();
  }

  protected async onInitialize(): Promise<void> {
    this.listen(this.deps.auth.events, (event) => {
      if (event.type === "accountChangeStarted") {
        this.session += 1;
        this.early = [];
        this.report(this.pause({ hasSession: true }));
      } else if (event.type === "authStateChanged") {
        this.report(this.followUser(event.user, event.hasAuthSession));
      }
    });
    this.listen(this.deps.settings.events, (event) => {
      if (event.type !== "settingsChanged") return;
      const { account } = this;
      if (!account || account.id !== event.userId) return;
      this.report(this.followAccount(account, event.settings));
    });
    this.registerCleanup(
      this.deps.choiceStorage.subscribe(() =>
        this.report(this.followOtherTab()),
      ),
    );
    await runBoundaryEffect(
      Effect.gen({ self: this }, function* () {
        const { session } = this;
        const user = yield* call(() =>
          this.deps.auth.getCurrentUser(false, { refreshIfStale: false }),
        );
        const authUser =
          user ?? (yield* call(() => this.deps.auth.getCurrentAuthUser()));
        if (session === this.session)
          yield* this.followUser(user, authUser !== null);
      }).pipe(Effect.catch((error) => this.reportFailure(error))),
    );
  }

  async track(event: ProductAnalyticsEvent): Promise<void> {
    if (this.isSettled) this.deps.analytics.capture(event);
    else if (this.early.length < MAX_EARLY_EVENTS) this.early.push(event);
  }

  async getStatus(): Promise<ProductAnalyticsStatus> {
    return this.readStatus();
  }

  private readStatus(): ProductAnalyticsStatus {
    const { account, choice, saving } = this;
    return getStatus({ account, choice, saving }, this.deps);
  }

  setConsent(consent: NonNullable<AnalyticsConsent>): Promise<void> {
    return runBoundaryEffect(
      Effect.suspend(() => {
        const { account } = this;
        return account
          ? this.answerNow(account, consent)
          : Effect.fail(new Error("Sign in to choose what Memex may measure"));
      }).pipe(Effect.uninterruptible),
    );
  }

  endForDeletion({ userId }: { userId: string }): Promise<boolean> {
    return runBoundaryEffect(
      Effect.suspend(() => {
        const { account } = this;
        if (account?.id !== userId) return Effect.succeed(false);
        this.endedId = userId;
        const { canChoose, consent } = this.readStatus();
        if (!canChoose || consent === "denied") return Effect.succeed(false);
        return this.answerNow(account, "denied").pipe(
          Effect.catch((error) => this.reportFailure(error)),
          Effect.as(true),
        );
      }).pipe(Effect.uninterruptible),
    );
  }

  private answerNow(
    account: Account,
    consent: NonNullable<AnalyticsConsent>,
  ): Effect.Effect<void, unknown> {
    const { choice, saving } = this;
    const last = saving?.accountId === account.id ? saving.answer : choice;
    const decidedAt = getDecisionTime(this.deps.now(), last);
    return this.choose(account, { consent, decidedAt });
  }

  private choose(
    account: Account,
    { consent, decidedAt }: Pick<Answer, "consent" | "decidedAt">,
    { isFromBrowser = false }: { isFromBrowser?: boolean } = {},
  ): Effect.Effect<void, unknown> {
    const answer: Answer = {
      consent,
      decidedAt,
      isUnsaved: true,
      deletionKey: createKeyOfAnswer(consent, this.deps),
    };
    // This no stays in the browser until the account has it.
    const isKept = isFromBrowser && consent === "denied";
    const before = isKept ? answer : this.getLastAnswer(account);
    const save = { accountId: account.id, answer, before, isFromBrowser };
    this.saving = save;
    return this.saveChoice(account, save).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (this.saving !== save) return;
          this.saving = null;
          // The account can say something else than this answer.
          this.announceStatus();
        }),
      ),
    );
  }

  /** Without the one that is being saved. */
  private getLastAnswer(account: Account): Answer {
    const { choice, saving } = this;
    if (saving?.accountId === account.id) return saving.before;
    return choice.isUnsaved && choice.account?.createdAt === account.created_at
      ? { ...choice, deletionKey: null }
      : this.getKnownConfig(account);
  }

  private toChoice(
    account: Account,
    { consent, decidedAt, deletionKey, isUnsaved = false }: Answer,
  ): Effect.Effect<AnalyticsChoice, unknown> {
    return Effect.gen({ self: this }, function* () {
      const analyticsId = isConnected(consent, this.deps.beforeAnswer)
        ? yield* getAccountCode({
            crypto: this.deps.services.crypto,
            server: this.deps.server,
            accountId: account.id,
            deletionKey,
          })
        : null;
      // It gets exact when the profile of a new account has loaded.
      const { created_at: createdAt } =
        this.account?.id === account.id ? this.account : account;
      return {
        consent,
        decidedAt,
        account: { analyticsId, createdAt },
        isUnsaved,
      };
    });
  }

  /**
   * A no applies at once. A yes applies when it is saved, so that recordings
   * and the data of a self-hosted server belong to an account that says so. A
   * later answer waits for this write.
   */
  private saveChoice(
    account: Account,
    save: PendingSave,
  ): Effect.Effect<void, unknown> {
    const { answer } = save;
    const isYes = answer.consent === "granted";
    const isLast = () =>
      this.saving === save && this.account?.id === account.id;
    const undo = Effect.suspend(() => {
      if (!isLast()) return Effect.void;
      this.saving = null;
      return this.applyAnswer(account, save.before);
    });
    return Effect.gen({ self: this }, function* () {
      if (!isYes) yield* this.applyAnswer(account, answer);
      const { choice, saved } = yield* this.writes
        .withPermit(
          Effect.gen({ self: this }, function* () {
            // Without the code, the account must not say yes.
            yield* this.toChoice(account, answer);
            const saved = yield* this.saveToAccount(save);
            return { saved, choice: yield* this.toChoice(account, saved) };
          }),
        )
        .pipe(Effect.tapError(() => undo));
      const known = this.newest.get(account.id);
      if (!known || !isOlder(saved, known)) this.newest.set(account.id, saved);
      if (this.saving?.accountId === account.id) this.saving.before = saved;
      save.answer = saved;
      if (isLast()) yield* this.applyChoice(choice);
      // The choice is saved. Old settings on this page must not undo it.
      yield* this.refreshSettings().pipe(
        Effect.catch((error) => this.reportFailure(error)),
      );
      if (saved.consent === "granted" && isLast())
        this.deps.analytics.capture({ name: "consent_granted" });
    });
  }

  /** Gives what the account says then. */
  private saveToAccount(save: PendingSave): Effect.Effect<Answer, unknown> {
    let config = DEFAULT_PRODUCT_ANALYTICS_CONFIG;
    return this.deps.storage.user
      .updateUserSettings(save.accountId, ({ productAnalytics }) => {
        config = mergeAnswer(productAnalytics.config, save.answer, save);
        return {
          productAnalytics: { ...SETTINGS_CONFIG.productAnalytics, config },
        };
      })
      .pipe(
        Effect.flatMap((isSaved) =>
          isSaved
            ? Effect.sync(() => config)
            : Effect.fail(new Error("The account has no profile yet")),
        ),
      );
  }

  /**
   * Nothing is sent from the moment that the session changes until it is known
   * whose it is and what that person allows. A profile can fail to load.
   */
  private followUser(
    user: UserDoc | null,
    hasAuthSession: boolean,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const session = ++this.session;
      const hasNoProfile = !user && hasAuthSession;
      const isOther =
        this.account !== undefined &&
        (hasNoProfile || user?.id !== this.userId);
      if (isOther || (this.hasSession && !hasAuthSession))
        yield* this.pause({ hasSession: hasAuthSession });
      else this.hasSession = hasAuthSession;
      if (hasNoProfile || session !== this.session) return;
      const authUser = user
        ? yield* call(() => this.deps.auth.getCurrentAuthUser())
        : null;
      if (session !== this.session) return;
      this.userId = user?.id;
      if (user && !isDemoUserId(user.id) && !authUser?.isAnonymous) {
        this.account = user;
        return yield* this.followAccount(user, user.settings);
      }
      this.account = null;
      this.hasSession = false;
      this.readFreeAnswer();
      yield* this.applyChoice(getChoiceAfterSignOut(this.choice));
    });
  }

  /** Waits for no earlier access, which can still be loading. */
  private pause({
    hasSession,
  }: {
    hasSession: boolean;
  }): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const isVisitor =
        !this.account && !this.choice.account && !this.hasSession;
      this.hasSession = hasSession;
      this.account = undefined;
      this.userId = undefined;
      this.isSettled = false;
      this.readFreeAnswer();
      const isKept = isVisitor || this.choice.consent === "denied";
      return this.applyNow(
        isKept ? getChoiceAfterSignOut(this.choice) : NO_ANALYTICS_CHOICE,
        // The visit belongs to the account that a visitor now signs in to.
        { mode: "paused", keepsVisitor: isVisitor },
      );
    });
  }

  private followAccount(
    account: Account,
    settings: UserSettings | undefined,
  ): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      this.readFreeAnswer();
      const config =
        settings?.productAnalytics?.config ?? DEFAULT_PRODUCT_ANALYTICS_CONFIG;
      return this.settle(account, this.getNewestConfig(account.id, config));
    });
  }

  /** The answer of the account, or a newer one in this browser. */
  private settle(
    account: Account,
    config: Answer,
  ): Effect.Effect<void, unknown> {
    const { choice, saving } = this;
    const isBeingSaved =
      saving?.accountId === account.id && !isOlder(saving.answer, choice);
    const isMeasured = isInFirstDays(account, this.deps.now());
    const settled = settleAnswer({ choice, account, config, isMeasured });
    if (isBeingSaved || settled.from === "account")
      return this.applyAnswer(account, config);
    if (settled.from === "browser") return this.applyChoice(settled.answer);
    // The page does not wait for this.
    return Effect.sync(() =>
      this.report(
        this.choose(account, settled.answer, { isFromBrowser: true }),
      ),
    );
  }

  /**
   * An answer of no account that another tab left: one from the website, or a no
   * that stayed after a sign-out. True when it is new here.
   */
  private readFreeAnswer(): boolean {
    const stored = this.deps.choiceStorage.read();
    const isNew =
      stored.consent !== null &&
      !stored.account &&
      isOlder(this.choice, stored);
    if (isNew) this.choice = stored;
    return isNew;
  }

  /** The answer changed in another tab. That tab only leaves a copy of it here. */
  private followOtherTab(): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const { account, saving } = this;
      const stored = this.deps.choiceStorage.read();
      if (!stored.account) {
        if (!this.readFreeAnswer() || account === undefined) return Effect.void;
        if (!account) return this.applyChoice(this.choice);
        // The person of this account gave it.
        this.choice = { ...this.choice, isUnsaved: true };
        return this.settle(account, this.getKnownConfig(account));
      }
      if (!account) return Effect.void;
      const { choice } = this;
      if (!isNewOfOtherTab({ stored, account, choice, saving }))
        return Effect.void;
      const { consent, decidedAt } = stored;
      // The other tab saved its yes before. Only the account has the key of it.
      if (consent !== "denied") return this.refreshSettings();
      this.saving = null;
      this.newest.set(account.id, { consent, decidedAt, deletionKey: null });
      return this.applyChoice(stored);
    });
  }

  private refreshSettings(): Effect.Effect<void, unknown> {
    const { settings } = this.deps;
    return call(() => settings.refreshSettings({ afterPending: true }));
  }

  private getKnownConfig({ id }: Account): Answer {
    return this.newest.get(id) ?? DEFAULT_PRODUCT_ANALYTICS_CONFIG;
  }

  private getNewestConfig(accountId: string, read: Answer): Answer {
    const { saving } = this;
    if (saving?.accountId === accountId)
      return saving.answer.consent === "granted"
        ? saving.before
        : saving.answer;
    const newest = getNewest(this.newest.get(accountId), read);
    this.newest.set(accountId, newest);
    return newest;
  }

  private applyAnswer(
    account: Account,
    answer: Answer,
  ): Effect.Effect<void, unknown> {
    const choice = this.toChoice(account, answer);
    return answer.consent === "denied"
      ? Effect.flatMap(choice, (no) => this.applyChoice(no))
      : this.apply(choice);
  }

  /** A no waits for nothing, such as an earlier access that still loads. */
  private applyChoice(choice: AnalyticsChoice): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      if (choice.consent !== "denied")
        return this.apply(Effect.succeed(choice));
      this.refusals += 1;
      return this.applyNow(choice);
    });
  }

  /** In the order of the calls, and only for the session that it was read for. */
  private apply(
    choice: Effect.Effect<AnalyticsChoice, unknown>,
  ): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const { refusals, session } = this;
      return this.turn.withPermit(
        Effect.gen({ self: this }, function* () {
          const next = yield* choice;
          if (session === this.session && refusals === this.refusals)
            yield* this.applyNow(next);
        }),
      );
    });
  }

  private applyNow(
    choice: AnalyticsChoice,
    paused?: AnalyticsAccess,
  ): Effect.Effect<void, unknown> {
    const { analytics, beforeAnswer, choiceStorage, server } = this.deps;
    return Effect.gen({ self: this }, function* () {
      const { session } = this;
      const now = this.deps.now();
      const access =
        paused ?? getAnalyticsAccess(choice, now, server && beforeAnswer);
      this.choice =
        access.mode === "identified" ? choice : withoutAnalyticsId(choice);
      choiceStorage.write(this.choice);
      this.announceStatus();
      this.endChoiceInTime(now);
      const isEnded = this.account?.id === this.endedId;
      // The choice counts, also when a blocker refuses the library of PostHog.
      yield* analytics
        .applyAccess(isEnded ? { mode: "off" } : access)
        .pipe(Effect.catch((error) => this.reportFailure(error)));
      if (session !== this.session) return;
      this.isSettled = this.account !== undefined;
      if (this.isSettled)
        for (const event of this.early.splice(0)) analytics.capture(event);
    });
  }

  private announceStatus(): void {
    this.events.emitDetached({
      type: "statusChanged",
      status: this.readStatus(),
    });
  }

  /** The choice and the code end with the first days, also on a page that stays open. */
  private endChoiceInTime(now: number): void {
    const { account } = this;
    this.cancelChoiceEnd();
    if (!account) return;
    const left = getEndOfFirstDays(account.created_at) - now;
    if (left <= 0) return;
    const end = () => {
      const answer = { ...this.choice, deletionKey: null };
      this.report(this.applyAnswer(account, answer));
    };
    const timer = setTimeout(end, left);
    this.cancelChoiceEnd = this.registerCleanup(() => clearTimeout(timer));
  }

  private report(work: Effect.Effect<void, unknown>): void {
    void runBoundaryEffect(work).catch(this.captureFailure);
  }

  private reportFailure(error: unknown): Effect.Effect<void> {
    return Effect.sync(() => this.captureFailure(error));
  }

  private captureFailure = (error: unknown): void => {
    this.deps.services.errorHandling.captureError(error, {
      context: "product-analytics",
      errorClass: "yellow",
    });
  };
}
