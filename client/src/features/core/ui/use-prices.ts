import type { PricesReader } from "@/features/entitlements/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { useGlobalPlugin, useGlobalReader } from "./global-logic-provider";
import { HeldLoadLogic } from "./held-load-logic";

export function usePrices(
  scope: "public" | "account" | "purchase" = "account",
) {
  const reader: PricesReader = useGlobalReader("prices");
  const { state } = useGlobalPlugin("prices");
  const { state: auth } = useGlobalPlugin("auth");
  useLogic({
    LogicClass: HeldLoadLogic<typeof scope>,
    deps: { reader, scope, userId: auth.userId },
  });
  const key = scope === "purchase" ? "account" : scope;
  const loadState = state[`${key}State`];
  return {
    prices: state.values[key],
    loadState,
    retry: () => void reader.refresh(scope),
  };
}
