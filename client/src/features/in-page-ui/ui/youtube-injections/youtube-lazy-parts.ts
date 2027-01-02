import { Effect } from "effect";
import { createLazyUIModule } from "@/features/core/live/ui/lazy-ui-modules";
import { lazySurface } from "@/features/core/ui/lazy-surface";

/** The timeline, which a bar on a desktop page shows only while it is in use. */
export const VideoRangeSelector = lazySurface(
  async () => (await import("../video-range-selector")).VideoRangeSelector,
);

/** Only the phone layout shows it. */
export const PlaybackSpeedSlider = lazySurface(
  async () =>
    (await import("./youtube-playback-speed-slider")).PlaybackSpeedSlider,
);

/**
 * Not a `lazySurface`: its error card would open in the row of buttons. The
 * Logic tells about a failed load, and the next press loads again.
 */
export const lazyToolbarMenuPopup = createLazyUIModule(
  "in-page-ui/ui/youtube-injections/youtube-toolbar-menu-popup.tsx",
  () => import("./youtube-toolbar-menu-popup"),
);

export type LoadedToolbarMenuPopup =
  (typeof import("./youtube-toolbar-menu-popup"))["YoutubeToolbarMenuPopup"];

/** Null after a failed load, which it reports also when the bar is gone. */
export function loadToolbarMenuPopup({
  isSheet,
  onError,
}: {
  /** Phones show the menu in the bottom sheet, so both load together. */
  isSheet: boolean;
  onError: (error: unknown) => void;
}): Effect.Effect<LoadedToolbarMenuPopup | null> {
  return Effect.tryPromise({
    try: () =>
      Promise.all([lazyToolbarMenuPopup.load(), isSheet && preloadSheet()]),
    catch: (error) => error,
  }).pipe(
    Effect.map(([module]) => module.YoutubeToolbarMenuPopup),
    Effect.catch((error) =>
      Effect.sync(() => {
        onError(error);
        return null;
      }),
    ),
  );
}

async function preloadSheet(): Promise<void> {
  const { MobileBottomSheetPortal } =
    await import("@/features/mobile-bottom-sheet/ui/lazy");
  await MobileBottomSheetPortal.preload();
}
