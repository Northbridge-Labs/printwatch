import { normalizeLocale, type Locale } from "@/i18n";

/**
 * Format an ISO date string using the active locale.
 * Returns the input unchanged when it cannot be parsed.
 */
export function formatDate(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}

/** Format an ISO date+time string using the active locale. */
export function formatDateTime(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/**
 * Format a numeric value (decimal cost strings or counts) using the active
 * locale's number formatting. Currency is intentionally not applied since the
 * API does not carry a currency code.
 */
export function formatNumber(value: string | number | null | undefined, locale: Locale): string {
  if (value === null || value === undefined || value === "") return "";
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return String(value);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(num);
}

/** Resolve the active locale from the i18n instance, normalized to a supported one. */
export function activeLocale(lng: string): Locale {
  return normalizeLocale(lng);
}
