const GAP_PX = 4;
const VIEWPORT_PADDING_PX = 5;
const CLOSING_MS = 150;

/**
 * Shows this text above the button at a hover or a keyboard focus, as the
 * tooltip of the app does. It is a popover, so that no row of Reddit cuts it.
 */
export function followButtonTooltip(
  button: HTMLButtonElement,
  getText: () => string,
  signal: AbortSignal,
): void {
  let tooltip: HTMLElement | null = null;
  let opened: AbortController | null = null;

  const place = (): void => {
    if (!tooltip) return;
    const anchor = button.getBoundingClientRect();
    const { offsetHeight: height, offsetWidth: width } = tooltip;
    const above = anchor.top - GAP_PX - height;
    const isBelow = above < VIEWPORT_PADDING_PX;
    const left = Math.min(
      anchor.left + (anchor.width - width) / 2,
      window.innerWidth - VIEWPORT_PADDING_PX - width,
    );
    tooltip.classList.toggle("below", isBelow);
    tooltip.style.top = `${isBelow ? anchor.bottom + GAP_PX : above}px`;
    tooltip.style.left = `${Math.max(left, VIEWPORT_PADDING_PX)}px`;
  };
  const close = (): void => {
    if (!tooltip) return;
    opened?.abort();
    const closing = tooltip;
    tooltip = null;
    closing.classList.add("closing");
    setTimeout(() => closing.remove(), CLOSING_MS);
  };
  const open = (): void => {
    if (tooltip || button.disabled) return;
    if (!window.matchMedia("(any-hover: hover)").matches) return;
    opened = new AbortController();
    const listening = { capture: true, passive: true, signal: opened.signal };
    tooltip = document.createElement("div");
    tooltip.className = "tooltip";
    tooltip.popover = "manual";
    tooltip.textContent = getText();
    button.parentElement?.after(tooltip);
    tooltip.showPopover?.();
    place();
    window.addEventListener("scroll", place, listening);
    window.addEventListener("resize", place, listening);
    window.addEventListener(
      "keydown",
      ({ key }) => {
        if (key === "Escape") close();
      },
      listening,
    );
  };

  button.addEventListener(
    "pointerenter",
    ({ pointerType }) => {
      if (pointerType !== "touch") open();
    },
    { signal },
  );
  button.addEventListener(
    "focus",
    () => {
      if (button.matches(":focus-visible")) open();
    },
    { signal },
  );
  for (const type of ["pointerleave", "blur", "pointerdown", "click"]) {
    button.addEventListener(type, close, { signal });
  }
  signal.addEventListener("abort", close, { once: true });
}
