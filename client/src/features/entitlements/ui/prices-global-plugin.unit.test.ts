// @vitest-environment happy-dom
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import { readFileSync } from "node:fs";
import { expect, it, vi, onTestFinished } from "vitest";
import { publishedPrices } from "@app/common/features/core/utils/billing/memex-services-prices";
import { getAvailablePlans } from "@app/common/features/core/utils/billing/billing-plan-catalog";
import { priceCatalogSchema } from "@app/common/features/core/utils/billing/price-catalog-schema";
import type { AvailablePlansOutput } from "@app/common/features/entitlements/types";
import {
  authUser,
  createAuthBackground,
} from "@/features/auth/utils/test-auth-background";
import { AdminUpdateService } from "@/features/self-hosting/services/admin-update-service";
import {
  EntitlementsBackgroundLogic,
  type Deps,
} from "../logic/entitlements-background-logic";
import { PricesGlobalPlugin } from "./prices-global-plugin";

function availablePlans(version: string): AvailablePlansOutput {
  const migration = readFileSync(
    "../server/database/migrations/20261228130100_price_catalog.sql",
    "utf8",
  );
  const catalog = priceCatalogSchema.parse({
    version,
    rates: JSON.parse(migration.split("$json$")[1]!),
  });
  return {
    selfHosted: true,
    environment: "development",
    isProduction: false,
    recoveryHint: "",
    plans: getAvailablePlans(catalog),
    catalog,
  };
}

it("refreshes the held Billing catalog on purchase and recovers connected prices independently", async () => {
  const background = createAuthBackground({ signedInAs: authUser("user-1") });
  const entitlements = new EntitlementsBackgroundLogic(
    background.deps as unknown as Deps,
  );
  background.server.functionResults["get-available-plans"] =
    availablePlans("first");
  const events = new EventEmitter<ErrorHandlingBackgroundEvent>();
  const captured: ErrorHandlingBackgroundEvent[] = [];
  events.listen((event) => {
    captured.push(event);
  });
  const managed = publishedPrices(availablePlans("remote").catalog!);
  managed.contentFetchMicros = {
    ...managed.contentFetchMicros,
    instagram: 500,
  };
  let connected = false;
  vi.stubGlobal("fetch", async () =>
    connected ? Response.json(managed) : new Response(null, { status: 503 }),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const plugin = new PricesGlobalPlugin({
    api: { background: { entitlements, errorHandling: { events } } },
    services: {
      logger: { error: vi.fn() },
      adminUpdate: new AdminUpdateService(),
    },
  });
  const { reader } = plugin;
  const release = reader.hold("account");
  await reader.ensure("account");
  expect(reader.state.values.account?.catalog?.version).toBe("first");
  expect(reader.state.values.account?.aiSearch).toBeUndefined();
  expect(reader.state.values.account?.contentFetchMicros).toEqual({});
  expect(captured).toMatchObject([
    {
      type: "captureError",
      options: {
        context: "prices-global-plugin:managed",
        errorClass: "yellow",
      },
    },
  ]);

  connected = true;
  await reader.refresh("account");
  const estimates = {
    aiSearch: managed.aiSearch,
    contentFetchMicros: managed.contentFetchMicros,
  };
  expect(reader.state.values.account).toMatchObject(estimates);
  const close = reader.hold("purchase");
  await reader.ensure("purchase");
  close();
  background.server.functionResults["get-available-plans"] =
    availablePlans("second");
  connected = false;
  await reader.ensure("account");
  expect(reader.state.values.account?.catalog?.version).toBe("first");
  const closeAgain = reader.hold("purchase");
  await reader.ensure("purchase");
  expect(reader.state.values.account?.catalog?.version).toBe("second");
  expect(reader.state.values.account).toMatchObject({
    ...estimates,
    managedStale: true,
  });
  background.failures.set("function.get-available-plans", new Error("Offline"));
  await reader.refresh("purchase");
  expect(reader.state.accountState).toBe("error");
  expect(reader.state.values.account?.catalog?.version).toBe("second");
  connected = true;
  background.failures.clear();
  await reader.refresh("account");
  expect(reader.state.values.account?.managedStale).toBe(false);
  expect(reader.state.accountState).toBe("success");
  const plans = availablePlans("local");
  background.server.functionResults["get-available-plans"] = {
    ...plans,
    managedPriceSource: "first connection",
    managedPrices: {
      contentFetchMicros: { instagram: 700 },
      aiSearch: managed.aiSearch,
    },
  };
  await reader.refresh("account");
  expect(reader.state.values.account?.contentFetchMicros.instagram).toBe(700);
  background.server.functionResults["get-available-plans"] = {
    ...plans,
    managedPriceSource: "first connection",
    managedPrices: null,
  };
  await reader.refresh("account");
  expect(reader.state.values.account).toMatchObject({
    managedStale: true,
    contentFetchMicros: { instagram: 700 },
    aiSearch: managed.aiSearch,
  });
  background.server.functionResults["get-available-plans"] = {
    ...plans,
    managedPriceSource: "second connection",
    managedPrices: null,
  };
  await reader.refresh("account");
  expect(reader.state.values.account?.catalog?.version).toBe("local");
  expect(reader.state.values.account?.contentFetchMicros).toEqual({});
  expect(reader.state.values.account?.aiSearch).toBeUndefined();
  closeAgain();
  release();
  await plugin.cleanup();
});
