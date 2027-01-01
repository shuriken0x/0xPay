import { Injectable } from "@nestjs/common"
import { getSessionCookieName } from "@share"
import { sessions, users } from "@share/db/schema"
import { Env } from "@share/env"
import { eq, sql } from "drizzle-orm"
import type { CookieOptions, Request, Response } from "express"
import ms from "ms"
import { promisify } from "node:util"
import { getClientIp } from "request-ip"
import { DatabaseService } from "../../db/database.service"

export type UserRecord = typeof users.$inferSelect

function getSessionCookieOptions(isSecure: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: Env.isProduction() || isSecure,
    path: "/",
  }
}

/** Manages the Express + PostgreSQL session lifecycle and cookie cleanup. */
@Injectable()
export class AuthSessionService {
  constructor(protected readonly database: DatabaseService) {}

  /** Regenerates the session to prevent fixation, populates metadata, and persists it. */
  async establish(req: Request, user: UserRecord, rememberMe = true): Promise<void> {
    if (req.session && typeof req.session.regenerate === "function") {
      await promisify(req.session.regenerate).bind(req.session)()
    }

    if (!rememberMe && req.session?.cookie) {
      req.session.cookie.maxAge = ms("1d")
    }

    const ip = req.header("cf-connecting-ip") || getClientIp(req) || null
    Object.assign(req.session, {
      ip,
      country: null,
      userAgent: req.header("user-agent") || null,
      userId: user.id.toString(),
      role: user.role,
      lastActiveAt: new Date().toISOString(),
    })

    await this.save(req)
  }

  async save(req: Request): Promise<void> {
    if (req.session && typeof req.session.save === "function") {
      await promisify(req.session.save).bind(req.session)()
    }
  }

  clearCookie(res?: Response): void {
    if (!res) return
    res.clearCookie(getSessionCookieName(), getSessionCookieOptions(Boolean(res.req?.secure)))
  }

  async destroy(req: Request, res?: Response): Promise<void> {
    try {
      if (req.session && typeof req.session.destroy === "function") {
        await promisify(req.session.destroy).bind(req.session)()
      }
    } catch {
      // Ignore errors when session store is unavailable
    } finally {
      this.clearCookie(res)
    }
  }

  async touchLastActive(sessionId: string): Promise<void> {
    if (!sessionId) return
    await this.database.db
      .update(sessions)
      .set({ sess: sql`jsonb_set(${sessions.sess}::jsonb, '{lastActiveAt}', to_jsonb(now()::text))::json` })
      .where(eq(sessions.sid, sessionId))
  }

  /**
   * Resolves the active non-banned user from the request session.
   * Returns `null` without clearing cookies if no session is present; destroys stale/banned sessions.
   */
  async resolveActiveUser(req: Request, res?: Response): Promise<UserRecord | null> {
    const rawUserId = req.session?.userId
    if (!rawUserId) {
      return null
    }

    let userId: bigint
    try {
      userId = BigInt(rawUserId)
    } catch {
      await this.destroy(req, res)
      return null
    }

    const [user] = await this.database.db.select().from(users).where(eq(users.id, userId)).limit(1)
    if (!user || user.banned) {
      await this.destroy(req, res)
      return null
    }

    return user
  }
}
