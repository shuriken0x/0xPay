import { describe, expect, it } from "vitest"
import { computeWebhookSignature, verifyWebhookSignature } from "./webhook-signature"
import { computeWebhookBackoffMs } from "./webhooks.service"

describe("webhook signatures and backoff", () => {
  const secret = "a".repeat(64)
  const rawBody = Buffer.from('{"id":"1","event":"invoice:paid","data":{"id":"inv-1"}}', "utf8")

  it("verifies valid HMAC-SHA256 signatures against raw body", () => {
    const signature = computeWebhookSignature(rawBody, secret)
    expect(signature).toMatch(/^[0-9a-f]{64}$/)
    expect(verifyWebhookSignature(rawBody, signature, secret)).toBe(true)
    expect(verifyWebhookSignature(rawBody, signature.toUpperCase(), secret)).toBe(true)
  })

  it("rejects missing rawBody, tampered body, wrong secret, and malformed hex cleanly", () => {
    const signature = computeWebhookSignature(rawBody, secret)
    expect(verifyWebhookSignature(undefined, signature, secret)).toBe(false)
    expect(verifyWebhookSignature(rawBody, undefined, secret)).toBe(false)
    expect(verifyWebhookSignature(rawBody, "not-hex", secret)).toBe(false)
    expect(verifyWebhookSignature(rawBody, "00", secret)).toBe(false)
    expect(verifyWebhookSignature(Buffer.from("{}"), signature, secret)).toBe(false)
    expect(verifyWebhookSignature(rawBody, signature, "b".repeat(64))).toBe(false)
  })

  it("caps exponential backoff at 10 minutes", () => {
    expect(computeWebhookBackoffMs(1)).toBe(10_000)
    expect(computeWebhookBackoffMs(2)).toBe(20_000)
    expect(computeWebhookBackoffMs(3)).toBe(40_000)
    expect(computeWebhookBackoffMs(10)).toBe(600_000)
  })
})
