export interface PageLocalStorageInterface {
  /** Null for a missing value. Throws for an unreadable one, as the asynchronous read rejects. */
  getItem(key: string): unknown;
}
