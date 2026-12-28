export const CHOICE_KEY = "memex-product-analytics-choice";

/** A browser tells the other tabs of a change with this event. */
export function answerInOtherTab(
  choice: object,
  { isTold = true }: { isTold?: boolean } = {},
): void {
  localStorage.setItem(CHOICE_KEY, JSON.stringify(choice));
  if (isTold)
    window.dispatchEvent(
      new window.StorageEvent("storage", { key: CHOICE_KEY }),
    );
}

/** A browser sends it when the Back button brings back a page as it was. */
export function comeBackWithBackButton({ persisted = true } = {}): void {
  const event = new window.Event("pageshow");
  window.dispatchEvent(Object.assign(event, { persisted }));
}
