import type { AvailablePlansOutput } from "@app/common/features/entitlements/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";

import { runHandlerEffect } from "../../core/handlers/handler-effect";
export async function getAvailablePlans(
  _payload: Record<string, never>,
  deps: FunctionHandlerDeps,
): Promise<AvailablePlansOutput> {
  return runHandlerEffect(
    deps.availablePlansWorkflow.getAvailablePlans(deps.userId ?? undefined),
    deps.request,
  );
}

export const getAvailablePlansOptions: FunctionHandlerOptions = {
  requiresAuth: false,
  cancelOnDisconnect: true,
  demoAccess: "read",
};

export type { AvailablePlansOutput };
