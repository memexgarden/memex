/** The publication URL as the card shows it. Empty when only a scheme is saved. */
export const formatPublicationUrlForDisplay = (url?: string): string =>
  (url ?? "").trim().replace(/^(?:https?:\/\/)?(?:www\.)?/i, "");
