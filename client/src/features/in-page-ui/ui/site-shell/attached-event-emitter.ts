import {
  EventEmitter,
  type EventListener,
  type Unsubscribe,
} from "@app/common/features/core/events/event-emitter";

/**
 * The events of the small in-page app, for the full Logic that attaches to it.
 * While that Logic loads, some events wait for it. Its listeners get those
 * from `late`, because the parts of the small app heard them already.
 */
export class AttachedEventEmitter<Event> extends EventEmitter<Event> {
  /** Tells only the listeners of the full Logic. */
  readonly late = new EventEmitter<Event>();
  private isReady = false;

  constructor(
    private readonly shared: EventEmitter<Event>,
    waits: (event: Event) => boolean,
  ) {
    super();
    shared.listen((event) => {
      if (this.isReady || !waits(event)) return this.late.emit(event);
    });
  }

  /** The full Logic hears every event from now on. */
  stopWaiting(): void {
    this.isReady = true;
  }

  override listen(listener: EventListener<Event>): Unsubscribe {
    return this.late.listen(listener);
  }

  override emit(event: Event): Promise<void> {
    return this.shared.emit(event);
  }

  override clear(): void {
    this.late.clear();
  }

  override get size(): number {
    return this.late.size;
  }
}
