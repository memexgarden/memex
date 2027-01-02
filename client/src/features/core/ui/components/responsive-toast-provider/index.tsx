import { useEffect, type CSSProperties, type ReactNode } from "react";
import {
  toastManager,
  type ToastPosition,
} from "@/features/core/ui/coss/toast";
import { StackedToastProvider } from "@/features/core/ui/registry/toast/stacked-toast-provider";
import { useIsMobile } from "@/features/core/ui/coss/use-media-query";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { MAX_Z_INDEX } from "@/features/core/utils/overlay-stack";
import { showRequestedToasts } from "./toast-requests";

/**
 * Stacked coss toasts (title, description and action in one column) for one page: from the top centre on phones (or
 * `mobilePosition`) and at the bottom right elsewhere (or `desktopPosition`). Mount one per page; every `toastManager` toast on
 * that page shows here. It needs no app context, so it can wrap a whole root.
 */
export function ResponsiveToastProvider({
  portalContainer,
  desktopPosition = "bottom-right",
  mobilePosition = "top-center",
  bottomInset = "var(--memex-native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))",
  isAboveOverlays = false,
  children,
}: {
  /** The portal target of an injected UI, such as its shadow root's portal root. */
  portalContainer?: HTMLElement;
  /** Where toasts show on wider screens, clear of UI pinned to a page edge. */
  desktopPosition?: ToastPosition;
  /** Where toasts show on phones and in narrow windows. */
  mobilePosition?: ToastPosition;
  /** What toasts at the bottom stay above, such as the bottom bar of a phone. */
  bottomInset?: string;
  /** For a page whose sheets would hide a toast while they are open. */
  isAboveOverlays?: boolean;
  children: ReactNode;
}) {
  // Effect: the toasts that other code requested, shown after the provider below listens to `toastManager`.
  useEffect(() => showRequestedToasts((toast) => toastManager.add(toast)), []);
  const isMobile = useIsMobile();
  const position = isMobile ? mobilePosition : desktopPosition;
  const isAtBottom = position.startsWith("bottom");
  return (
    <StackedToastProvider
      position={position}
      portalProps={{
        container: portalContainer,
        className: cn(
          "wrap-anywhere",
          isAboveOverlays && "relative",
          isAtBottom && "*:mb-(--toast-bottom-inset)",
        ),
        style: {
          zIndex: isAboveOverlays ? MAX_Z_INDEX : undefined,
          "--toast-bottom-inset": isAtBottom ? bottomInset : undefined,
        } as CSSProperties,
      }}
    >
      {children}
    </StackedToastProvider>
  );
}
