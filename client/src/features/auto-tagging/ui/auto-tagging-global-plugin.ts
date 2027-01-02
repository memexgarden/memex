import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { Effect } from "effect";
import { LogicPlugin } from "@app/common/features/core/logic/logic-plugin";
import type { AutoTaggingRuleEntity } from "@app/common/features/page-interactions/types";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import { cacheRead, runCacheRead } from "@/features/core/utils/cache-read";
import { isExpectedLoggedOutLoadError } from "@/features/core/utils/is-expected-logged-out-load-error";
import type {
  AutoTaggingGlobalLogicPluginState,
  AutoTaggingRuleData,
} from "../types";
import { getAutoTaggingRules } from "../utils/get-auto-tagging-rules";
import { withRpcSignal } from "@/features/web-extension-rpc/utils/with-rpc-signal";

type AutoTaggingPageInteractions = Pick<
  PageInteractionsBackgroundRemoteInterface,
  | "getAutoTaggingRules"
  | "createAutoTaggingRule"
  | "updateAutoTaggingRule"
  | "deleteAutoTaggingRule"
>;

type RulesById = AutoTaggingGlobalLogicPluginState["rulesById"];

interface AutoTaggingGlobalLogicPluginDependencies {
  pageInteractions: AutoTaggingPageInteractions;
  getUserId(): string | undefined;
}

export class AutoTaggingGlobalPlugin extends LogicPlugin<
  AutoTaggingGlobalLogicPluginDependencies,
  AutoTaggingGlobalLogicPluginState
