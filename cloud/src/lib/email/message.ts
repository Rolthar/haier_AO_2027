/**
 * The photo email: the framed photo attached, plus the download page link. Factual only (no
 * offers, no marketing, no opt-ins), so it stays a transactional message outside the Spam Act's
 * commercial-message rules. Plain text plus simple inline-styled HTML; everything interpolated
 * into the HTML is escaped.
 */

export const PHOTO_EMAIL_SUBJECT = "Your Haier Performance Lab photo";
export const PHOTO_ATTACHMENT_FILENAME = "haier-performance-lab.jpg";

/** `28 February 2027`, in Melbourne time. Also used by the download page. */
export function formatExpiryDate(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

export function downloadUrl(downloadBaseUrl: string, token: string): string {
  return `${downloadBaseUrl.replace(/\/+$/, "")}/${token}`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function assertHttpUrl(url: string, name: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`${name} must be an http(s) URL`);
  }
}

export interface PhotoEmailInput {
  /** The download page, `<DOWNLOAD_BASE_URL>/<token>`. */
  url: string;
  expiresAt: Date;
  privacyPolicyUrl: string;
}

export interface PhotoEmail {
  subject: string;
  text: string;
  html: string;
}

/**
 * Builds the email. Throws if a URL is not http(s), so a bad download domain is caught when the
 * message is queued rather than when it is sent.
 */
export function buildPhotoEmail({ url, expiresAt, privacyPolicyUrl }: PhotoEmailInput): PhotoEmail {
  assertHttpUrl(url, "The download link");
  assertHttpUrl(privacyPolicyUrl, "PRIVACY_POLICY_URL");
  const until = formatExpiryDate(expiresAt);
  const text = [
    "Hi,",
    "",
    "Here is your photo from the Haier Performance Lab at the Australian Open. It is attached to this email.",
    "",
    `You can also download or share it from this page until ${until}:`,
    url,
    "",
    "After that date the online copy and the link are deleted.",
    "",
    'Not your photo? Open the link and choose "Not your photo?". We will delete it.',
    "",
    "Haier Australia",
    "You are receiving this email because this address was given for a photo at the Haier Performance Lab.",
    `Privacy policy: ${privacyPolicyUrl}`,
  ].join("\n");

  const e = escapeHtml;
  const p = 'style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#1a1a1a"';
  const small = 'style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#555555"';
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(PHOTO_EMAIL_SUBJECT)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<p style="margin:0 0 24px;font-size:20px;font-weight:bold;color:#005aaa">Haier Performance Lab</p>
<p ${p}>Hi,</p>
<p ${p}>Here is your photo from the Haier Performance Lab at the Australian Open. It is attached to this email.</p>
<p ${p}>You can also download or share it from this page until ${e(until)}:</p>
<p style="margin:0 0 24px"><a href="${e(url)}" style="display:inline-block;padding:12px 20px;background:#005aaa;color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px">Open your photo</a></p>
<p ${small}>Or copy this link: <a href="${e(url)}" style="color:#005aaa">${e(url)}</a></p>
<p ${p}>After that date the online copy and the link are deleted.</p>
<p ${p}>Not your photo? Open the link and choose &quot;Not your photo?&quot;. We will delete it.</p>
<hr style="border:none;border-top:1px solid #dddddd;margin:24px 0">
<p ${small}>Haier Australia</p>
<p ${small}>You are receiving this email because this address was given for a photo at the Haier Performance Lab.</p>
<p ${small}><a href="${e(privacyPolicyUrl)}" style="color:#005aaa">Privacy policy</a></p>
</div>
</body>
</html>`;
  return { subject: PHOTO_EMAIL_SUBJECT, text, html };
}

/** A plain email for the ops team (alerts): the text, and the same text as escaped HTML. */
export function buildOpsEmail(message: string): PhotoEmail {
  return {
    subject: message.length > 90 ? `${message.slice(0, 87)}...` : message,
    text: `${message}\n`,
    html: `<!doctype html><html lang="en"><body style="font-family:Arial,Helvetica,sans-serif"><p>${escapeHtml(message)}</p></body></html>`,
  };
}
