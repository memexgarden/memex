/**
 * Round glass look of the mobile dashboard bars, taken from the T3 Code mobile
 * app (GlassSurface and ComposerSurface): a 75% surface fill, the border token
 * and the 0 6px 28px shadow at 15% black (35% in dark). Render it through
 * `GlassButton` and `GlassGroup` in `project-registry/overlay-button/glass`.
 * Reviewed: RX-06
 */
export const MOBILE_GLASS_ROUND_CLASS = "rounded-full before:rounded-full";
export const MOBILE_GLASS_SURFACE_CLASS = `${MOBILE_GLASS_ROUND_CLASS} border-border bg-background/75 dark:bg-background/75 shadow-[0_6px_28px] shadow-black/15 dark:shadow-black/35 hover:bg-background/90 dark:hover:bg-background/90 backdrop-blur-xl backdrop-saturate-150`;

export const MOBILE_GLASS_SIZE_CLASS = "size-12.5 sm:size-12.5";
export const MOBILE_GLASS_HEIGHT_CLASS = "h-12.5";
export const MOBILE_GLASS_BUTTON_CLASS = `${MOBILE_GLASS_SURFACE_CLASS} ${MOBILE_GLASS_SIZE_CLASS}`;
export const MOBILE_GLASS_ICON_CLASS = "size-5";
export const MOBILE_BAR_HEIGHT = 50 + 2 * 8;
export const MOBILE_BAR_TOP_INSET = `calc(${MOBILE_BAR_HEIGHT}px + env(safe-area-inset-top, 0px))`;
