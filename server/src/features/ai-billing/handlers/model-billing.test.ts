import { Effect } from "effect";
import { expect, it } from "vitest";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { AiBillingLogic } from "../logic/ai-billing-logic";
import { setOpenRouterCredential } from "./model-billing";

it.each([42, null, { key: "sk-or" }])(
  "refuses %j as an OpenRouter key",
  async (apiKey) => {
    const deps = {
      userId: "user-1",
      modelBillingWorkflow: new AiBillingLogic({
        storage: {},
        services: {},
      } as never),
    } as unknown as FunctionHandlerDeps;

    await expect(
      Effect.runPromise(
        Effect.suspend(() => setOpenRouterCredential({ apiKey }, deps)),
      ),
    ).rejects.toMatchObject({ errorCode: "provider_key_invalid" });
  },
);
