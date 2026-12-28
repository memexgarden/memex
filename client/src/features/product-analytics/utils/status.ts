import type { UserDoc } from "@app/common/features/users/types";
import type {
  ProductAnalyticsBackgroundDeps,
  ProductAnalyticsStatus,
} from "../logic/types";
import { isInFirstDays, type AnalyticsChoice } from "./access";
import type { PendingSave } from "./answer";

export function getStatus(
  {
    account,
    choice,
    saving,
  }: {
    account: Pick<UserDoc, "id" | "created_at"> | null | undefined;
    choice: AnalyticsChoice;
    saving: PendingSave | null;
  },
  {
    beforeAnswer,
    now,
    server,
  }: Pick<ProductAnalyticsBackgroundDeps, "beforeAnswer" | "now" | "server">,
): ProductAnalyticsStatus {
  const canChoose =
    server !== null && account != null && isInFirstDays(account, now());
  // An answer that is being saved is shown, although a yes does not apply yet.
  const isSaving = saving !== null && saving.accountId === account?.id;
  const { consent } = isSaving ? saving.answer : choice;
  const shouldAsk = canChoose && consent === null;
  return { canChoose, consent, shouldAsk, beforeAnswer };
}
