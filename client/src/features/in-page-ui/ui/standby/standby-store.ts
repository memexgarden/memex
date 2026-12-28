import type { TaskState } from "@app/common/features/core/logic/logic";

interface LoadUiState {
  loadUiState: TaskState;
  loadUiError: string | null;
}

/**
 * The state and the lifetime of a script that is on every page, without `Logic`:
 * Effect alone takes 0.24 MB of JavaScript memory in each tab. Reviewed: RX-15
 */
export abstract class StandbyStore<Deps, State extends LoadUiState> {
  private currentState: State;
  private controller = new AbortController();
  private readonly listeners = new Set<() => void>();
  private cleanups: (() => void)[] = [];

  constructor(
    protected readonly deps: Deps,
    initialState: State,
  ) {
    this.currentState = initialState;
  }

  get state(): Readonly<State> {
    return this.currentState;
  }

  protected get signal(): AbortSignal {
    return this.controller.signal;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Also starts again after a cleanup. */
  protected open(): void {
    if (!this.signal.aborted) return;
    this.controller = new AbortController();
    // The cleanup stopped a load that still ran.
    this.setState({ loadUiState: "pristine" } as Partial<State>);
  }

  cleanup(): void {
    if (this.signal.aborted) return;
    this.controller.abort();
    for (const cleanup of this.cleanups.toReversed()) cleanup();
    this.cleanups = [];
  }

  protected setState(change: Partial<State>): void {
    if (this.signal.aborted) return;
    const { currentState } = this;
    const hasChanged = Object.entries(change).some(
      ([key, value]) => !Object.is(currentState[key as keyof State], value),
    );
    // The view builds a notice again for each change, also under a pointer.
    if (!hasChanged) return;
    this.currentState = { ...this.currentState, ...change };
    for (const listener of this.listeners) listener();
  }

  protected registerCleanup(cleanup: () => void): () => void {
    this.cleanups.push(cleanup);
    return cleanup;
  }

  /** Keeps `loadUiState` and `loadUiError` in step with the work. */
  protected runLoadUi(work: () => Promise<void>): void {
    const { signal } = this;
    const finish = (change: LoadUiState) => {
      if (!signal.aborted) this.setState(change as Partial<State>);
    };
    this.setState({
      loadUiState: "running",
      loadUiError: null,
    } as Partial<State>);
    work().then(
      () => finish({ loadUiState: "success", loadUiError: null }),
      (error: unknown) =>
        finish({
          loadUiState: "error",
          loadUiError: error instanceof Error ? error.message : String(error),
        }),
    );
  }
}
