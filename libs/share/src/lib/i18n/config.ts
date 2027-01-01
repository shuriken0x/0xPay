/** Locales the product supports. Add one here and the compiler lists every missing translation. */
export const locales = ["ru", "en"] as const
export type Locale = (typeof locales)[number]

/** The only locale a stored text must have. Every other locale falls back to it. */
export const defaultLocale = "ru" satisfies Locale
export type DefaultLocale = typeof defaultLocale

/** Cookie storing the user's active UI locale across SSR and browser requests. */
export const LOCALE_COOKIE_NAME = "locale"

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value)
}
