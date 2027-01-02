import { HOST_PAGE_FONT_FAMILY } from "@/features/core/utils/host-page-font";

/**
 * The look of the small outline `Button` and of the `LazyTooltip` of the app,
 * without their code and without the styles of the theme, which are too large
 * for an idle tab. The colours are the tokens of `core/ui/coss.css`. The sizes
 * are in px, because Reddit changes the root font size.
 */
export const REDDIT_SAVE_BUTTON_STYLES = `
:host {
  --accent: color-mix(in oklab, black 4%, transparent);
  --background: white;
  --border: color-mix(in oklab, black 8%, transparent);
  --foreground: oklch(26.9% 0 0);
  --input: color-mix(in oklab, black 10%, transparent);
  --popover: white;
  --ring: oklch(70.8% 0 0);
  all: initial;
  display: block;
  color: var(--foreground);
  font: 16px/1.5 "${HOST_PAGE_FONT_FAMILY}", "Cal Sans", sans-serif;
  tab-size: 4;
  -webkit-text-size-adjust: 100%;
  -webkit-tap-highlight-color: transparent;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
:host(.dark) {
  --accent: color-mix(in oklab, white 4%, transparent);
  --background: color-mix(in srgb, oklch(14.5% 0 0) 95%, white);
  --border: color-mix(in oklab, white 6%, transparent);
  --foreground: oklch(97% 0 0);
  --input: color-mix(in oklab, white 8%, transparent);
  --popover: color-mix(in srgb, var(--background) 98%, white);
  --ring: oklch(55.6% 0 0);
}
*, ::before, ::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border: 0 solid;
}
.slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 4px;
  cursor: pointer;
}
button {
  --focus: 0 0 transparent;
  --shadow: 0 1px 2px 0 color-mix(in oklab, black 5%, transparent);
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding-inline: 9px;
  border: 1px solid var(--input);
  border-radius: 10px;
  outline-style: none;
  background-color: var(--popover);
  background-clip: padding-box;
  box-shadow: var(--focus), var(--shadow);
  color: inherit;
  font: inherit;
  font-weight: 500;
  letter-spacing: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: box-shadow 0.15s cubic-bezier(0.4, 0, 0.2, 1);
}
button::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 9px;
  pointer-events: none;
}
button:not(:disabled, :active)::before {
  box-shadow: 0 1px color-mix(in oklab, black 4%, transparent);
}
button:focus-visible {
  --focus: 0 0 0 1px var(--background), 0 0 0 3px var(--ring);
}
button:is(:disabled, :active) { --shadow: 0 0 transparent; }
button:disabled { opacity: 0.64; }
button:is(:disabled, .running) { pointer-events: none; }
button:active { background-color: color-mix(in oklab, var(--accent) 50%, transparent); }
:host(.dark) button {
  background-color: color-mix(in oklab, var(--input) 32%, transparent);
  background-clip: border-box;
}
:host(.dark) button:not(:disabled)::before {
  box-shadow: 0 -1px color-mix(in oklab, white 2%, transparent);
}
:host(.dark) button:not(:disabled, :active)::before {
  box-shadow: 0 -1px color-mix(in oklab, white 6%, transparent);
}
:host(.dark) button:active { background-color: color-mix(in oklab, var(--input) 64%, transparent); }
@media (hover: hover) {
  button:hover { background-color: color-mix(in oklab, var(--accent) 50%, transparent); }
  :host(.dark) button:hover { background-color: color-mix(in oklab, var(--input) 64%, transparent); }
}
@media (pointer: coarse) {
  button::after {
    content: "";
    position: absolute;
    width: 100%;
    height: 100%;
    min-width: 44px;
    min-height: 44px;
  }
}
img, svg {
  display: block;
  flex-shrink: 0;
  vertical-align: middle;
}
img { max-width: 100%; height: auto; }
svg {
  width: 18px;
  height: 18px;
  margin-inline: -2px;
  opacity: 0.8;
  pointer-events: none;
}
@media (min-width: 640px) {
  button { height: 28px; font-size: 14px; line-height: 20px; }
  svg { width: 16px; height: 16px; }
}
svg.spinner { width: 20px; height: 20px; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.tooltip {
  position: fixed;
  inset: auto;
  z-index: 2147483646;
  width: max-content;
  height: auto;
  max-width: calc(100vw - 10px);
  padding: 4px 8px;
  overflow: visible;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--popover) padding-box;
  box-shadow:
    0 4px 6px -1px color-mix(in oklab, black 5%, transparent),
    0 2px 4px -2px color-mix(in oklab, black 5%, transparent);
  color: var(--foreground);
  font-size: 12px;
  line-height: 16px;
  text-wrap: balance;
  pointer-events: none;
  transform-origin: 50% calc(100% + 4px);
  transition: scale 0.15s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.15s cubic-bezier(0.4, 0, 0.2, 1);
}
.tooltip.below { transform-origin: 50% -4px; }
.tooltip.closing { scale: 0.98; opacity: 0; }
@starting-style {
  .tooltip { scale: 0.98; opacity: 0; }
}
.tooltip::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 7px;
  box-shadow: 0 1px color-mix(in oklab, black 4%, transparent);
  pointer-events: none;
}
:host(.dark) .tooltip { background-clip: border-box; }
:host(.dark) .tooltip::before {
  box-shadow: 0 -1px color-mix(in oklab, white 6%, transparent);
}
`;
