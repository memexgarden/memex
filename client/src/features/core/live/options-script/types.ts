import type { RemotelyCallableInterface } from "@/features/core/utils/rpc/types";
import type { OptionsScriptEvent } from "./events";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import type { OptionsScriptGlobalUILogic } from "@/features/global-ui-state/ui/options-script-global-ui-logic";

export interface OptionsContextType extends ExtUIContextType<OptionsScriptGlobalUILogic> {}

export interface OptionsScriptRemoteInterface extends RemotelyCallableInterface<OptionsScriptEvent> {}
