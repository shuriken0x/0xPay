import { Inject, Injectable } from "@nestjs/common"
import type { UserPayload } from "@share"
import { decodeJwt, jwtVerify, SignJWT } from "jose"
import ms from "ms"
import { settingsConfig } from "../../config/settings.config"
import type { Settings } from "../../config/settings.loader"

/** Issues and verifies short-lived HS256 JWT access tokens. */
@Injectable()
export class AuthTokenService {
  readonly accessTokenLifetimeMs = ms("15m")

  constructor(@Inject(settingsConfig.KEY) protected readonly settings: Settings) {}

  async issueAccessToken(payload: UserPayload): Promise<string> {
    const iat = Math.floor(Date.now() / 1000)
    const exp = iat + Math.floor(this.accessTokenLifetimeMs / 1000)
    return new SignJWT({ id: payload.id, role: payload.role })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .sign(this.getSecretKey())
  }

  async verifySignature(token: string): Promise<UserPayload> {
    const { payload } = await jwtVerify(token, this.getSecretKey(), {
      algorithms: ["HS256"],
    })
    return {
      id: String(payload.id),
      role: payload.role as UserPayload["role"],
    }
  }

  private getSecretKey(): Uint8Array {
    return new TextEncoder().encode(this.settings.api.jwtPrivateKey)
  }

  static extractPayloadFromRawToken<T extends object>(token: string): T {
    return decodeJwt(token) as T
  }
}
