/** What the extension's connect prompt asks the background to do. */
export const MEMEX_BACKEND_PROFILE_COMMAND =
  "MEMEX_BACKEND_PROFILE_COMMAND" as const;

export type MemexBackendProfileCommand =
  | { type: typeof MEMEX_BACKEND_PROFILE_COMMAND; action: "list" }
  | {
      type: typeof MEMEX_BACKEND_PROFILE_COMMAND;
      action: "connect-prompt-state";
    }
  | {
      type: typeof MEMEX_BACKEND_PROFILE_COMMAND;
      action: "approve-connect";
      requestId: string;
    }
  | {
      type: typeof MEMEX_BACKEND_PROFILE_COMMAND;
      action: "deny-connect";
      requestId: string;
    }
  | {
      type: typeof MEMEX_BACKEND_PROFILE_COMMAND;
      action: "switch";
      profileId: string;
    }
  | {
      type: typeof MEMEX_BACKEND_PROFILE_COMMAND;
      action: "remove";
      profileId: string;
    }
  | {
      type: typeof MEMEX_BACKEND_PROFILE_COMMAND;
      action: "check-compatibility";
      profileId?: string;
    };
