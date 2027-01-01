import { defaultLocale, isLocale, type Locale } from "./config"

/**
 * Normalizes a BCP-47 or underscore language tag (`ru-RU`, `ru_RU`, `en-US`, `RU`)
 * into a supported `Locale`, or returns `undefined` if unsupported.
 */
export function matchLocale(tag: string | null | undefined): Locale | undefined {
  if (!tag) return undefined
  const normalized = tag.trim().toLowerCase().replaceAll("_", "-")
  if (!normalized || normalized === "*") return undefined
  if (isLocale(normalized)) return normalized
  const primary = normalized.split("-")[0]
  return isLocale(primary) ? primary : undefined
}

/**
 * Parses an HTTP `Accept-Language` header respecting RFC 9110 `q`-weights
 * and returns the highest-priority supported `Locale`.
 */
export function parseAcceptLanguage(header: string | null | undefined): Locale | undefined {
  if (!header) return undefined

  const candidates = header
    .split(",")
    .map((part, index) => {
      const [rawTag, ...params] = part.trim().split(";")
      let weight = 1
      for (const param of params) {
        const [key, value] = param.trim().split("=")
        if (key?.toLowerCase() === "q" && value !== undefined) {
          const parsed = Number(value)
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            weight = parsed
          } else {
            weight = 0
          }
        }
      }
      return { tag: rawTag?.trim() ?? "", weight, index }
    })
    .filter((entry) => entry.tag.length > 0 && entry.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index)

  for (const candidate of candidates) {
    const matched = matchLocale(candidate.tag)
    if (matched) return matched
  }
  return undefined
}

export type ResolveLocaleSources = {
  /** Explicit locale override (e.g. URL segment `[locale]` or explicit query/payload). */
  explicit?: string | null
  /** HTTP `Accept-Language` header (actively set by the web client or browser). */
  acceptLanguage?: string | null
  /** Active UI locale stored in the browser cookie. */
  cookie?: string | null
  /** Persisted `user.languageCode` from the database. */
  userLocale?: string | null
}

/**
 * Resolves the effective locale with deterministic priority:
 * explicit (URL/override) -> cookie (user's chosen UI locale) -> Accept-Language -> user.languageCode -> defaultLocale.
 */
export function resolveLocale(sources: ResolveLocaleSources): Locale {
  return (
    matchLocale(sources.explicit) ??
    matchLocale(sources.cookie) ??
    parseAcceptLanguage(sources.acceptLanguage) ??
    matchLocale(sources.userLocale) ??
    defaultLocale
  )
}

/** Resolves a persisted user language code for background mailings/notifications. */
export function resolveUserLocale(languageCode: string | null | undefined): Locale {
  return matchLocale(languageCode) ?? defaultLocale
}
