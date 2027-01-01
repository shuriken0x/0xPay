import type { CanActivate, ExecutionContext } from "@nestjs/common"
import type { Request } from "express"
import crypto from "node:crypto"

export const WEBHOOK_SIGNATURE_HEADER = "X-Webhook-Signature"

const HEX_SHA256_REGEX = /^[0-9a-f]{64}$/i

export function computeWebhookSignature(rawBody: Buffer | string, secret: string | Buffer): string {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex")
}

export function verifyWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  secret: string | Buffer,
): boolean {
  if (!rawBody || !signatureHeader || !HEX_SHA256_REGEX.test(signatureHeader)) {
    return false
  }

  const expectedHex = computeWebhookSignature(rawBody, secret)
  const provided = Buffer.from(signatureHeader, "hex")
  const expected = Buffer.from(expectedHex, "hex")

  if (provided.length !== expected.length) {
    return false
  }

  return crypto.timingSafeEqual(provided, expected)
}

export function createWebhookSignatureGuard(secret: string | Buffer): new () => CanActivate {
  class WebhookSignatureGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<Request>()
      return verifyWebhookSignature(req.rawBody, req.header(WEBHOOK_SIGNATURE_HEADER), secret)
    }
  }
  return WebhookSignatureGuard
}
