import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import {
  MEASURED_DAYS,
  type MeasuredServer,
  type ProductAnalyticsConfig,
} from "@app/common/features/product-analytics/types";
import { createHostedAnalyticsId } from "@app/common/features/product-analytics/utils/analytics-id";
import { SETTINGS_CONFIG } from "@app/common/features/users/types";
import { onTestFinished } from "vitest";
import { setupAuthAccounts } from "@/features/auth/utils/test-auth-accounts";
import type { Session } from "@supabase/supabase-js";
import { FakeProductAnalyticsService } from "@/features/product-analytics/services/fake-product-analytics-service";
import { AnalyticsChoiceStorage } from "@/features/product-analytics/storage/analytics-choice-storage";
import type { AnalyticsChoice } from "@/features/product-analytics/utils/access";
import { CHOICE_KEY } from "@/features/product-analytics/storage/test-other-tab";
import type { BeforeAnswer } from "@/features/product-analytics/logic/types";
import { ProductAnalyticsBackgroundLogic } from "@/features/product-analytics/logic/product-analytics-background-logic";

const DAY_MS = 24 * 60 * 60 * 1000;
const CONFIG_ID = SETTINGS_CONFIG.productAnalytics.id;
export const DECIDED = "2026-12-01T12:00:00.000Z";

const webCrypto = new CryptoService(globalThis.crypto);
/** The code of an account of hosted Memex. */
export const codeOf = (userId: string) =>
  runBoundaryEffect(createHostedAnalyticsId(webCrypto, userId));

/**
 * The usage data Logic with the sign-in, settings and user storage of two new
 * accounts. The auth server, the cloud functions and PostHog are doubles.
 */
export async function setupUsageDataAccount({
  choice,
  decidedAt = DECIDED,
  account = "first",
  firstDaysEndInMs,
  server = "hosted",
  leftInBrowser,
  hasBrowserStorage = true,
  beforeAnswer = server === "hosted" ? "counted" : "nothing",
  visitorAnswer,
}: {
  /** What the first account chose before. */
  choice?: "granted" | "denied";
  decidedAt?: string;
  account?: "first" | "guest" | null;
  /** Without it, the account is as old as the test. */
  firstDaysEndInMs?: number;
  server?: MeasuredServer;
  /** What the browser kept of an earlier session. */
  leftInBrowser?: AnalyticsChoice;
  /** The extension has none. */
  hasBrowserStorage?: boolean;
  beforeAnswer?: BeforeAnswer;
  /** What the person answered on the website before the sign-in. */
  visitorAnswer?: "granted" | "denied";
} = {}) {
  const t = await setupAuthAccounts({ isNewAccount: true });
  const storeConfig = (
    config: Pick<ProductAnalyticsConfig, "consent" | "decidedAt"> &
      Partial<ProductAnalyticsConfig>,
    { user }: Session = t.first,
  ) =>
    t.sql.query(
      "update public.user_profiles set settings = coalesce(settings, '{}'::jsonb) || $2::jsonb where id = $1",
      [user.id, JSON.stringify({ [CONFIG_ID]: config })],
    );
  const storedSettings = async ({ user }: Session = t.first) => {
    const { rows } = await t.sql.query<{
      settings: Record<string, unknown> | null;
    }>("select settings from public.user_profiles where id = $1", [user.id]);
    return rows[0].settings ?? {};
  };
  if (choice) await storeConfig({ consent: choice, decidedAt });
  if (account === "first") {
    await t.signIn(t.first);
    await t.expectAccount(t.first.user.id);
  }
  if (account === "guest") await t.logic.ensureAnonymousUser();

  let passedMs = 0;
  if (firstDaysEndInMs !== undefined) {
    const user = await t.logic.getCurrentUser();
    const end = user!.created_at + MEASURED_DAYS * DAY_MS;
    passedMs = end - firstDaysEndInMs - Date.now();
  }
  const analytics = new FakeProductAnalyticsService();
  const choiceStorage = new AnalyticsChoiceStorage({
    page: hasBrowserStorage ? window : null,
  });
  if (leftInBrowser) choiceStorage.write(leftInBrowser);
  if (visitorAnswer)
    choiceStorage.write({
      consent: visitorAnswer,
      decidedAt: new Date(Date.now() + passedMs).toISOString(),
      account: null,
      isUnsaved: true,
    });
  /** Set `ready` to get the code of an account later, or never. */
  const accountCode = { ready: Promise.resolve() };
  /** A page of this browser. The page before it is gone. */
  const openPage = async (analytics = new FakeProductAnalyticsService()) => {
    const logic = new ProductAnalyticsBackgroundLogic({
      services: {
        errorHandling: t.services.errorHandling,
        crypto: {
          randomBytes: (length) => webCrypto.randomBytes(length),
          digest: async (...args) => {
            await accountCode.ready;
            return webCrypto.digest(...args);
          },
        },
      },
      storage: t.storage,
      auth: t.logic,
      settings: t.modules.settings,
      server,
      beforeAnswer,
      analytics,
      choiceStorage,
      now: () => Date.now() + passedMs,
    });
    await logic.initialize();
    onTestFinished(() => logic.cleanup());
    return { logic, analytics };
  };
  const { logic } = await openPage(analytics);
  return {
    ...t,
    auth: t.logic,
    logic,
    analytics,
    openNextPage: async () => {
      await logic.cleanup();
      return openPage();
    },
    accountCode,
    storeConfig,
    storedSettings,
    storedChoice: async (session?: Session) =>
      (await storedSettings(session))[CONFIG_ID] ?? null,
    keptInBrowser: () => localStorage.getItem(CHOICE_KEY) ?? "",
  };
}
