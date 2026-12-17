import type { EmailAddress } from "../env";

/** Parse "Ada Lovelace <ada@example.com>" or "ada@example.com". */
export function parseAddress(input: string): string | EmailAddress {
  const m = input.trim().match(/^(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>$/);
  if (!m) return input.trim();
  const name = m[1]!.trim().replace(/^"(.*)"$/, "$1");
  return name ? { name, email: m[2]! } : m[2]!;
}

export const addressEmail = (input: string): string => {
  const a = parseAddress(input);
  return typeof a === "string" ? a : a.email;
};

export const domainOf = (input: string): string => addressEmail(input).split("@")[1]?.toLowerCase() ?? "";

/** Providers that run real mailboxes on country domains (outlook.dk, hotmail.co.uk, yahoo.co.in, live.fr). */
const COUNTRY_BRANDS = new Set(["outlook", "hotmail", "live", "yahoo", "ymail", "windowslive", "gmx", "web", "orange", "free"]);
/** Common slips for .com that look like a country code; never treat these as a real country domain. */
const COM_SLIPS = new Set(["co", "cm", "om", "cmo", "con", "comm", "cpm", "vom", "xom"]);

/** True for brand.<cc> / brand.co.<cc> / brand.com.<cc> of a provider that really uses country domains. */
export function isProviderCountryDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  const dot = d.indexOf(".");
  if (dot < 1) return false;
  const brand = d.slice(0, dot);
  const rest = d.slice(dot + 1);
  if (!COUNTRY_BRANDS.has(brand) || COM_SLIPS.has(rest)) return false;
  return /^[a-z]{2}$/.test(rest) || /^(co|com)\.[a-z]{2}$/.test(rest);
}
