/**
 * The adult entry form: validation, the opt-in rule and building the `TennisEntry` record.
 *
 * Opt-in rule (docs/PLAN.md, "Age, consent and data policy", rule 5): anyone can play without
 * giving details, and an entry is kept only with a marketing opt-in, or a prize draw entry when
 * Haier runs one. Otherwise nothing is stored.
 */
import { type TennisEntry, TennisEntrySchema } from "@haier/shared";

export interface EntryFormValues {
  firstName: string;
  email: string;
  postcode: string;
  /** "I'm visiting from overseas": no postcode is collected. */
  overseas: boolean;
  appliance: string | null;
  marketingOptIn: boolean;
  prizeDrawEntry: boolean;
}

export const EMPTY_FORM: EntryFormValues = {
  firstName: "",
  email: "",
  postcode: "",
  overseas: false,
  appliance: null,
  marketingOptIn: false,
  prizeDrawEntry: false,
};

export type EntryField = "firstName" | "email" | "postcode";
export type EntryErrors = Partial<Record<EntryField, string>>;

/** Appliance interest chips. The values go to the cloud as the `appliance` field. */
export const APPLIANCE_OPTIONS = [
  { value: "fridge", label: "Fridge" },
  { value: "laundry", label: "Laundry" },
  { value: "dishwasher", label: "Dishwasher" },
  { value: "cooking", label: "Cooking" },
  { value: "aircon", label: "Air con" },
  { value: "just_playing", label: "Just here to play" },
] as const;

export const EMAIL_DOMAIN_CHIPS = [
  "gmail.com",
  "outlook.com",
  "hotmail.com",
  "icloud.com",
  "bigpond.com",
] as const;

export const FIRST_NAME_MAX = 40;

/** The entry schema's own email rule (both union members share it). */
const EmailSchema = TennisEntrySchema.options[0].shape.email;

export function normaliseFirstName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function normaliseEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function validateField(field: EntryField, values: EntryFormValues): string | undefined {
  switch (field) {
    case "firstName": {
      const name = normaliseFirstName(values.firstName);
      if (name.length === 0) return "Enter your first name.";
      if (name.length > FIRST_NAME_MAX) return `Use ${FIRST_NAME_MAX} characters or fewer.`;
      return undefined;
    }
    case "email": {
      const email = normaliseEmail(values.email);
      if (email.length === 0) return "Enter your email address.";
      if (!EmailSchema.safeParse(email).success)
        return "Check your email address, e.g. sam@example.com.";
      return undefined;
    }
    case "postcode": {
      if (values.overseas) return undefined;
      const postcode = values.postcode.trim();
      if (postcode.length === 0) return undefined;
      if (!/^\d{4}$/.test(postcode)) return "An Australian postcode has 4 digits.";
      return undefined;
    }
  }
}

export function validateEntryForm(values: EntryFormValues): EntryErrors {
  const errors: EntryErrors = {};
  for (const field of ["firstName", "email", "postcode"] as const) {
    const message = validateField(field, values);
    if (message) errors[field] = message;
  }
  return errors;
}

/** True when the entry may be kept: marketing opt-in, or a prize draw entry when there is one. */
export function shouldKeepEntry(values: EntryFormValues, prizeDraw: boolean): boolean {
  return values.marketingOptIn || (prizeDraw && values.prizeDrawEntry);
}

export interface BuildEntryOptions {
  id: string;
  now: Date;
  consentVersion: string;
  prizeDraw: boolean;
}

/**
 * Returns the record to queue, or null when nothing may be stored. Throws if the values are not
 * valid; call `validateEntryForm` first.
 */
export function buildEntry(
  values: EntryFormValues,
  options: BuildEntryOptions,
): TennisEntry | null {
  if (!shouldKeepEntry(values, options.prizeDraw)) return null;
  const postcode = values.overseas ? "" : values.postcode.trim();
  return TennisEntrySchema.parse({
    id: options.id,
    createdAt: options.now.toISOString(),
    adultConfirmed: true,
    firstName: normaliseFirstName(values.firstName),
    email: normaliseEmail(values.email),
    ...(postcode ? { postcode } : {}),
    ...(values.appliance ? { appliance: values.appliance } : {}),
    consentMarketing: values.marketingOptIn,
    ...(options.prizeDraw && values.prizeDrawEntry ? { prizeDrawEntry: true } : {}),
    consentVersion: options.consentVersion,
  });
}

const DOMAIN_TYPOS: Readonly<Record<string, string>> = {
  "gmial.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.com.au": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmail.co": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com",
  "outlook.co": "outlook.com",
  "iclod.com": "icloud.com",
  "icloud.co": "icloud.com",
  "bigpond.con": "bigpond.com",
  "bigpond.co": "bigpond.com",
  "yahoo.co": "yahoo.com",
};

/** "Did you mean gmail.com?" Returns the suggested domain, or null. */
export function suggestEmailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = normaliseEmail(email.slice(at + 1));
  return DOMAIN_TYPOS[domain] ?? null;
}

/** Applies a domain chip: replaces anything after the `@`, or appends `@domain`. */
export function applyEmailDomain(email: string, domain: string): string {
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  const local = at === -1 ? trimmed : trimmed.slice(0, at);
  return `${local}@${domain}`;
}
