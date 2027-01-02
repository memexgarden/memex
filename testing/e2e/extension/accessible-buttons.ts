import { CdpConnection } from "./cdp.ts";

interface AccessibleNode {
  role?: { value: string };
  name?: { value: string };
  backendDOMNodeId?: number;
}

/** The buttons of a tab as Chrome gives them to a screen reader. */
export class AccessibleButtons {
  private readonly imageUrls = new Map<string, string>();
  private readonly loadedImageUrls = new Set<string>();

  private constructor(private readonly session: CdpConnection) {
    session.onEvent<{
      requestId: string;
      type: string;
      response: { url: string };
    }>("Network.responseReceived", ({ requestId, type, response }) => {
      if (type === "Image") this.imageUrls.set(requestId, response.url);
    });
    session.onEvent<{ requestId: string }>(
      "Network.loadingFinished",
      ({ requestId }) => {
        const url = this.imageUrls.get(requestId);
        if (url) this.loadedImageUrls.add(url);
      },
    );
  }

  static async open(webSocketUrl: string): Promise<AccessibleButtons> {
    const session = await CdpConnection.open(webSocketUrl);
    const buttons = new AccessibleButtons(session);
    await session.send("Network.enable");
    return buttons;
  }

  close(): void {
    this.session.close();
  }

  async count(name: string): Promise<number> {
    return (await this.find(name)).length;
  }

  /** Without a pointer and without the focus, as a screen reader can. */
  async press(name: string): Promise<void> {
    await this.callOn(name, "function () { this.click(); }");
  }

  async hasLoadedImage(name: string): Promise<boolean> {
    const urls = await this.callOn<string[]>(
      name,
      `function () {
        return [...this.querySelectorAll("*")]
          .map((part) => /url\\("([^"]+)"\\)/.exec(getComputedStyle(part).maskImage)?.[1])
          .filter(Boolean);
      }`,
    );
    return (
      urls.length > 0 && urls.every((url) => this.loadedImageUrls.has(url))
    );
  }

  private async callOn<T>(
    name: string,
    functionDeclaration: string,
  ): Promise<T> {
    const [button] = await this.find(name);
    if (!button) throw new Error(`There is no button "${name}"`);
    const { object } = await this.session.send<{
      object: { objectId: string };
    }>("DOM.resolveNode", { backendNodeId: button.backendDOMNodeId });
    const { result } = await this.session.send<{ result: { value: T } }>(
      "Runtime.callFunctionOn",
      { objectId: object.objectId, functionDeclaration, returnByValue: true },
    );
    return result.value;
  }

  private async find(wanted: string): Promise<AccessibleNode[]> {
    const { nodes } = await this.session.send<{ nodes: AccessibleNode[] }>(
      "Accessibility.getFullAXTree",
    );
    return nodes.filter(
      ({ role, name }) => role?.value === "button" && name?.value === wanted,
    );
  }
}
