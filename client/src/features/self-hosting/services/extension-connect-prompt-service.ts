import type { Effect } from "effect";
import { attempt } from "../utils/attempt";
import type { MemexBackendProfileCommand } from "../utils/backend-profile-command";
import {
  MEMEX_BACKEND_PROFILE_STORAGE_KEY,
  MEMEX_COMPATIBILITY_STORAGE_KEY,
  MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY,
} from "../utils/profiles";
import type { ExtensionConnectPromptServiceInterface } from "./types";

const WATCHED_KEYS = [
  MEMEX_BACKEND_PROFILE_STORAGE_KEY,
  MEMEX_COMPATIBILITY_STORAGE_KEY,
  MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY,
];

type StorageListener = (changes: Record<string, unknown>) => void;

export class ExtensionConnectPromptService implements ExtensionConnectPromptServiceInterface {
  constructor(
    private readonly deps: {
      webExtAPIs: {
        runtime: { sendMessage(message: unknown): Promise<unknown> };
        storage: {
          onChanged: {
            addListener(listener: StorageListener): void;
            removeListener(listener: StorageListener): void;
          };
        };
      };
      window: Pick<Window, "close">;
    },
  ) {}

  sendCommand<Response>(
    command: MemexBackendProfileCommand,
  ): Effect.Effect<Response | undefined, unknown> {
    return attempt(
      () =>
        this.deps.webExtAPIs.runtime.sendMessage(command) as Promise<
          Response | undefined
        >,
    );
  }

  onServersChanged(listener: () => void): () => void {
    const { onChanged } = this.deps.webExtAPIs.storage;
    const handleChange: StorageListener = (changes) => {
      if (WATCHED_KEYS.some((key) => key in changes)) listener();
    };
    onChanged.addListener(handleChange);
    return () => onChanged.removeListener(handleChange);
  }

  closeWindow(): void {
    this.deps.window.close();
  }
}
