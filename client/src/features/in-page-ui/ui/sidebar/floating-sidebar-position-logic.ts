import type { DragEndEvent, DragMoveEvent } from "@dnd-kit/core";
import { Logic } from "@app/common/features/core/logic/logic";

interface FloatingSidebarPositionState {
  /** How far the panel is from its corner, in pixels, including a drag in progress. */
  offsetX: number;
  offsetY: number;
  isDragging: boolean;
}

/** A press on the header. React clears `currentTarget` after the event, so this keeps it. */
interface HeaderPress {
  nativeEvent: PointerEvent;
  target: EventTarget;
  currentTarget: Element;
}

/** The part of dnd-kit that the frame feeds once its code is loaded. */
interface PanelDragConnection {
  setNodeRef: (panel: HTMLElement | null) => void;
  setActivatorNodeRef: (header: HTMLElement | null) => void;
  onPointerDown: (press: HeaderPress) => void;
}

/** How far to move the span start..end so that it lies in 0..size; the start wins when it cannot fit. */
const shiftInside = (start: number, end: number, size: number) =>
  Math.max(-start, Math.min(size - end, 0));

/**
 * Keeps where the person dragged the floating sidebar panel, inside the window.
 * dnd-kit's drag deltas already have the window-edge modifier applied. The
 * panel follows them through its offset rather than dnd-kit's transform, so
 * that a drop changes no style value and the open/close transition has
 * nothing to animate.
 */
export class FloatingSidebarPositionLogic extends Logic<
  Record<string, never>,
  FloatingSidebarPositionState
> {
  private dragStart = { offsetX: 0, offsetY: 0 };
  private panel: HTMLElement | null = null;
  private header: HTMLElement | null = null;
  private drag: PanelDragConnection | null = null;
  /** A press from before the drag code was loaded, until its release. */
  private heldPress: HeaderPress | null = null;

  constructor(deps: Record<string, never>) {
    super({
      deps,
      initialState: { offsetX: 0, offsetY: 0, isDragging: false },
    });
  }

  setPanelElement = (panel: HTMLElement | null): void => {
    this.panel = panel;
  };

  setHeaderElement = (header: HTMLElement | null): void => {
    this.header = header;
  };

  /** Hands the frame to the loaded drag code, with a press that still holds. */
  connectDrag = (drag: PanelDragConnection): (() => void) => {
    this.drag = drag;
    drag.setNodeRef(this.panel);
    drag.setActivatorNodeRef(this.header);
    const press = this.heldPress;
    this.dropHeldPress();
    if (press != null) drag.onPointerDown(press);
    return () => {
      if (this.drag === drag) this.drag = null;
    };
  };

  handleHeaderPointerDown = ({
    nativeEvent,
    target,
    currentTarget,
  }: HeaderPress): void => {
    const press = { nativeEvent, target, currentTarget };
    if (this.drag != null) {
      this.drag.onPointerDown(press);
      return;
    }
    this.heldPress = press;
    const options = { capture: true, signal: this.signal };
    window.addEventListener("pointerup", this.dropHeldPress, options);
    window.addEventListener("pointercancel", this.dropHeldPress, options);
  };

  private dropHeldPress = (): void => {
    this.heldPress = null;
    window.removeEventListener("pointerup", this.dropHeldPress, true);
    window.removeEventListener("pointercancel", this.dropHeldPress, true);
  };

  startDrag = (): void => {
    const { offsetX, offsetY } = this.state;
    this.dragStart = { offsetX, offsetY };
    this.setState({ isDragging: true });
  };

  moveDrag = ({ delta }: DragMoveEvent): void => {
    this.setState({
      offsetX: this.dragStart.offsetX + delta.x,
      offsetY: this.dragStart.offsetY + delta.y,
    });
  };

  endDrag = ({ delta }: DragEndEvent): void => {
    this.setState({
      offsetX: this.dragStart.offsetX + delta.x,
      offsetY: this.dragStart.offsetY + delta.y,
      isDragging: false,
    });
  };

  cancelDrag = (): void => {
    this.setState({ ...this.dragStart, isDragging: false });
  };

  /** Moves the panel back inside a window that shrank since the last drag. */
  keepInsideWindow = (): void => {
    const { panel } = this;
    if (panel == null || this.state.isDragging) {
      return;
    }
    // The bottom-right corner is the transform origin, so the closed panel's scale does not move it; offsetWidth and offsetHeight are the unscaled size.
    const { right, bottom } = panel.getBoundingClientRect();
    const dx = shiftInside(right - panel.offsetWidth, right, window.innerWidth);
    const dy = shiftInside(
      bottom - panel.offsetHeight,
      bottom,
      window.innerHeight,
    );
    if (dx === 0 && dy === 0) {
      return;
    }
    this.setState({
      offsetX: this.state.offsetX + dx,
      offsetY: this.state.offsetY + dy,
    });
  };
}
