import { Logic } from "@app/common/features/core/logic/logic";
import { Effect } from "effect";
import type { BackendLogicProps } from "../../core/handlers/types";
import { extractProviderPost, firstValue } from "../utils/payload-helpers";
import {
  getOperationConfig,
  type SocialContentProviderConfig,
} from "../utils/provider-config";
import type { socialApiPaths } from "../utils/requests";

type Dependencies = BackendLogicProps<never, "socialContent"> & {
  config: SocialContentProviderConfig;
};

export class StandaloneSocialLogic extends Logic<
  Dependencies,
  Record<string, never>
> {
  constructor(deps: Dependencies) {
    super({ deps, initialState: {} });
  }

  execute(
    operation: keyof typeof socialApiPaths,
    input: Record<string, string>,
  ) {
    return Effect.gen({ self: this }, function* () {
      const { socialContent: provider } = this.deps.services;
      const data = yield* provider.acquire(operation, input);
      // The Memex endpoint returns comments with the post. SocialCrawl splits them.
      if (
        operation === "reddit-post" &&
        getOperationConfig(this.deps.config, operation).mode === "socialcrawl"
      ) {
        const comments = yield* provider.acquire("reddit-comments", input);
        return {
          reddit: extractProviderPost(data),
          comments: firstValue(comments, ["items", "comments", "data"]),
        };
      }
      return data;
    });
  }
}
