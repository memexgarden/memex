import { useEffect, type FC } from "react";
import {
  DndContext,
  useDraggable,
  useSensor,
  useSensors,
  type Announcements,
} from "@dnd-kit/core";
import { restrictToWindowEdges } from "@dnd-kit/modifiers";
import type { FloatingSidebarPositionLogic } from "./floating-sidebar-position-logic";
import { FloatingSidebarHeaderSensor } from "./floating-sidebar-header-sensor";

interface FloatingSidebarDragProps {
  positionLogic: FloatingSidebarPositionLogic;
}

/** Only a pointer moves the panel; dnd-kit's default texts would read out the draggable's id. */
const PANEL_MOVE_ANNOUNCEMENTS: Announcements = {
  onDragStart: () => "Moving the Memex panel.",
  onDragOver: () => undefined,
  onDragEnd: () => "Moved the Memex panel.",
  onDragCancel: () => "Stopped moving the Memex panel. It is back in place.",
};
const SENSOR_OPTIONS = { activationConstraint: { distance: 6 } };
const MODIFIERS = [restrictToWindowEdges];

/**
 * Lets a pointer move the floating panel by its header. It has no children:
 * the panel shows before this code is loaded and keeps its element tree when
 * the code arrives.
 */
export const FloatingSidebarDrag: FC<FloatingSidebarDragProps> = ({
  positionLogic,
}) => {
  const sensors = useSensors(
    useSensor(FloatingSidebarHeaderSensor, SENSOR_OPTIONS),
  );
  return (
    <DndContext
      sensors={sensors}
      modifiers={MODIFIERS}
      accessibility={{ announcements: PANEL_MOVE_ANNOUNCEMENTS }}
      onDragStart={positionLogic.startDrag}
      onDragMove={positionLogic.moveDrag}
      onDragEnd={positionLogic.endDrag}
      onDragCancel={positionLogic.cancelDrag}
    >
      <PanelDraggable positionLogic={positionLogic} />
    </DndContext>
  );
};

const PanelDraggable: FC<FloatingSidebarDragProps> = ({ positionLogic }) => {
  const { setNodeRef, setActivatorNodeRef, listeners } = useDraggable({
    id: "floating-sidebar",
  });
  const onPointerDown = listeners?.onPointerDown;
  // Effect: dnd-kit gets the elements of the frame and the presses on its header.
  useEffect(
    () =>
      positionLogic.connectDrag({
        setNodeRef,
        setActivatorNodeRef,
        onPointerDown: (press) => onPointerDown?.(press),
      }),
    [positionLogic, setNodeRef, setActivatorNodeRef, onPointerDown],
  );
  return null;
};
