import {
  EventEmitter,
  type EventListener,
  type Unsubscribe,
} from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";

/**
 * The events of the page for the loaded tooltip, with a way to give it an
 * event alone. The sidebar handled the shortcuts that waited for the tooltip,
 * so it must not get them a second time.
 */
export class TooltipEvents extends EventEmitter<ExtUIEvent> {
  constructor(
    private readonly page: EventEmitter<ExtUIEvent>,
    private readonly isForTooltip: (event: ExtUIEvent) => boolean,
  ) {
    super();
  }

  override listen(listener: EventListener<ExtUIEvent>): Unsubscribe {
    const stopOwn = super.listen(listener);
    const stopPage = this.page.listen((event) =>
      this.isForTooltip(event) ? listener(event) : undefined,
    );
    return () => {
      stopOwn();
      stopPage();
    };
  }

  override emit(event: ExtUIEvent): Promise<void> {
    return this.page.emit(event);
  }

  /** The listener that fails reports its own error. */
  deliver(event: ExtUIEvent): void {
    void super.emit(event).catch(() => undefined);
  }
}
