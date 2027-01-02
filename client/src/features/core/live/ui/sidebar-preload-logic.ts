import { Logic } from "@app/common/features/core/logic/logic";
import { createPreloadIntent } from "./sidebar-preload-intent";

interface PreloadIntentInputs {
  onPreload: (() => void) | undefined;
}

/** Stops a waiting preload when its button leaves the page. */
export class PreloadIntentLogic extends Logic<
  { initialInputs: PreloadIntentInputs },
  Record<string, never>
> {
  readonly intent = createPreloadIntent(() => this.currentInputs.onPreload?.());

  constructor(deps: { initialInputs: PreloadIntentInputs }) {
    super({ deps, initialState: {} });
  }

  protected async onInitialize(): Promise<void> {
    this.registerCleanup(this.intent.cancel);
  }
}
