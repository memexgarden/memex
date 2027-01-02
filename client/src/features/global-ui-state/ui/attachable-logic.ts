import type { Effect } from "effect";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type {
  LogicPluginLifecycle,
  TaskName,
} from "@app/common/features/core/logic/logic";
import { LogicWithRPC } from "@/features/core/utils/rpc/logic-with-rpc";
import type { RemotelyCallableInterface } from "@/features/core/utils/rpc/types";
import type { SharedLogicStore } from "./shared-logic-store";

/**
 * A Logic that attaches to the smaller one in its `attachedTo` dependency, if
 * it has one. Both then have one state and one stream of events, so what the
 * page shows already stays there.
 */
export abstract class AttachableLogic<
  Deps,
  State extends object,
  EventType,
  RemoteInterface extends RemotelyCallableInterface<EventType>,
  Plugins extends Record<string, LogicPluginLifecycle>,
> extends LogicWithRPC<Deps, State, EventType, RemoteInterface, Plugins> {
  private readonly store = (
    this.deps as { attachedTo?: SharedLogicStore<State, EventType> }
  ).attachedTo;
  // It replaces the emitter of the base before a part of the Logic reads it.
  override readonly events: EventEmitter<EventType> =
    this.store?.events ?? new EventEmitter<EventType>();

  override get state(): Readonly<State> {
    return this.store?.state ?? super.state;
  }

  override subscribe(listener: () => void): () => void {
    return this.store?.subscribe(listener) ?? super.subscribe(listener);
  }

  protected override setState(updates: Partial<State>): void {
    if (!this.store) super.setState(updates);
    // The store lives on for the saves that still run.
    else if (!this.signal.aborted) this.store.setState(updates);
  }

  protected override executeTask<E>(
    name: TaskName<State>,
    task: () => Promise<void> | Effect.Effect<void, E>,
  ): Promise<void> {
    return this.store
      ? this.store.executeTask(name, task)
      : super.executeTask(name, task);
  }
}
