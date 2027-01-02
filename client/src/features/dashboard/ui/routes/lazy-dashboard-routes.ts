import { lazySurface } from "@/features/core/ui/lazy-surface";

// Apart from the Dashboard, so the in-page sidebar can load a route beside the
// Dashboard and not after it.
const loadNotesRoute = () => import("./dashboard-notes-route");
const loadTranscriptRoute = () => import("./dashboard-transcript-route");
const loadAIChatRoute = () => import("./dashboard-ai-chat-route");

export const DashboardNotesRouteSurface = lazySurface(
  async () => (await loadNotesRoute()).DashboardNotesRouteSurface,
);
export const DashboardTranscriptRouteSurface = lazySurface(
  async () => (await loadTranscriptRoute()).DashboardTranscriptRouteSurface,
);
export const DashboardAIChatRouteSurface = lazySurface(
  async () => (await loadAIChatRoute()).DashboardAIChatRouteSurface,
);

/**
 * Loads a route before it opens, and rejects when its code does not load. The
 * surface comes second, because it keeps a failure until a person retries.
 */
export const preloadDashboardRoute = {
  notes: () => loadNotesRoute().then(DashboardNotesRouteSurface.preload),
  transcript: () =>
    loadTranscriptRoute().then(DashboardTranscriptRouteSurface.preload),
  chat: () => loadAIChatRoute().then(DashboardAIChatRouteSurface.preload),
};
