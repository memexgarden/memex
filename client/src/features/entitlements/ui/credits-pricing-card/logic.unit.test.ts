// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreditsPricingLogic, getItemPrices } from "./logic";

const TRIAL = {
  isTrial: true,
  amount: 0,
  usageBalanceMicros: 1_000_000,
  variantId: null,
};
const PACK = {
  isTrial: false,
  amount: 10,
  usageBalanceMicros: 10_000_000,
  variantId: "variant-10",
};

async function createLogic(startFree = vi.fn(async () => undefined)) {
  const logic = new CreditsPricingLogic({
    initialInputs: { stops: [TRIAL, PACK], startFree, priceVersion: "v2" },
  });
  await logic.initialize();
  const assign = vi
    .spyOn(window.location, "assign")
    .mockReturnValue(undefined as never);
  return { logic, startFree, assign };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CreditsPricingLogic", () => {
  it("opens the checkout of the selected pack", async () => {
    const { logic, startFree, assign } = await createLogic();

    await logic.buy();

    expect(assign).toHaveBeenCalledExactlyOnceWith(
      "/checkout?checkoutVariantId=variant-10&priceVersion=v2",
    );
    expect(startFree).not.toHaveBeenCalled();
    expect(logic.state.buyState).toBe("success");
  });

  it("starts the free trial without a checkout", async () => {
    const { logic, startFree, assign } = await createLogic();
    logic.selectPack(0);

    await logic.buy();

    expect(startFree).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows why the free trial did not start", async () => {
    const { logic } = await createLogic(
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    logic.selectPack(0);

    await logic.buy();

    expect(logic.state).toMatchObject({
      buyState: "error",
      buyError: "offline",
    });
  });
});

it("shows the two published hourly rates without applying a discount", () => {
  const price = (
    self: boolean,
    rates: { hosted: number; selfHosted: number },
  ) =>
    getItemPrices(self, {
      transcriptionCentsPerHour: rates,
      saveMicros: {
        web: 20000,
        image: 20000,
        twitter: 40000,
        substack: 20000,
        reddit: 20000,
        facebook: 20000,
        youtube: 20000,
        linkedin: 20000,
      },
      contentFetchMicros: { twitter: 20000 },
      pdfPages: 5,
      pdfBlockMicros: 20000,
      ownKeyMicros: 20000,
    }).find((row) => row.caption === "video transcription")?.price;
  for (const rates of [
    { hosted: 60, selfHosted: 20 },
    { hosted: 83, selfHosted: 17 },
  ]) {
    expect(price(true, rates)).toBe(`${rates.selfHosted}¢ / h`);
    expect(price(false, rates)).toBe(`${rates.hosted}¢ / h`);
  }
});

it("only groups sources with the same price for the selected hosting mode", () => {
  const rates = {
    saveMicros: {
      web: 20000,
      image: 20000,
      twitter: 40000,
      twitterProfile: 40000,
      substack: 20000,
      reddit: 20000,
      facebook: 20000,
      youtube: 20000,
      youtubeShorts: 20000,
      linkedin: 20000,
    },
    contentFetchMicros: {
      twitter: 20000,
      twitterProfile: 499,
      youtube: 10000,
      youtubeShorts: 12500,
    },
    transcriptionCentsPerHour: { hosted: 60, selfHosted: 20 },
    pdfPages: 5,
    pdfBlockMicros: 20000,
    ownKeyMicros: 20000,
  };
  const rows = (selfHosted: boolean) =>
    Object.fromEntries(
      getItemPrices(selfHosted, rates).flatMap((row) =>
        row.items.map((item) => [item.label, row.price]),
      ),
    );
  expect(rows(false)).toMatchObject({
    "YouTube & Shorts": "2¢",
    "posts & profiles": "4¢",
  });
  expect(rows(true)).toMatchObject({
    "YouTube videos": "1¢",
    "YouTube Shorts": "1.25¢",
    "X posts": "2¢",
    "X profiles": "0.0499¢",
  });
});
