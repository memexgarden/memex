import type { toastManager } from "@/features/core/ui/coss/toast";

type Toast = Parameters<typeof toastManager.add>[0];
type ShowToast = (toast: Toast) => unknown;

/*
 * Toasts for a page that loads the toast parts only when it has one to show.
 * A toast waits here until a `ResponsiveToastProvider` is on the page.
 */
let show: ShowToast | undefined;
let waiting: Toast[] = [];
let hasRequest = false;
const listeners = new Set<() => void>();

export function requestToast(toast: Toast): void {
  if (show) {
    show(toast);
    return;
  }
  waiting = [...waiting, toast];
  hasRequest = true;
  for (const listener of listeners) listener();
}

/** Stays true, because a toast that shows still needs its provider. */
export const hasToastRequest = (): boolean => hasRequest;

export function subscribeToToastRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shows what waits and what comes later, until the returned function runs. */
export function showRequestedToasts(showToast: ShowToast): () => void {
  show = showToast;
  const toasts = waiting;
  waiting = [];
  for (const toast of toasts) showToast(toast);
  return () => {
    // The provider of the full in-page UI can replace that of the site shell.
    if (show === showToast) show = undefined;
  };
}
