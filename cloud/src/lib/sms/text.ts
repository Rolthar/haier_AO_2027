/**
 * The photo SMS text. It must be plain GSM-7 and fit one 160-character SMS part, so it costs one
 * message and is not split or converted to UCS-2 (which would cut the limit to 70).
 */

/** The GSM 03.38 basic character set (without the escape character). */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
/** The extension table. Each of these takes two septets. */
const GSM7_EXTENSION = new Set("\f^{}\\[~]|€");

export const SMS_SINGLE_PART_SEPTETS = 160;

export function isGsm7(text: string): boolean {
  for (const ch of text) {
    if (!GSM7_BASIC.has(ch) && !GSM7_EXTENSION.has(ch)) return false;
  }
  return true;
}

/** Length in GSM-7 septets, or null when the text is not GSM-7. */
export function gsm7Length(text: string): number | null {
  let length = 0;
  for (const ch of text) {
    if (GSM7_BASIC.has(ch)) length += 1;
    else if (GSM7_EXTENSION.has(ch)) length += 2;
    else return null;
  }
  return length;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `28 Feb`, in Melbourne time. */
export function formatSmsDate(date: Date, timeZone = "Australia/Melbourne"): string {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    day: "numeric",
    month: "numeric",
  }).formatToParts(date);
  const day = parts.find((p) => p.type === "day")?.value;
  const month = Number(parts.find((p) => p.type === "month")?.value);
  return `${day} ${MONTHS[month - 1]}`;
}

export function downloadUrl(downloadBaseUrl: string, token: string): string {
  return `${downloadBaseUrl.replace(/\/+$/, "")}/${token}`;
}

/**
 * `Haier: Your Haier Performance Lab photo is ready. Download it by 28 Feb: <url>`.
 * Throws if the result is not GSM-7 or longer than one SMS part, so a bad download domain is
 * caught before any message is queued.
 */
export function buildPhotoSms(url: string, expiresAt: Date): string {
  const body = `Haier: Your Haier Performance Lab photo is ready. Download it by ${formatSmsDate(expiresAt)}: ${url}`;
  const length = gsm7Length(body);
  if (length === null) throw new Error("SMS text is not GSM-7");
  if (length > SMS_SINGLE_PART_SEPTETS) {
    throw new Error(`SMS text is ${length} characters, over ${SMS_SINGLE_PART_SEPTETS}`);
  }
  return body;
}
