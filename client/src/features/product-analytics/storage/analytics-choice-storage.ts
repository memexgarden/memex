import { normalizeProductAnalyticsConfig } from "@app/common/features/product-analytics/types";
import {
  NO_ANALYTICS_CHOICE,
  type AnalyticsAccount,
  type AnalyticsChoice,
} from "../utils/access";

const STORAGE_KEY = "memex-product-analytics-choice";

function readAccount(value: unknown): AnalyticsAccount | null {
  const { analyticsId, createdAt } = (value ?? {}) as Partial<AnalyticsAccount>;
  if (typeof createdAt !== "number") return null;
  return {
    analyticsId: typeof analyticsId === "string" ? analyticsId : null,
    createdAt,
  };
}

/**
 * The choice on this browser. Without one it keeps nothing, except where the use
 * is connected before an answer.
 */
export class AnalyticsChoiceStorage {
  constructor(
    private readonly deps: {
      /** Null in the extension, which only follows the choice of the account. */
      page: Pick<
        Window,
        "localStorage" | "addEventListener" | "removeEventListener"
      > | null;
    },
  ) {}

  /**
   * Calls the listener when another tab of this browser changes the choice, and
   * when the Back button brings back a page that missed a change.
   */
  subscribe(listener: () => void): () => void {
    const { page } = this.deps;
    const follow = ({ key }: StorageEvent) => {
      // The key is null when the other tab removed everything.
      if (key === null || key === STORAGE_KEY) listener();
    };
    const followReturn = ({ persisted }: PageTransitionEvent) => {
      if (persisted) listener();
    };
    page?.addEventListener("storage", follow);
    page?.addEventListener("pageshow", followReturn);
    return () => {
      page?.removeEventListener("storage", follow);
      page?.removeEventListener("pageshow", followReturn);
    };
  }

  read(): AnalyticsChoice {
    try {
      const stored = this.deps.page?.localStorage.getItem(STORAGE_KEY);
      if (!stored) return NO_ANALYTICS_CHOICE;
      const value = JSON.parse(stored) as Record<string, unknown>;
      const { consent, decidedAt } = normalizeProductAnalyticsConfig(value);
      return {
        consent,
        decidedAt,
        account: readAccount(value.account),
        isUnsaved: value.isUnsaved === true,
        ...(typeof value.leftBy === "number" && { leftBy: value.leftBy }),
      };
    } catch {
      return NO_ANALYTICS_CHOICE;
    }
  }

  write(choice: AnalyticsChoice): void {
    try {
      if (choice.consent === null && !choice.account?.analyticsId)
        this.deps.page?.localStorage.removeItem(STORAGE_KEY);
      else
        this.deps.page?.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(choice),
        );
    } catch {
      // A browser can refuse storage. The choice then holds for this page.
    }
  }
}
