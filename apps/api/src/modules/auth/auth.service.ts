import { Inject, Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common"
import { ErrorCode, ProblemCode, type UserPayload } from "@share"
import { users } from "@share/db/schema"
import { Role } from "@share/entities"
import bcrypt from "bcrypt"
import { eq } from "drizzle-orm"
import type { Request, Response } from "express"
import { APIException } from "../../common/api"
import { settingsConfig } from "../../config/settings.config"
import type { Settings } from "../../config/settings.loader"
import { DatabaseService } from "../../db/database.service"
import { AuthSessionService, type UserRecord } from "./auth-session.service"
import { AuthTokenService } from "./auth-token.service"

export interface PublicUser {
  id: string
  email: string
  role: Role
  banned: boolean
  createdAt: string
}

export interface SessionTokensResult {
  accessToken: string
  user: PublicUser
}

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  protected readonly logger = new Logger(AuthService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly tokenService: AuthTokenService,
    protected readonly sessionService: AuthSessionService,
    @Inject(settingsConfig.KEY) protected readonly settings: Settings,
  ) {}

  async signInWithPassword(
    req: Request,
    input: { email: string; password: string; rememberMe?: boolean },
  ): Promise<SessionTokensResult> {
    const normalized = input.email.trim().toLowerCase()
    const [user] = await this.database.db.select().from(users).where(eq(users.email, normalized)).limit(1)
    if (!user) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Invalid email or password")
    }
    if (user.banned) {
      throw new APIException(ErrorCode.ACCESS_DENIED, {
        code: ProblemCode.AUTH_BANNED,
        statusCode: 403,
        title: "Account suspended",
        detail: "User account is banned",
      })
    }

    const valid = await bcrypt.compare(input.password, user.passwordHash)
    if (!valid) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Invalid email or password")
    }

    await this.sessionService.establish(req, user, input.rememberMe ?? true)
    const accessToken = await this.tokenService.issueAccessToken({ id: user.id.toString(), role: user.role })

    return {
      accessToken,
      user: AuthService.toPublicUser(user),
    }
  }

  async refreshSession(req: Request, res?: Response): Promise<SessionTokensResult> {
    const user = await this.sessionService.resolveActiveUser(req, res)
    if (!user) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Session expired or invalid")
    }

    if (req.sessionID) {
      await this.sessionService.touchLastActive(req.sessionID).catch(() => undefined)
    }

    const accessToken = await this.tokenService.issueAccessToken({ id: user.id.toString(), role: user.role })
    return {
      accessToken,
      user: AuthService.toPublicUser(user),
    }
  }

  async resolveSessionUser(req: Request, res?: Response): Promise<PublicUser | null> {
    const user = await this.sessionService.resolveActiveUser(req, res)
    return user ? AuthService.toPublicUser(user) : null
  }

  async getByPayload(payload: UserPayload): Promise<PublicUser> {
    const [user] = await this.database.db
      .select()
      .from(users)
      .where(eq(users.id, BigInt(payload.id)))
      .limit(1)
    if (!user || user.banned) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "User not found or banned")
    }
    return AuthService.toPublicUser(user)
  }

  async destroySession(req: Request, res?: Response): Promise<void> {
    await this.sessionService.destroy(req, res)
  }

  verifySignature(token: string): Promise<UserPayload> {
    return this.tokenService.verifySignature(token)
  }

  async ensureInitialAdmin(): Promise<void> {
    const email = this.settings.api.user.trim().toLowerCase()
    const [existing] = await this.database.db.select().from(users).where(eq(users.role, Role.Admin)).limit(1)
    if (existing) {
      return
    }
    const passwordHash = await bcrypt.hash(this.settings.api.password, 10)
    await this.database.db
      .insert(users)
      .values({ email, passwordHash, role: Role.Admin, banned: false })
      .onConflictDoNothing({ target: users.email })
    this.logger.log(`Ensured initial admin account: ${email}`)
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.ensureInitialAdmin()
    } catch (error) {
      this.logger.warn(`Skipping initial admin bootstrap: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  static toPublicUser(user: UserRecord): PublicUser {
    return {
      id: user.id.toString(),
      email: user.email,
      role: user.role,
      banned: user.banned,
      createdAt: user.createdAt.toISOString(),
    }
  }
}
