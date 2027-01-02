import type { YoutubeSessionFlag } from "../logic/types";

type SessionStorage = Pick<Storage, "getItem" | "setItem">;

export class YoutubeToolbarSessionStorage {
  constructor(
    private readonly deps: { sessionStorage: SessionStorage | null },
  ) {}

  read(flag: YoutubeSessionFlag): boolean {
    return (
      this.deps.sessionStorage?.getItem(`memex:youtube:${flag}`) === "true"
    );
  }

  set(flag: YoutubeSessionFlag): void {
    if (!this.deps.sessionStorage) {
      throw new Error("YouTube toolbar session storage is unavailable.");
    }
    this.deps.sessionStorage.setItem(`memex:youtube:${flag}`, "true");
  }
}
