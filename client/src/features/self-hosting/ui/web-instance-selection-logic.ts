import { Logic } from "@app/common/features/core/logic/logic";
import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/core/utils/public-endpoints";
import { parseServerAddress } from "../utils/server-address";

interface WebInstanceSelectionLogicState {
  /** Memex Cloud itself does not offer to open Memex Cloud. */
  isCloudOffered: boolean;
  isFormOpen: boolean;
  originInput: string;
  error: string | null;
}

/** Opens the sign-in page of another server. That page does the rest. */
export class WebInstanceSelectionLogic extends Logic<
  object,
  WebInstanceSelectionLogicState
> {
  constructor(deps: object) {
    super({
      deps,
      initialState: {
        isCloudOffered:
          typeof window !== "undefined" &&
          window.location.origin !== HOSTED_MEMEX_PUBLIC_ORIGIN,
        isFormOpen: false,
        originInput: "",
        error: null,
      },
    });
  }

  openForm = (): void => {
    this.setState({ isFormOpen: true, error: null });
  };

  closeForm = (): void => {
    this.setState({ isFormOpen: false, originInput: "", error: null });
  };

  setOriginInput = (value: string): void => {
    this.setState({ originInput: value, error: null });
  };

  submitForm = (event: { preventDefault(): void }): void => {
    event.preventDefault();
    let origin: string;
    try {
      origin = parseServerAddress(this.state.originInput);
    } catch (error) {
      this.setState({
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    window.location.assign(`${origin}/auth`);
  };

  openCloud = (): void => {
    window.location.assign(`${HOSTED_MEMEX_PUBLIC_ORIGIN}/auth`);
  };

  focusOriginInput = (element: HTMLInputElement | null): void => {
    element?.focus();
  };
}
