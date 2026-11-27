// number, signed, chartNumber and shortDate are reused from dashboard-next/lib/forecast.ts.

export const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** One minus character everywhere (U+2212), never the hyphen. */
export const MINUS = "\u2212";
export const number = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "n/a";
  const rounded = Math.round(value);
  return (rounded === 0 ? 0 : rounded).toLocaleString("en-AU").replace("-", MINUS);
};
/** "+1,596", "\u2212537" and a plain "0" (never "+0"). */
export const signed = (value: number) => {
  const rounded = Math.round(value) || 0;
  return `${rounded > 0 ? "+" : ""}${number(rounded)}`;
};
/** "above" or "below" with the size, for a sentence: "6,432 above". */
export const aboveBelow = (value: number) =>
  `${number(Math.abs(value))} ${value >= 0 ? "above" : "below"}`;
export const chartNumber = (value: number) =>
  Math.abs(value) >= 1000
    ? `${Number((value / 1000).toFixed(1))}k`
    : number(value);
export const pct = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? "n/a"
    : `${value.toFixed(digits)}%`;
export const signedPct = (value: number, digits = 1) =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
export const shortDate = (date: string) => {
  const value = new Date(date.slice(0, 10) + "T00:00:00Z");
  return `${value.getUTCDate()} ${MONTHS[value.getUTCMonth()]}`;
};

/** "2025-07" or "2025-07-01..." to month index 0-11. */
export const monthIndex = (month: string) => Number(month.slice(5, 7)) - 1;
export const monthKey = (date: string) => date.slice(0, 7);
export const monthShort = (month: string) => MONTHS[monthIndex(month)];
export const monthLabel = (month: string) =>
  `${MONTHS[monthIndex(month)]} ${month.slice(0, 4)}`;
export const monthLong = (month: string) =>
  `${MONTH_NAMES[monthIndex(month)]} ${month.slice(0, 4)}`;
export const monthUpper = (month: string) =>
  `${MONTHS[monthIndex(month)].toUpperCase()} ${month.slice(0, 4)}`;
export function addMonths(month: string, n: number) {
  const y = Number(month.slice(0, 4)),
    m = Number(month.slice(5, 7)) - 1 + n;
  const year = y + Math.floor(m / 12),
    mm = ((m % 12) + 12) % 12;
  return `${year}-${String(mm + 1).padStart(2, "0")}`;
}
export function monthEnd(month: string) {
  const next = addMonths(month, 1);
  const d = new Date(next + "-01T00:00:00Z");
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}
export const money = (value: number) =>
  Math.abs(value) >= 1e6
    ? `A$${(value / 1e6).toFixed(1)}m`
    : `A$${number(value)}`;
