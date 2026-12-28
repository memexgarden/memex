import { usdToUsageMicros } from "../../../usage-pricing/types";
export const LOW_CREDIT_REMINDER_THRESHOLDS_MICROS = [
  usdToUsageMicros(0.2),
  usdToUsageMicros(0.1),
] as const;

export function isDurationPricedVideo(
  type: string,
): type is "instagram" | "tiktok" | "rumble" {
  return type === "instagram" || type === "tiktok" || type === "rumble";
}

export const AI_MANAGED_CHAT_MIN_START_USAGE_MICROS = usdToUsageMicros(0.05);