> {
  private readonly reads = new LatestRequest(() => this.signal);
  private newestLoad: Promise<AutoTaggingRuleEntity[]> | null = null;
  private isLoading = false;

  applyViewerBridgeSnapshot(
    update: Partial<AutoTaggingGlobalLogicPluginState>,
  ): void {
    this.setState(update);
  }

  constructor(deps: AutoTaggingGlobalLogicPluginDependencies) {
    super({
      deps,
      initialState: {
        loadState: "pristine",
        loadError: null,
        rulesById: {},
      },
    });
  }

  get rules(): AutoTaggingRuleEntity[] {
    return getAutoTaggingRules(this.state);
  }

  protected async onCleanup(): Promise<void> {
    this.reads.cancel();
    this.newestLoad = null;
    this.isLoading = false;
  }

  loadRulesIntoCache = async (
    options: { force?: boolean } = {},
  ): Promise<AutoTaggingRuleEntity[]> => {
    if (!options.force) {
      if (this.state?.loadState === "success") {
        return this.rules;
      }
      if (this.isLoading && this.newestLoad) {
        return runCacheRead(this.followLoad(this.newestLoad));
      }
    }

    return runCacheRead(this.refreshRules());
  };

  private refreshRules(): Effect.Effect<AutoTaggingRuleEntity[], unknown> {
    return Effect.suspend(() => {
      const signal = this.reads.start();
      this.isLoading = true;
      const load = runCacheRead(this.readRules(signal), signal);
      this.newestLoad = load;
      return this.followLoad(load);
    });
  }

  /** A caller whose read was replaced gets the result of the newest read. */
  private followLoad(
    load: Promise<AutoTaggingRuleEntity[]>,
  ): Effect.Effect<AutoTaggingRuleEntity[], unknown> {
    return cacheRead(() => load).pipe(
      Effect.catch((error) =>
        this.newestLoad && this.newestLoad !== load
          ? this.followLoad(this.newestLoad)
          : Effect.fail(error),
      ),
    );
  }

  private readRules(
    signal: AbortSignal,
  ): Effect.Effect<AutoTaggingRuleEntity[], unknown> {
    return Effect.gen({ self: this }, function* () {
      this.setState({ loadState: "running", loadError: null });
      const rules = yield* cacheRead((readSignal) =>
        withRpcSignal(
          this.deps.pageInteractions,
          readSignal,
        ).getAutoTaggingRules(),
      );
      const rulesById = yield* Effect.try({
        try: () => Object.fromEntries(rules.map((rule) => [rule.id, rule])),
        catch: (error) => error,
      });
      if (!signal.aborted) {
        this.setState({ loadState: "success", loadError: null, rulesById });
      }
      return rules;
    }).pipe(
      Effect.catch((error) => {
        if (signal.aborted) return Effect.fail(error);
        if (isExpectedLoggedOutLoadError(error)) {
          this.setState({
            loadState: "pristine",
            loadError: null,
            rulesById: {},
          });
          return Effect.succeed([]);
        }
        this.setState({
          loadState: "error",
          loadError: error instanceof Error ? error.message : String(error),
        });
        return Effect.fail(error);
      }),
      Effect.ensuring(
        Effect.sync(() => {
          // A read that was replaced leaves the flag to the newest read.
          if (!signal.aborted) this.isLoading = false;
        }),
      ),
    );
  }

  /**
   * Rule W: rule writes finish even after plugin cleanup. A failed refresh
   * cannot undo the rule that the server accepted, so the write still succeeds:
   * the cache then takes the accepted change and the caller hears of the
   * failure.
   */
  private writeRule<A>(params: {
    write: (expectedUserId: string | undefined) => Promise<A>;
    applyAccepted: (
      rulesById: RulesById,
      result: A,
      userId: string | undefined,
    ) => RulesById;
    onRefreshFailed?: (error: unknown) => void;
  }): Effect.Effect<A, unknown> {
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const owner = this.signal;
        const userId = this.deps.getUserId();
        const result = yield* Effect.tryPromise({
          try: () => params.write(userId),
          catch: (error) => error,
        });
        if (!owner.aborted) {
          yield* this.refreshRules().pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                if (owner.aborted || this.deps.getUserId() !== userId) return;
                this.setState({
                  rulesById: params.applyAccepted(
                    this.state.rulesById,
                    result,
                    userId,
                  ),
                });
                params.onRefreshFailed?.(error);
              }),
            ),
          );
        }
        return result;
      }),
    );
  }

  createRule = (
    data: AutoTaggingRuleData,
    onRefreshFailed?: (error: unknown) => void,
  ): Effect.Effect<string, unknown> =>
    this.writeRule({
      write: (expectedUserId) =>
        this.deps.pageInteractions.createAutoTaggingRule({
          data,
          expectedUserId,
        }),
      applyAccepted: (rulesById, { ruleId }, userId) => {
        const now = Date.now();
        return {
          ...rulesById,
          [ruleId]: {
            id: ruleId,
            tag_id: data.tag_id ?? data.add_tag_ids?.[0] ?? null,
            add_tag_ids: data.add_tag_ids ?? (data.tag_id ? [data.tag_id] : []),
            user_id: userId ?? "",
            enabled: data.enabled ?? false,
            text_queries: data.text_queries ?? [],
            ai_prompt: data.ai_prompt ?? null,
            content_types: data.content_types ?? [],
            condition_expression: data.condition_expression ?? null,
            missing_tag: false,
            created_at: now,
            updated_at: now,
          },
        };
      },
      onRefreshFailed,
    }).pipe(Effect.map(({ ruleId }) => ruleId));

  updateRule = (
    ruleId: string,
    data: AutoTaggingRuleData,
    onRefreshFailed?: (error: unknown) => void,
  ): Effect.Effect<void, unknown> =>
    this.writeRule({
      write: (expectedUserId) =>
        this.deps.pageInteractions.updateAutoTaggingRule({
          ruleId,
          data,
          expectedUserId,
        }),
      applyAccepted: (rulesById) => {
        const rule = rulesById[ruleId];
        if (!rule) return rulesById;
        return {
          ...rulesById,
          [ruleId]: {
            ...rule,
            ...data,
            missing_tag: rule.missing_tag && !data.add_tag_ids?.length,
            updated_at: Date.now(),
          },
        };
      },
      onRefreshFailed,
    });

  deleteRule = (
    ruleId: string,
    onRefreshFailed?: (error: unknown) => void,
  ): Effect.Effect<void, unknown> =>
    this.writeRule({
      write: (expectedUserId) =>
        this.deps.pageInteractions.deleteAutoTaggingRule({
          ruleId,
          expectedUserId,
        }),
      applyAccepted: ({ [ruleId]: _deleted, ...rulesById }) => rulesById,
      onRefreshFailed,
    });
}
