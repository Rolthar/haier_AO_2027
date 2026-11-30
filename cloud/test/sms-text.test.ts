import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/lib/config.ts";
import { createSmsProvider } from "../src/lib/context.ts";
import { ClickSendProvider } from "../src/lib/sms/clicksend.ts";
import {
  buildPhotoSms,
  downloadUrl,
  formatSmsDate,
  gsm7Length,
  isGsm7,
  SMS_SINGLE_PART_SEPTETS,
} from "../src/lib/sms/text.ts";

const expiry = new Date("2027-02-28T23:59:59+11:00");

describe("photo SMS text", () => {
  it("matches the agreed wording", () => {
    const body = buildPhotoSms(
      downloadUrl("https://p.haierlab.com.au/", "Ab3dE9xQAb3dE9xQ"),
      expiry,
    );
    expect(body).toBe(
      "Haier: Your Haier Performance Lab photo is ready. Download it by 28 Feb: https://p.haierlab.com.au/Ab3dE9xQAb3dE9xQ",
    );
    expect(body.startsWith("Haier:")).toBe(true);
  });

  it("is GSM-7 and fits one SMS part, even with a long domain and any date", () => {
    const url = downloadUrl("https://p.haier-performance-lab.com.au", "Z".repeat(16));
    for (let month = 0; month < 12; month += 1) {
      const body = buildPhotoSms(url, new Date(Date.UTC(2027, month, 28)));
      expect(isGsm7(body)).toBe(true);
      expect(gsm7Length(body)).toBeLessThanOrEqual(SMS_SINGLE_PART_SEPTETS);
      expect(body.length).toBeLessThan(160);
    }
  });

  it("formats the date in Melbourne time", () => {
    expect(formatSmsDate(expiry)).toBe("28 Feb");
    // 1 March 00:30 in Melbourne is still 28 Feb in UTC.
    expect(formatSmsDate(new Date("2027-02-28T13:30:00Z"))).toBe("1 Mar");
  });

  it("refuses a text over 160 characters or outside GSM-7", () => {
    expect(() => buildPhotoSms(`https://${"x".repeat(80)}.com/${"a".repeat(16)}`, expiry)).toThrow(
      /over 160/,
    );
    expect(() => buildPhotoSms("https://p.exämple.com/x", expiry)).not.toThrow(); // ä is GSM-7
    expect(() => buildPhotoSms("https://p.例え.jp/x", expiry)).toThrow(/GSM-7/);
  });

  it("counts extension characters as two", () => {
    expect(gsm7Length("abc")).toBe(3);
    expect(gsm7Length("€[]")).toBe(6);
    expect(gsm7Length("😀")).toBeNull();
    expect(isGsm7("’")).toBe(false); // a curly apostrophe would switch the SMS to UCS-2
  });
});

describe("SMS provider choice", () => {
  it("is the fake by default and in development, even when ClickSend is asked for", () => {
    expect(createSmsProvider(loadConfig({}), {}).name).toBe("fake");
    const asked = loadConfig({
      NODE_ENV: "development",
      SMS_PROVIDER: "clicksend",
      CLICKSEND_USERNAME: "u",
      CLICKSEND_API_KEY: "k",
      CLICKSEND_FROM: "+61400000000",
    });
    expect(createSmsProvider(asked, { VITEST: "1" }).name).toBe("fake");
    expect(createSmsProvider({ ...asked, nodeEnv: "production" }, { VITEST: "1" }).name).toBe(
      "fake",
    );
  });

  it("builds the ClickSend request without sending it", async () => {
    const calls: string[] = [];
    const provider = new ClickSendProvider({
      username: "user",
      apiKey: "key",
      from: "+61400000000",
      fetch: async (url) => {
        calls.push(String(url));
        return new Response(
          JSON.stringify({ data: { messages: [{ status: "SUCCESS", message_id: "m-1" }] } }),
          { status: 200 },
        );
      },
    });
    const { init } = provider.buildRequest({ to: "+61412345678", body: "hi", reference: "r" });
    expect(JSON.parse(String(init.body))).toEqual({
      messages: [
        {
          source: "haier-cloud",
          from: "+61400000000",
          to: "+61412345678",
          body: "hi",
          custom_string: "r",
        },
      ],
    });
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("user:key").toString("base64")}`,
    );
    // The stubbed fetch stands in for the network: nothing leaves the process.
    expect(await provider.send({ to: "+61412345678", body: "hi", reference: "r" })).toEqual({
      ok: true,
      providerMessageId: "m-1",
    });
    expect(calls).toHaveLength(1);
  });
});
