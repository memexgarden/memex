import { Logic } from "@app/common/features/core/logic/logic";
import {
  detectHostPageTheme,
  type HostPageTheme,
} from "@/features/core/utils/host-page-theme";

interface HostPageThemeLogicState {
  theme: HostPageTheme;
}

export class HostPageThemeLogic extends Logic<
  Record<string, never>,
  HostPageThemeLogicState
> {
  private observer: MutationObserver | null = null;

  constructor(deps: Record<string, never>) {
    super({ deps, initialState: { theme: detectHostPageTheme() } });
  }

  protected async onInitialize(): Promise<void> {
    this.updateTheme();
    this.observer = new MutationObserver(this.updateTheme);

    if (document.documentElement) {
      this.observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }
    if (document.body) {
      this.observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }
  }

  protected async onCleanup(): Promise<void> {
    this.observer?.disconnect();
    this.observer = null;
  }

  private updateTheme = (): void => {
    const theme = detectHostPageTheme();
    if (this.state.theme !== theme) {
      this.setState({ theme });
    }
  };
}
