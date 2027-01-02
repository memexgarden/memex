export function isReasonableDate(date: Date): boolean {
  const year = date.getUTCFullYear();
  return year >= 1900 && year <= 2100;
}

// Undefined denotes free text. Null denotes an ISO-shaped value outside the supported range.
export function parseIsoDate(value: string): number | undefined | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value);
  if (!parts) return undefined;

  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;

  const date = new Date(value);
  return isReasonableDate(date) ? date.getTime() : null;
}

export function parseNativeDate(value: string): number | null {
  const date = new Date(value + " UTC");
  if (!isReasonableDate(date)) return null;

  // Native Date can turn days 29–31 into days 1–3 of the next month.
  // Check against day 28 so the native parser decides which token is the day.
  if (date.getUTCDate() <= 3) {
    const probe = value.replace(/\b(?:29|30|31)\b/g, "28");
    if (probe !== value && new Date(probe + " UTC").getUTCDate() === 28) {
      return null;
    }
  }
  return date.getTime();
}
