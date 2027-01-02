/** Chrome stops an idle service worker after 30 seconds. */
export const STAY_AWAKE_INTERVAL_MS = 20_000;
/**
 * How long the page can take to get its code after an approval. Its request
 * can take a minute. The page can also close and never send a code, so the
 * wait ends by itself.
 */
export const CODE_WAIT_MS = 4 * STAY_AWAKE_INTERVAL_MS;

/**
 * The reload after a server change. It ends every waiting request, approved
 * page and exchange, so it runs after all of them settle.
 */
export class DeferredReload {
  private isRequested = false;
  /** By nonce. A running exchange has no timer. */
  private readonly signIns = new Map<
    string,
    ReturnType<typeof setTimeout> | undefined
  >();

  constructor(
    private readonly deps: {
      hasWaitingRequests: () => boolean;
      /** Uses a browser API, which keeps the worker and its timers. */
      stayAwake: () => void;
      reload: () => void;
    },
  ) {}

  request(): void {
    this.isRequested = true;
    this.flush();
  }

  waitForCode(nonce: string): void {
    const expiresAt = Date.now() + CODE_WAIT_MS;
    const wait = () => {
      this.signIns.set(
        nonce,
        setTimeout(() => {
          if (Date.now() >= expiresAt) return this.endSignIn(nonce);
          this.deps.stayAwake();
          wait();
        }, STAY_AWAKE_INTERVAL_MS),
      );
    };
    wait();
  }

  startExchange(nonce: string): void {
    clearTimeout(this.signIns.get(nonce));
    this.signIns.set(nonce, undefined);
  }

  endSignIn(nonce: string): void {
    clearTimeout(this.signIns.get(nonce));
    this.signIns.delete(nonce);
    this.flush();
  }

  flush(): void {
    if (
      !this.isRequested ||
      this.signIns.size > 0 ||
      this.deps.hasWaitingRequests()
    ) {
      return;
    }
    this.isRequested = false;
    this.deps.reload();
  }
}
