import type { NavigateFunction, NavigateOptions, To } from "react-router-dom";

/** Work that outlives its page must not move the person off the next page. */
export function navigateWhileOpen(
  signal: AbortSignal,
  navigate: NavigateFunction,
): NavigateFunction {
  return (to: To | number, options?: NavigateOptions) => {
    if (signal.aborted) return;
    return typeof to === "number" ? navigate(to) : navigate(to, options);
  };
}
