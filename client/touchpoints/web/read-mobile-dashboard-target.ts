/** The path that a native navigation event asks for, or null for another site. */
export function readMobileDashboardTarget(event: Event): string | null {
  const detail = (event as CustomEvent<{ url?: unknown }>).detail;
  if (typeof detail?.url !== "string") {
    return null;
  }
  try {
    const target = new URL(detail.url, window.location.origin);
    return target.origin === window.location.origin
      ? `${target.pathname}${target.search}${target.hash}`
      : null;
  } catch {
    return null;
  }
}
