/** What the toolbar acts on. Each kind has its own buttons. */
export type SelectionToolbarKind =
  "text" | "pdf-image" | "drawing" | "highlight";

/** The buttons whose work loads after the toolbar. */
export type SelectionToolbarAction = "highlight" | "note" | "ask" | "delete";

/** All buttons of the toolbar for new selected text. */
export type SelectionToolbarButton = SelectionToolbarAction | "color" | "more";

export interface SelectionToolbarPress {
  shiftKey: boolean;
}

/** What a press acts on when it is not from the open toolbar. */
export interface PressOrigin {
  /** The text of the press, when it is not what is selected now. */
  range?: Range;
  /** The account of a press from before this toolbar. Null when signed out. */
  userId?: string | null;
}

/** A press on the toolbar that showed before the in-page UI loaded. */
export interface EarlyToolbarPress {
  press: SelectionToolbarPress & { button: SelectionToolbarButton };
  origin: PressOrigin;
}
