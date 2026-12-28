import { Effect } from "effect";
import { load } from "./load-module";

type AutoTaggingFunctionName =
  | "auto-tag-content"
  | "list-auto-tagging-rules"
  | "create-auto-tagging-rule"
  | "get-auto-tagging-backfill-estimate"
  | "enqueue-auto-tagging-backfill"
  | "list-auto-tagging-backfill-queue"
  | "retry-connection-failed-auto-tagging";

/** The handlers of the auto-tagging functions, loaded when one is called. */
export const loadAutoTaggingHandler = Effect.fnUntraced(function* (
  name: AutoTaggingFunctionName,
) {
  switch (name) {
    case "auto-tag-content": {
      const module = yield* load(
        () => import("../../auto-tagging/handlers/auto-tag-content.js"),
      );
      return module.autoTagContent;
    }
    case "list-auto-tagging-rules": {
      const module = yield* load(
        () => import("../../auto-tagging/handlers/auto-tagging-rules.js"),
      );
      return module.listAutoTaggingRules;
    }
    case "create-auto-tagging-rule": {
      const module = yield* load(
        () => import("../../auto-tagging/handlers/auto-tagging-rules.js"),
      );
      return module.createAutoTaggingRule;
    }
    case "get-auto-tagging-backfill-estimate": {
      const module = yield* load(
        () =>
          import("../../auto-tagging/handlers/get-auto-tagging-backfill-estimate.js"),
      );
      return module.getAutoTaggingBackfillEstimate;
    }
    case "enqueue-auto-tagging-backfill": {
      const module = yield* load(
        () =>
          import("../../auto-tagging/handlers/enqueue-auto-tagging-backfill.js"),
      );
      return module.enqueueAutoTaggingBackfill;
    }
    case "list-auto-tagging-backfill-queue": {
      const module = yield* load(
        () =>
          import("../../auto-tagging/handlers/list-auto-tagging-backfill-queue.js"),
      );
      return module.listAutoTaggingBackfillQueue;
    }
    case "retry-connection-failed-auto-tagging": {
      const module = yield* load(
        () =>
          import("../../auto-tagging/handlers/retry-connection-failed-auto-tagging.js"),
      );
      return module.retryConnectionFailedAutoTaggingForUser;
    }
  }
});
