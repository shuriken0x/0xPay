import type { UserPayload } from "@share"
import type { SessionData as StoredSessionData } from "@share/entities"
import type { Locale } from "@share/i18n"
import type { AuthenticatedProject } from "../modules/projects/project.types"

declare global {
  namespace Express {
    interface Request {
      /**
       * Set by AuthMiddleware:
       *  - UserPayload: a valid access token was sent;
       *  - null: no token (anonymous request).
       */
      payload?: UserPayload | null
      /** Set by ProjectGuard for Basic Auth merchant API requests. */
      project?: AuthenticatedProject
      /** Raw request body captured by express.json/urlencoded verify hook for HMAC-SHA256 verification. */
      rawBody?: Buffer
      /** Set by RequestIdMiddleware and echoed in the response headers. */
      traceId?: string
      /** Resolved request locale set by LocaleMiddleware. */
      locale?: Locale
    }

    namespace Multer {
      interface File {
        // Path relative to the media root, with "/" separators (StoredFile.path); set by StorageService
        relativePath: string
      }
    }
  }
}

export interface OidcSessionState {
  state: string
  verifier: string
  nonce: string
  redirectUri: string
  provider: string
  createdAt: number
  redirectTo?: string
  referralCode?: string
}

declare module "express-session" {
  // Fields stored in the `session` table (see Session entity)
  interface SessionData extends Partial<StoredSessionData> {
    oidc?: OidcSessionState
  }
}

export {}
