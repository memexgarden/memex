import type { ReadPriceCatalog } from "../../entitlements/types";
import { TranscriptionLogic } from "~/features/transcription/logic/transcription-logic";
import { TranscriptionsLogic } from "~/features/transcriptions/logic/transcriptions-logic";
import type { ContentBillingLogic } from "~/features/entitlements/logic/content-billing-logic";
import type { BackendLogicDeps, BackendLogicProps } from "../handlers/types";

type Pricing = {
  readCatalog: ReadPriceCatalog;
  selfHosted: boolean;
};

export function createTranscriptionWorkflow({
  readCatalog,
  storage,
  contentBilling,
  selfHosted,
}: Pick<BackendLogicProps<"elevenLabsCredentials">, "storage"> &
  Pricing & {
    contentBilling: Pick<
      ContentBillingLogic,
      "assertCanStartSaveStep" | "chargeUsageBalance"
    >;
  }): TranscriptionLogic {
  return new TranscriptionLogic({
    readCatalog,
    credentials: storage.elevenLabsCredentials,
    assertCanStartSaveStep:
      contentBilling.assertCanStartSaveStep.bind(contentBilling),
    chargeUsageBalance: contentBilling.chargeUsageBalance.bind(contentBilling),
    selfHosted,
  });
}

export function createTranscriptionWorkflows(
  { storage, services, getServerTimestamp }: BackendLogicDeps,
  contentBilling: Pick<
    ContentBillingLogic,
    "assertCanStartSaveStep" | "chargeUsageBalance"
  >,
  selfHosted: boolean,
) {
  const pricing = {
    selfHosted,
    readCatalog: (id?: string) => storage.entitlements.readCatalog(id),
  };
  return {
    transcriptionWorkflow: createTranscriptionWorkflow({
      ...pricing,
      storage,
      contentBilling,
    }),
    transcriptionsWorkflow: new TranscriptionsLogic({
      ...pricing,
      reservations: storage.entitlements,
      services,
      getServerTimestamp,
      clearUserCache: (userId) => storage.user.clearUserCache(userId),
    }),
  };
}
