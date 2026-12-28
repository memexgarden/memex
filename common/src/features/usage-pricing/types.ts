export const USD_MICROS_PER_USD = 1_000_000;

export function usdToUsageMicros(amountUsd: number): number {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
    return 0;
  }

  return Math.round(amountUsd * USD_MICROS_PER_USD);
}

export const USAGE_BALANCE_EPSILON_MICROS = 1;

export function normalizeUsageMicros(value: number | null | undefined): number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value > USAGE_BALANCE_EPSILON_MICROS
    ? Math.round(value)
    : 0;
}

// One credit is one US cent of usage balance.
export const USAGE_MICROS_PER_CREDIT = USD_MICROS_PER_USD / 100;

export const CLIENT_ACTION_MIN_START_USAGE_MICROS = usdToUsageMicros(0.01);
