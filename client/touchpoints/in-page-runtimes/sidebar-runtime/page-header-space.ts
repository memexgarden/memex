import { observeResize } from "@/features/core/logic/observe-resize";

/** Only the phone website view mounts this ref. The bars live outside the body. */
export function reservePageHeaderSpace(bar: HTMLElement | null) {
  if (!bar) return;
  const document = bar.ownerDocument;
  const offsets = new Map<
    HTMLElement,
    {
      property: string;
      value: string;
      priority: string;
      base: number;
      applied: string;
    }
  >();

  const offset = (element: HTMLElement, property: string, height: number) => {
    const { style } = element;
    const value = style.getPropertyValue(property);
    const priority = style.getPropertyPriority(property);
    let saved = offsets.get(element);
    if (!saved || value !== saved.applied || priority !== "important") {
      const base = parseFloat(
        getComputedStyle(element).getPropertyValue(property),
      );
      if (!Number.isFinite(base)) return;
      saved = { property, value, priority, base, applied: "" };
      offsets.set(element, saved);
    }
    const next = `${saved.base + height}px`;
    if (value === next && priority === "important") return;
    style.setProperty(property, next, "important");
    saved.applied = style.getPropertyValue(property);
  };

  const restore = (element: HTMLElement) => {
    const saved = offsets.get(element);
    if (!saved) return;
    const { property, value, priority, applied } = saved;
    if (element.style.getPropertyValue(property) === applied) {
      element.style.setProperty(property, value, priority);
    }
    offsets.delete(element);
  };

  let frame = 0;
  const update = () => {
    frame = 0;
    const height = bar.getBoundingClientRect().bottom;
    const body = document.body;
    if (!body || !height) return;
    for (const [element, { property }] of offsets) {
      if (!element.isConnected) restore(element);
      else if (element !== body) offset(element, property, height);
    }

    // Padding moves normal flow. Pinned headers also need a viewport inset.
    // Hit-test the top edge to include non-semantic bars without walking the page.
    const candidates = new Set(
      document.querySelectorAll('header, nav, [role="banner"]'),
    );
    for (const y of [0, height]) {
      for (const element of document.elementsFromPoint(
        window.innerWidth / 2,
        y,
      )) {
        candidates.add(element);
      }
    }
    const isInMovedLayer = (element: HTMLElement) =>
      [...offsets].some(
        ([layer, { property }]) =>
          property === "padding-top" &&
          layer !== body &&
          layer.contains(element),
      );
    // A layer comes before the headers inside it.
    const inPageOrder = [...candidates].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1,
    );
    for (const element of inPageOrder) {
      if (
        !(element instanceof HTMLElement) ||
        element === body ||
        !body.contains(element) ||
        offsets.has(element)
      ) {
        continue;
      }
      const { position, top, boxSizing } = getComputedStyle(element);
      if (position !== "fixed" && position !== "sticky") continue;
      const inset = parseFloat(top);
      if (!(inset >= 0 && inset < height)) continue;
      // It sticks below the padding of its layer already.
      if (position === "sticky" && isInMovedLayer(element)) continue;
      if (element.getBoundingClientRect().height < window.innerHeight) {
        offset(element, "top", height);
      } else if (
        position === "fixed" &&
        boxSizing === "border-box" &&
        !element.matches("canvas, embed, iframe, img, object, video")
      ) {
        // A full-screen layer, such as a search dialog, keeps its size and
        // moves its content. Without border-box the padding would make it
        // taller, and it would squeeze a video or an image.
        offset(element, "padding-top", height);
      }
    }
    offset(body, "padding-top", height);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  const stopObserving = observeResize(bar, schedule);
  const changes = new MutationObserver(schedule);
  changes.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  update();
  return () => {
    changes.disconnect();
    stopObserving();
    cancelAnimationFrame(frame);
    for (const element of offsets.keys()) restore(element);
  };
}
