import { Global, Module } from "@nestjs/common"
import { AuthSessionService } from "./auth-session.service"
import { AuthTokenService } from "./auth-token.service"
import { AuthController } from "./auth.controller"
import { AuthMiddleware } from "./auth.middleware"
import { AuthService } from "./auth.service"
import { AdminGuard } from "./guards/admin.guard"
import { AuthGuard } from "./guards/auth.guard"

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthTokenService, AuthSessionService, AuthService, AuthMiddleware, AuthGuard, AdminGuard],
  exports: [AuthTokenService, AuthSessionService, AuthService, AuthMiddleware, AuthGuard, AdminGuard],
})
export class AuthModule {}
