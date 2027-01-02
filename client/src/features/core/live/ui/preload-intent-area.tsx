import type { ComponentProps } from "react";
import { usePreloadIntent } from "./use-sidebar-preload";

/**
 * The area of one button. It loads the code behind the button when the pointer
 * rests on it, or when the button gets the focus or a press.
 */
export function PreloadIntentArea({
  onPreload,
  ...props
}: Omit<
  ComponentProps<"div">,
  "onPointerEnter" | "onPointerLeave" | "onPointerDown" | "onFocus"
> & {
  /** Nothing loads without it, for example for a disabled button. */
  onPreload: (() => void) | undefined;
}) {
  return <div {...props} {...usePreloadIntent(onPreload)} />;
}
