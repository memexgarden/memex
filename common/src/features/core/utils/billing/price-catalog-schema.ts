import { z } from "zod";

const amount = z.number().int().nonnegative().max(100_000_000);
const positive = amount.positive();
const prices = z.record(z.string(), positive);
export const priceCatalogSchema = z.object({
  version: z.string().min(1),
  rates: z.object({
    saveMicros: prices,
    contentFetchMicros: prices,
    ownKeyMicros: positive,
    pdfBlockMicros: positive,
    pdfPages: positive,
    videoMinimumMicros: positive,
    transcriptionSeconds: positive.refine((seconds) => 3600 % seconds === 0),
    transcriptionCentsPerHour: z.object({
      hosted: positive,
      selfHosted: positive,
    }),
    premiumCentsPerHour: positive,
    apiRequestMicros: amount,
    trialCredits: positive,
    ai: z.object({
      serviceMultiplier: positive,
      minimumMicros: positive,
      perThousandTokensMicros: positive,
    }),
    plans: z.record(
      z.string(),
      z.object({
        amountCents: positive,
        credits: amount,
        appStoreCents: positive.optional(),
      }),
    ),
  }),
});
