import { afterEach, describe, expect, it } from "vitest";
import { expectedTwilioSignature } from "@wos/core";
import { POST } from "../src/app/api/receptionist/inbound/route";

const TOKEN = "test_auth_token_123";

function signed(body: Record<string, string>, bad = false): Request {
  const url = "https://app.example.test/api/receptionist/inbound";
  const params = new URLSearchParams(body);
  const signature = bad ? "not-a-signature" : expectedTwilioSignature(TOKEN, url, body);
  return new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature }, body: params });
}

afterEach(() => {
  delete process.env.WOS_FLAG_AI_RECEPTIONIST;
  delete process.env.TWILIO_AUTH_TOKEN;
});

describe("receptionist inbound webhook", () => {
  it("is off until the flag is set", async () => {
    const res = await POST(signed({ From: "+15555550123", Body: "hello", MessageSid: "SM1" }));
    expect(res.status).toBe(404);
  });

  it("refuses a valid signature in sandbox and does not return TwiML", async () => {
    process.env.WOS_FLAG_AI_RECEPTIONIST = "1";
    process.env.TWILIO_AUTH_TOKEN = TOKEN;
    const res = await POST(signed({ From: "+15555550123", Body: "hello", MessageSid: "SM1" }));
    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string; delivered: boolean; signatureValid: boolean };
    expect(json).toEqual({ error: "sandbox_mode", delivered: false, signatureValid: true });
    expect(res.headers.get("content-type")).toMatch(/json/);
  });
});
