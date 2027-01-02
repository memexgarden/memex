/**
 * The button of a retry disappears or is disabled while it loads. This moves
 * the focus to its section first, so that the keyboard stays in that place.
 */
export function focusRetriedSection(event: { currentTarget: HTMLElement }) {
  event.currentTarget
    .closest<HTMLElement>("[data-retry-section]")
    ?.focus({ preventScroll: true });
}
