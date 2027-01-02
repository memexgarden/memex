import { Logic } from "@app/common/features/core/logic/logic";
import type {
  NativeHostEnvironmentServiceInterface,
  NativeKeyboardFrame,
} from "../services/types";

interface IosKeyboardFrameDeps {
  nativeHostEnvironment: NativeHostEnvironmentServiceInterface;
  enabled: boolean;
}

/** Follows the frame of the iOS keyboard while enabled. */
export class IosKeyboardFrameLogic extends Logic<
  IosKeyboardFrameDeps,
  { keyboardFrame: NativeKeyboardFrame | null }
> {
  constructor(deps: IosKeyboardFrameDeps) {
    super({
      deps,
      initialState: {
        keyboardFrame: deps.enabled
          ? deps.nativeHostEnvironment.getKeyboardFrame()
          : null,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    if (!this.deps.enabled) return;
    this.registerCleanup(
      this.deps.nativeHostEnvironment.subscribeToKeyboardFrame(
        (keyboardFrame) => this.setState({ keyboardFrame }),
      ),
    );
  }
}
