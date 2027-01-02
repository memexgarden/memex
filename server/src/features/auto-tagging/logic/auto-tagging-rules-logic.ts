import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type {
  CreateAutoTaggingRuleInput,
  CreateAutoTaggingRuleOutput,
  ListAutoTaggingRulesOutput,
} from "@app/common/features/auto-tagging/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attemptSync, attemptWrite } from "../../core/utils/attempt";
import { readEffect } from "../../core/utils/read-effect";
import { validateAutoTaggingRuleInput } from "../utils/validate-auto-tagging-rule-input";

type AutoTaggingRulesLogicDeps = Pick<
  FunctionHandlerDeps,
  "storage" | "getServerTimestamp"
>;

export class AutoTaggingRulesLogic extends Logic<
  AutoTaggingRulesLogicDeps,
  Record<string, never>
> {
  constructor(deps: AutoTaggingRulesLogicDeps) {
    super({ deps, initialState: {} });
  }

  list(userId: string): Effect.Effect<ListAutoTaggingRulesOutput, unknown> {
    const { pageInteractions, views } = this.deps.storage;
    return Effect.gen(function* () {
      const rules = yield* readEffect(() =>
        pageInteractions.getAutoTaggingRules({ user_id: userId }),
      );
      const managedRuleIds = views
        ? yield* views.listAiFilterRuleIds(userId)
        : new Set<string>();
      return { rules: rules.filter((rule) => !managedRuleIds.has(rule.id)) };
    });
  }

  create(
    input: CreateAutoTaggingRuleInput,
    userId: string,
  ): Effect.Effect<CreateAutoTaggingRuleOutput, unknown> {
    const { storage, getServerTimestamp } = this.deps;
    return Effect.gen(function* () {
      yield* attemptSync(() => validateAutoTaggingRuleInput(input.data));
      const { id } = yield* attemptWrite(() =>
        storage.pageInteractions.createAutoTaggingRuleEntity(
          input.data,
          userId,
          getServerTimestamp(),
        ),
      );
      return { ruleId: id };
    });
  }
}
