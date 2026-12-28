export type CheckoutTabUpdateListener = (
  tabId: number,
  change: { url?: string },
) => void;

export interface CheckoutTab {
  id?: number;
}

export interface CheckoutTabsServiceInterface {
  open(url: string): Promise<CheckoutTab>;
  close(tabId: number): Promise<void>;
  activate(tabId: number): Promise<CheckoutTab | undefined>;
  findByUrl(url: string): Promise<CheckoutTab[]>;
  addUpdateListener(listener: CheckoutTabUpdateListener): void;
  removeUpdateListener(listener: CheckoutTabUpdateListener): void;
}

export interface PricingNavigationServiceInterface {
  replaceHash(hash: string): void;
  observeHash(onChange: (hash: string) => void, signal: AbortSignal): void;
  scrollAfterMount(id: string, signal: AbortSignal): void;
}
