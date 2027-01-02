import type { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { GetContentEntitiesDeps } from "../utils/get-content-entities";
import { getContentEntitiesEffect } from "../utils/get-content-entities";
import type {
  GetContentEntitiesInput,
  GetContentEntitiesOutput,
} from "@app/common/features/page-interactions/handlers/types";

export class GetContentEntitiesLogic extends Logic<
  GetContentEntitiesDeps,
  Record<string, never>
> {
  constructor(deps: GetContentEntitiesDeps) {
    super({ deps, initialState: {} });
  }

  execute({
    input,
    userId,
    filterShownInSharedKeywordViews,
  }: {
    input: GetContentEntitiesInput;
    userId: string | null;
    filterShownInSharedKeywordViews?: (
      userId: string,
      contentEntityIds: string[],
    ) => Effect.Effect<string[], unknown>;
  }): Effect.Effect<GetContentEntitiesOutput, unknown> {
    return getContentEntitiesEffect(input, {
      ...this.deps,
      userId,
      filterShownInSharedKeywordViews,
    });
  }
}
