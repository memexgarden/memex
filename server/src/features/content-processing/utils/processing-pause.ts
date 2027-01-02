import { MAX_STAGE_ATTEMPTS } from "./continue-request";
import type { QueueStage } from "./reopen-stages";

const CREDIT_PAUSE_MS = 10 * 60_000;
const FIRST_OUTAGE_PAUSE_MS = 60_000;
const MAX_OUTAGE_PAUSE_MS = 15 * 60_000;
// The lookup sends these ids in its address, which has a limited length.
const MAX_FAILED_TESTS = 50;
const MAX_SUSPECTS = 1_000;

type StagesOfItem = { requestId: string; stages: QueueStage[] };
/** The failures of a stage since an item last completed it. */
type StageFailures = {
  count: number;
  firstRequestId: string;
  hasOtherItems: boolean;
};
/**
 * - `item`: a try of this item is used up.
 * - `unknown`: only this item fails, and no other item shows that the provider
 *   works. The item keeps its tries and nothing else waits for it.
 * - `outage`: several items fail, so the queue pauses.
 */
type FailureCause = "item" | "unknown" | "outage";

function getSuspectKey(requestId: string, stage: QueueStage): string {
  return `${stage}:${requestId}`;
}

function isRepeated({ count }: StageFailures): boolean {
  return count >= MAX_STAGE_ATTEMPTS;
}

/**
 * Decides when the queue may start work. After a pause, one item at a time
 * tests whether the provider works again. Each stage uses other providers, so
 * only an item that completes the stage shows that its provider works.
 */
export class ProcessingPause {
  private resumeAt = 0;
  private isTesting = false;
  private outagePauseMs = 0;
  private readonly users = new Map<string, number>();
  private readonly failedTests = new Map<string, QueueStage[]>();
  private readonly failing = new Map<QueueStage, StageFailures>();
  /** The stages that caused the pause. One item that never works causes none. */
  private readonly pausedStages = new Set<QueueStage>();
  /**
   * The items that failed a stage until another item completed it. They use up
   * their tries for that stage and cannot start a pause.
   */
  private readonly suspects = new Set<string>();

  canStart(now: number, running: number, concurrency: number): boolean {
    return now >= this.resumeAt && running < (this.isTesting ? 1 : concurrency);
  }

  /** A restart would forget the outage, and items would use up their tries. */
  isInOutage(now: number): boolean {
    return this.outagePauseMs > 0 && now < this.resumeAt;
  }

  listPausedUserIds(now: number): string[] {
    for (const [userId, resumeAt] of this.users) {
      if (resumeAt <= now) this.users.delete(userId);
    }
    return [...this.users.keys()];
  }

  listResumeTimes(): number[] {
    return [this.resumeAt, ...this.users.values()];
  }

  /**
   * The items that failed since the pause began. Another item tests first, so
   * that an item that never works cannot hold up the others.
   */
  listFailedTests(): string[] {
    return [...this.failedTests.keys()];
  }

  /** Every waiting item failed, so each of them can test again. */
  repeatTests(): void {
    this.failedTests.clear();
  }

  recordSuccess(
    now: number,
    { requestId, stages: completed }: StagesOfItem,
  ): void {
    // An item that started before the pause proves nothing about its cause.
    if (now < this.resumeAt) return;
    for (const stage of completed) {
      const failures = this.failing.get(stage);
      this.failing.delete(stage);
      this.pausedStages.delete(stage);
      if (failures && isRepeated(failures)) {
        this.addSuspect(failures.firstRequestId, stage);
      }
      this.suspects.delete(getSuspectKey(requestId, stage));
    }
    if (this.pausedStages.size > 0) return;
    for (const [failedId, stages] of this.failedTests) {
      if (failedId === requestId) continue;
      for (const stage of stages) this.addSuspect(failedId, stage);
    }
    this.isTesting = false;
    this.outagePauseMs = 0;
    this.failedTests.clear();
  }

  /** Without a user, the credits of the whole instance are gone. */
  pauseWithoutCredits(
    now: number,
    item: StagesOfItem,
    userId: string | null,
  ): void {
    if (userId) {
      this.users.set(userId, now + CREDIT_PAUSE_MS);
      return;
    }
    this.addFailures(item);
    for (const stage of item.stages) this.pausedStages.add(stage);
    this.addFailedTest(item);
    this.resumeAt = Math.max(this.resumeAt, now + CREDIT_PAUSE_MS);
    this.isTesting = true;
  }

  recordTemporaryFailure(now: number, item: StagesOfItem): FailureCause {
    const isPaused = now < this.resumeAt;
    const isNormal = !isPaused && !this.isTesting;
    const isSuspect = item.stages.some((stage) =>
      this.suspects.has(getSuspectKey(item.requestId, stage)),
    );
    if (isNormal && isSuspect) return "item";
    const repeated = this.addFailures(item).filter(isRepeated);
    if (isNormal) {
      if (repeated.length === 0) return "item";
      if (!repeated.some(({ hasOtherItems }) => hasOtherItems)) {
        return "unknown";
      }
    }
    for (const stage of item.stages) {
      const failures = this.failing.get(stage);
      if (failures?.hasOtherItems && isRepeated(failures)) {
        this.pausedStages.add(stage);
      }
    }
    this.addFailedTest(item);
    // In a new outage, an earlier failure no longer tells who is at fault.
    this.suspects.clear();
    if (isPaused) return "outage";
    this.outagePauseMs = Math.min(
      this.outagePauseMs * 2 || FIRST_OUTAGE_PAUSE_MS,
      MAX_OUTAGE_PAUSE_MS,
    );
    this.resumeAt = now + this.outagePauseMs;
    this.isTesting = true;
    return "outage";
  }

  private addFailures({ requestId, stages }: StagesOfItem): StageFailures[] {
    return stages.map((stage) => {
      const earlier = this.failing.get(stage);
      const firstRequestId = earlier?.firstRequestId ?? requestId;
      const failures = {
        count: (earlier?.count ?? 0) + 1,
        firstRequestId,
        hasOtherItems:
          earlier?.hasOtherItems === true || firstRequestId !== requestId,
      };
      this.failing.set(stage, failures);
      return failures;
    });
  }

  private addSuspect(requestId: string, stage: QueueStage): void {
    if (this.suspects.size >= MAX_SUSPECTS) this.suspects.clear();
    this.suspects.add(getSuspectKey(requestId, stage));
  }

  private addFailedTest({ requestId, stages }: StagesOfItem): void {
    if (this.failedTests.size >= MAX_FAILED_TESTS) this.failedTests.clear();
    this.failedTests.set(requestId, stages);
  }
}
