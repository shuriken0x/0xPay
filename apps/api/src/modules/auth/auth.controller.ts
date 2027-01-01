import { Body, Controller, Get, Post, Req, Res } from "@nestjs/common"
import type { UserPayload } from "@share"
import type { Request, Response } from "express"
import { z } from "zod"
import { Auth, GetUser } from "./auth.decorator"
import { AuthService } from "./auth.service"

const signInSchema = z.object({
  email: z.string().trim().min(1),
  password: z.string().min(1),
  rememberMe: z.boolean().optional(),
})

@Controller("auth")
export class AuthController {
  constructor(protected readonly authService: AuthService) {}

  /** POST /api/auth/sign-in — establishes PostgreSQL session cookie and returns short-lived JWT + user. */
  @Post("sign-in")
  signIn(@Req() req: Request, @Body({ schema: signInSchema }) body: z.output<typeof signInSchema>) {
    return this.authService.signInWithPassword(req, body)
  }

  /** POST /api/auth/refresh-token — issues a fresh JWT access token using the httpOnly session cookie. */
  @Post("refresh-token")
  refreshToken(@Req() req: Request, @Res({ passthrough: true }) res?: Response) {
    return this.authService.refreshSession(req, res)
  }

  /** POST /api/auth/sign-out — destroys the server-side session and clears the session cookie. */
  @Post("sign-out")
  async signOut(@Req() req: Request, @Res({ passthrough: true }) res?: Response) {
    await this.authService.destroySession(req, res)
    return { ok: true }
  }

  /** GET /api/auth/me — returns the current user verified by Bearer JWT access token. */
  @Auth()
  @Get("me")
  getMe(@GetUser() payload: UserPayload) {
    return this.authService.getByPayload(payload)
  }

  /** GET /api/auth/get-me-by-session — SSR helper resolving current user from httpOnly session cookie (or null). */
  @Get("get-me-by-session")
  getMeBySession(@Req() req: Request, @Res({ passthrough: true }) res?: Response) {
    return this.authService.resolveSessionUser(req, res)
  }
}
