import type { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { TaskName } from "@app/common/features/core/logic/logic";

/** The state and the events of a Logic that shows the page already. */
export interface SharedLogicStore<State extends object, EventType> {
  readonly state: Readonly<State>;
  readonly events: EventEmitter<EventType>;
  subscribe(listener: () => void): () => void;
  setState(updates: Partial<State>): void;
  executeTask<E>(
    name: TaskName<State>,
    task: () => Promise<void> | Effect.Effect<void, E>,
  ): Promise<void>;
}
