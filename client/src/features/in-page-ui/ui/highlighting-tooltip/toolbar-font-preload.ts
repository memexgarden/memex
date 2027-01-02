import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";

/** The size and the weight of a small button. */
const BUTTON_FONT = "500 12px";
/** A toolbar in another font is better than none. */
const LONGEST_WAIT = "100 millis";

/**
 * Fetches the font of the toolbar when somebody starts to press on text. The
 * browser fetches a font only for text on the screen, so the toolbar would
 * show in another font first and then change its width.
 */
export function createToolbarFontPreload() {
  let ready: Promise<void> | null = null;
  return {
    /** Resolves when the font is there, or when it takes too long. */
    start: async (portalRoot: HTMLElement | undefined): Promise<void> => {
      const view = portalRoot?.ownerDocument.defaultView;
      if (ready || !portalRoot || !view) return ready ?? undefined;
      const { fontFamily } = view.getComputedStyle(portalRoot);
      const { fonts } = portalRoot.ownerDocument;
      ready = runBoundaryEffect(
        Effect.tryPromise({
          try: async () => fonts?.load(`${BUTTON_FONT} ${fontFamily}`),
          catch: (error) => error,
        }).pipe(
          // Without the font the toolbar shows in the next one of the list.
          Effect.timeout(LONGEST_WAIT),
          Effect.ignore,
        ),
      );
      return ready;
    },
  };
}
