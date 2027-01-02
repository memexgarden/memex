import { Logic } from "@app/common/features/core/logic/logic";
import type { FrontendLogicProps } from "@/features/core/logic/types";
import type { AgentToolCallStage } from "../../utils/agent-tool-call-stages";

const SOURCE_DISPLAY_MS = 1500;

type Inputs = { sources: AgentToolCallStage[] };
type Deps = FrontendLogicProps & { initialInputs: Inputs };
type State = { source?: AgentToolCallStage };

// Provider commentary and generic progress don't start a new action.
export function currentActivity(stages: AgentToolCallStage[]) {
  const actions = stages.filter(
    (stage) =>
      !stage.isUpdate ||
      stage.sources?.length ||
      !["Thinking", "Working", "Tool running"].includes(stage.title),
  );
  const boundary = actions.findLastIndex(
    (stage) => stage.status === "failed" || !stage.sources?.length,
  );
  const sourceSteps = actions.slice(boundary + 1);
  const latest = stages.at(-1);
  const showCommentary =
    latest?.isUpdate &&
    latest.metadata &&
    !sourceSteps.length &&
    !actions.some((stage) => stage.status === "running");
  return {
    lastStage: showCommentary ? latest : (actions.at(-1) ?? latest),
    sourceSteps,
  };
}

export function liveSourceStages(stages: AgentToolCallStage[]) {
  const sources = new Map<string, AgentToolCallStage>();
  const firstKeyBySourceId = new Map<string, string>();
  const completedByHost = new Map<string, string[]>();
  for (const stage of stages) {
    for (const source of stage.sources ?? []) {
      const { host, label } = source;
      const provisional = host && label === host && !stage.isUpdate;
      let id = provisional
        ? stage.id
        : JSON.stringify([source.id, host, label]);
      // A title correction must keep the original position and timer.
      if (source.id) {
        const firstKey = firstKeyBySourceId.get(source.id);
        if (firstKey !== undefined) id = firstKey;
        else firstKeyBySourceId.set(source.id, id);
      }
      if (provisional && stage.status === "completed") {
        const completed = completedByHost.get(host) ?? [];
        completed.push(id);
        completedByHost.set(host, completed);
      } else if (host && stage.isUpdate) {
        // Registrations have no call ID. A title can replace a completed
        // read, but cannot tell us another read on this site has finished.
        const completed = completedByHost.get(host)?.shift();
        if (completed) sources.delete(completed);
      }
      sources.set(id, {
        ...stage,
        id,
        metadata: source.label,
        sources: [source],
      });
    }
  }
  return [...sources.values()];
}

export class LiveSourceRotationLogic extends Logic<Deps, State> {
  private initialized = false;
  private timer?: number;
  private readonly shown = new Set<string>();

  constructor(deps: Deps) {
    super({ deps, initialState: { source: deps.initialInputs.sources[0] } });
  }

  protected async onInitialize() {
    this.initialized = true;
    const first = this.state.source ?? this.currentInputs.sources[0];
    if (first) this.show(first);
  }

  protected onInputsChange() {
    // Inputs can arrive before initialization schedules the first turn.
    if (!this.initialized) return;
    const { sources } = this.currentInputs;
    if (!sources.length) this.shown.clear();
    const current = this.state.source;
    const updated = sources.find((source) => source.id === current?.id);
    if (
      updated &&
      (updated.metadata !== current?.metadata ||
        updated.sources?.[0]?.host !== current?.sources?.[0]?.host)
    ) {
      this.setState({ source: updated });
    }
    // A real step replaces the queue, but the visible source finishes its turn.
    if (this.timer == null) this.advance();
  }

  protected async onCleanup() {
    this.initialized = false;
    window.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private advance() {
    const { sources } = this.currentInputs;
    const current = this.state.source?.id;
    if (current) this.shown.add(current);
    const unseen = sources.find((source) => !this.shown.has(source.id));
    const index = sources.findIndex((source) => source.id === current);
    const next = unseen ?? sources[index + 1] ?? sources[0];
    if (next?.id === current) return;
    if (next) this.show(next);
    else this.setState({ source: undefined });
  }

  private show(source: AgentToolCallStage) {
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (!this.signal.aborted) this.advance();
    }, SOURCE_DISPLAY_MS);
    this.setState({ source });
  }
}
