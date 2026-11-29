/**
 * Mobile number helpers for the photo flow. Australia is the default country; a number typed
 * with a `+` country code is parsed as that country.
 */
import { type CountryCode, parsePhoneNumberFromString } from "libphonenumber-js/max";

export type { CountryCode };

export const DEFAULT_COUNTRY: CountryCode = "AU";

export type PhoneRejection = "empty" | "invalid" | "not_mobile";

/**
 * libphonenumber files some +44 mobile ranges under the Crown Dependencies (Guernsey, Jersey,
 * Isle of Man). They share the UK numbering plan, so they are reported as GB.
 */
const UK_PLAN_COUNTRIES: ReadonlySet<CountryCode> = new Set(["GG", "JE", "IM"]);

export type PhoneParse =
  | { ok: true; e164: string; country: CountryCode | undefined }
  | { ok: false; reason: PhoneRejection };

/**
 * Parses a typed number and requires it to be a valid mobile (`MOBILE`, or `FIXED_LINE_OR_MOBILE`
 * where the numbering plan cannot tell them apart, as in the US). Returns it in E.164 form.
 * Input containing letters is refused before parsing, so "0412 345 678 ext 9" or a mistyped
 * "O412…" is never silently reinterpreted.
 */
export function parsePhone(
  input: string,
  defaultCountry: CountryCode = DEFAULT_COUNTRY,
): PhoneParse {
  if (input.trim().length === 0) return { ok: false, reason: "empty" };
  if (/\p{L}/u.test(input)) return { ok: false, reason: "invalid" };
  const phone = parsePhoneNumberFromString(input, defaultCountry);
  if (!phone?.isValid()) return { ok: false, reason: "invalid" };
  const type = phone.getType();
  if (type !== "MOBILE" && type !== "FIXED_LINE_OR_MOBILE")
    return { ok: false, reason: "not_mobile" };
  const country = phone.country && UK_PLAN_COUNTRIES.has(phone.country) ? "GB" : phone.country;
  return { ok: true, e164: phone.number, country };
}

/** Formats an E.164 number for reading back to the guest, e.g. `+61 412 345 678`. */
export function formatPhone(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}

/**
 * Masks a number for staff screens, keeping the country code, the first digit and the last three:
 * `+61412345678` becomes `+61 4•• ••• 678`.
 */
export function maskPhone(e164: string): string {
  const phone = parsePhoneNumberFromString(e164);
  if (!phone) return maskDigits(e164, 0);
  const prefix = `+${phone.countryCallingCode} `;
  const formatted = phone.formatInternational();
  const national = formatted.startsWith(prefix)
    ? formatted.slice(prefix.length)
    : phone.nationalNumber;
  return prefix + maskDigits(national, 1);
}

/** Replaces every digit with `•` except the first `keepStart` and the last three. */
function maskDigits(text: string, keepStart: number): string {
  const total = text.replace(/\D/g, "").length;
  let seen = 0;
  return text.replace(/\d/g, (digit) => {
    seen += 1;
    return seen <= keepStart || seen > total - 3 ? digit : "•";
  });
}
