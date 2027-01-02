import { expect, it, onTestFinished, vi } from "vitest";
import type { PriceCatalog } from "@app/common/features/core/utils/billing/billing-plan-catalog";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { RECORDED_STRIPE_CUSTOMER } from "../../../../../../testing/e2e/pglite/recorded-stripe-customer";
import { AddCreditsLogic } from "./add-credits-logic";

runOnTestServer();

const PACK = "credit-pack-1000";
const PRICES_CHANGED =
  "Prices have changed. Check the new price and try again.";

/**
 * The open credit packs of an account whose price changes after the packs were
 * read. The real server finds the saved card of the stored Stripe customer and
 * checks the price. Only Stripe is a double.
 */
async function openPacksWithOldPrice(stripeCustomerId?: string) {
  const app = await setupSharedReadApp();
  const { sql, firstUser, bgModules, globalLogic, uiServices } = app;
  const readCatalog = async () => {
    const { rows } = await sql.query<{ catalog: PriceCatalog }>(
      "select public.memex_price_catalog($1) as catalog",
      [firstUser.id],
    );
    return rows[0].catalog;
  };
  if (stripeCustomerId)
    await sql.query(
      "insert into public.stripe_customers (user_id, stripe_customer_id) values ($1, $2)",
      [firstUser.id, stripeCustomerId],
    );
  app.answerOnServer("get-saved-card");
  app.answerOnServer("checkout");
  const tab = { closed: false, close: vi.fn(), location: { href: "" } };
  const inputs = {
    catalog: await readCatalog(),
    refreshPrices: () =>
      void readCatalog().then((catalog) =>
        logic.receiveInputs({ ...inputs, catalog }),
      ),
  };
  const logic = new AddCreditsLogic({
    services: uiServices,
    bgModules,
    globalLogic,
    window: { open: () => tab } as never,
    initialInputs: inputs,
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());

  const version = crypto.randomUUID();
  await sql.query(
    `insert into private.price_catalog (version, rates)
     select $1, jsonb_set(rates, array['plans', $2, 'amountCents'], '1500')
       from private.price_catalog where version = $3`,
    [version, PACK, inputs.catalog.version],
  );
  await sql.query(
    "insert into private.price_activation (user_id, version) values ($1, $2)",
    [firstUser.id, version],
  );
  const price = () =>
    logic.state.packs.find(({ planId }) => planId === PACK)?.priceUsd;
  expect(price()).not.toBe(15);
  return { logic, tab, price, firstUser };
}

it("shows the new price after the server refuses the old one, and opens the payment page with it", async () => {
  const { logic, tab, price, firstUser } = await openPacksWithOldPrice();

  logic.selectPack(PACK);

  await expect
    .poll(() => logic.state.purchaseError, { timeout: 10_000 })
    .toBe(PRICES_CHANGED);
  expect(logic.state.step).toBe("packs");
  expect(tab.location.href).toBe("");
  await expect.poll(price).toBe(15);

  logic.selectPack(PACK);

  await expect
    .poll(() => tab.location.href, { timeout: 10_000 })
    .toContain(`https://checkout.test/${firstUser.id}/`);
  expect(logic.state).toMatchObject({ step: "waiting", purchaseError: null });
}, 40_000);

it("keeps the saved card step open with the new price after the server refuses the old one", async () => {
  const { logic, price } = await openPacksWithOldPrice(
    RECORDED_STRIPE_CUSTOMER.id,
  );
  logic.selectPack(PACK);
  await expect
    .poll(() => logic.state.step, { timeout: 10_000 })
    .toBe("confirm");

  await logic.confirmPurchase();

  expect(logic.state).toMatchObject({
    step: "confirm",
    savedCard: RECORDED_STRIPE_CUSTOMER.card,
    purchaseError: PRICES_CHANGED,
  });
  await expect.poll(price).toBe(15);
  expect(logic.state).toMatchObject({
    step: "confirm",
    purchaseError: PRICES_CHANGED,
  });
}, 40_000);
