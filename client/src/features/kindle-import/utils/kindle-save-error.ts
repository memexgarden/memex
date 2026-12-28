import { isSaveCreditsErrorCode } from "@app/common/features/core/utils/billing/save-credits-error-code";
import type { SaveContentBatchOutput } from "@app/common/features/page-interactions/handlers/types";
import { isAccountChangedError } from "@/features/core/utils/require-current-account";
import { isKindleReauthError } from "./kindle-annotation-helpers";

/**
 * A person can solve a credit failure, so its text goes before the others. The
 * cause keeps every failure for the error report.
 */
export function assertKindleItemsSaved({ results }: SaveContentBatchOutput) {
  const failures = results.filter((item) => !item.ok);
  if (failures.length === 0) return;
  const failure = failures.find(({ errorCode }) =>
    isSaveCreditsErrorCode(errorCode),
  );
  const allFailures = new Error(failures.map(({ error }) => error).join("\n"));
  throw failure
    ? Object.assign(new Error(failure.error, { cause: allFailures }), {
        errorCode: failure.errorCode,
      })
    : allFailures;
}

/**
 * The error that a person reads. The text of the server can come straight from
 * the database, so it stays in the cause. An error that the person can solve
 * keeps its text, and a lost connection keeps its advice.
 */
export function toKindleSaveError(error: unknown): unknown {
  const { errorCode, message } = Object(error) as {
    errorCode?: unknown;
    message?: unknown;
  };
  if (
    isAccountChangedError(error) ||
    isKindleReauthError(error) ||
    isSaveCreditsErrorCode(errorCode)
  )
    return error;
  // An error from the extension background arrives without its cause, so only
  // the text still says that the connection was lost.
  const isOffline = /could not reach memex\./i.test(String(message));
  return new Error(
    isOffline
      ? "Could not reach Memex. Check your internet connection and try again."
      : "Could not save the Kindle books and highlights. Try again.",
    { cause: error },
  );
}
