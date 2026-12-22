import type { LicenseInfo } from "../types";

/** Days left until the licence expiry date (UTC, same rule as the backend). */
export function daysUntilExpiry(expires: string | null | undefined): number | null {
  if (!expires) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expires.trim());
  if (!match) return null;
  const end = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59);
  if (Number.isNaN(end)) return null;
  return Math.max(0, Math.ceil((end - Date.now()) / 86400000));
}

export function prettyLicenseDate(value: string | null | undefined): string {
  if (!value) return "Lifetime";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export const EXPIRY_WARNING_DAYS = 14;

export interface ExpiryWarning {
  days: number;
  short: string;
  detail: string;
}

/** A warning when the licence expires within 14 days, else null. */
export function expiryWarning(license: LicenseInfo | null | undefined): ExpiryWarning | null {
  if (!license) return null;
  const days = daysUntilExpiry(license.expires);
  if (days === null || days > EXPIRY_WARNING_DAYS) return null;
  const date = prettyLicenseDate(license.expires);
  const short =
    days === 0
      ? "Your license expires today."
      : days === 1
        ? "Your license expires tomorrow."
        : `Your license expires in ${days} days.`;
  return {
    days,
    short,
    detail: `${short} It ends on ${date}. Contact Shaurya Sharma to renew.`,
  };
}
