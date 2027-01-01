/** Name of the session cookie (express-session on the backend, loadUser on the frontend) */
export const SESSION_COOKIE_NAME = "PHPSESSID"

/** Development cookies are not isolated by port, so every project gets its own name. */
export function getSessionCookieName() {
  if (typeof process === "undefined") return SESSION_COOKIE_NAME
  const fromEnv = process.env.DEV_SESSION_COOKIE_NAME
  if (fromEnv) return fromEnv
  if (process.env.NODE_ENV === "development") {
    throw new Error("DEV_SESSION_COOKIE_NAME is not set. Start the app through `pnpm dev:stack`.")
  }
  return SESSION_COOKIE_NAME
}
