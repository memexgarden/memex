import { Logic, type TaskState } from "@app/common/features/core/logic/logic";

interface InPageUiRootLogicState {
  portalRoot: HTMLElement | null;
  /** The sidebar handles the events of the other parts. */
  isSidebarReady: boolean;
}

interface InPageUiRootLogicDeps {
  initialInputs: {
    accountLoadState: TaskState;
    onSidebarReady: (() => void) | undefined;
  };
}

export class InPageUiRootLogic extends Logic<
  InPageUiRootLogicDeps,
  InPageUiRootLogicState
> {
  constructor(deps: InPageUiRootLogicDeps) {
    super({
      deps,
      initialState: { portalRoot: null, isSidebarReady: false },
    });
  }

  private isSidebarListening = false;

  protected onInputsChange(): void {
    // The sidebar stops listening while the account loads.
    if (this.currentInputs.accountLoadState === "running") {
      this.isSidebarListening = false;
    }
    this.updateSidebarReady();
  }

  /**
   * The sidebar calls it each time it starts to listen. After the account load
   * it calls before this Logic gets the new load state.
   */
  handleSidebarReady = (): void => {
    this.isSidebarListening = true;
    this.updateSidebarReady();
    this.currentInputs.onSidebarReady?.();
  };

  private updateSidebarReady(): void {
    this.setState({
      isSidebarReady:
        this.currentInputs.accountLoadState === "success" &&
        this.isSidebarListening,
    });
  }

  setPortalRoot = (portalRoot: HTMLElement | null): void => {
    if (this.state.portalRoot !== portalRoot) {
      this.setState({ portalRoot });
    }
  };
}
