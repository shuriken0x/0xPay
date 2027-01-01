import { describe, expect, it } from "vitest"
import { defaultLocale } from "./config"
import { pickLocalized, zLocalizedText } from "./localized"
import { matchLocale, parseAcceptLanguage, resolveLocale, resolveUserLocale } from "./negotiate-locale"

describe("i18n localized helpers", () => {
  it("picks requested locale and falls back to defaultLocale on missing or blank values", () => {
    expect(pickLocalized({ ru: "Привет", en: "Hello" }, "en")).toBe("Hello")
    expect(pickLocalized({ ru: "Привет", en: "   " }, "en")).toBe("Привет")
    expect(pickLocalized({ ru: "Привет" }, "en")).toBe("Привет")
    expect(pickLocalized(null, "en")).toBeUndefined()
  })

  it("validates LocalizedText with translation issue keys and strips blank optional locales", () => {
    const schema = zLocalizedText({ max: 10 })

    expect(schema.parse({ ru: " Привет ", en: "   " })).toEqual({ ru: "Привет" })
    expect(schema.parse({ ru: "Привет", en: "Hello" })).toEqual({ ru: "Привет", en: "Hello" })

    const missing = schema.safeParse({})
    expect(missing.success).toBe(false)
    expect(missing.error?.issues[0]?.message).toBe("localized.required")

    const tooLong = schema.safeParse({ ru: "01234567890" })
    expect(tooLong.success).toBe(false)
    expect(tooLong.error?.issues[0]?.message).toBe("localized.too_long")

    expect(schema.safeParse({ ru: "ok", de: "hallo" }).success).toBe(false)
  })
})

describe("i18n locale negotiation", () => {
  it("normalizes BCP-47 and underscore tags", () => {
    expect(matchLocale("ru-RU")).toBe("ru")
    expect(matchLocale("ru_RU")).toBe("ru")
    expect(matchLocale("EN-us")).toBe("en")
    expect(matchLocale("fr-FR")).toBeUndefined()
    expect(matchLocale("*")).toBeUndefined()
  })

  it("parses Accept-Language honoring q-weights and skipping unsupported locales", () => {
    expect(parseAcceptLanguage("de-DE,de;q=0.9,ru-RU;q=0.8,en;q=0.7")).toBe("ru")
    expect(parseAcceptLanguage("ru;q=0.5,en-US;q=0.9")).toBe("en")
    expect(parseAcceptLanguage("ru;q=0,en;q=0.2")).toBe("en")
    expect(parseAcceptLanguage("fr-FR,de-DE;q=0.9")).toBeUndefined()
  })

  it("resolves locale with deterministic priority and safe fallback", () => {
    expect(resolveLocale({ explicit: "ru", cookie: "en", acceptLanguage: "en", userLocale: "en" })).toBe("ru")
    expect(resolveLocale({ cookie: "en", acceptLanguage: "ru-RU,ru;q=0.9", userLocale: "ru" })).toBe("en")
    expect(resolveLocale({ acceptLanguage: "ru-RU,ru;q=0.9", userLocale: "en" })).toBe("ru")
    expect(resolveLocale({ userLocale: "ru" })).toBe("ru")
    expect(resolveLocale({ acceptLanguage: "fr-FR", cookie: "de", userLocale: "ja" })).toBe(defaultLocale)
    expect(resolveUserLocale("ru-RU")).toBe("ru")
    expect(resolveUserLocale("fr")).toBe(defaultLocale)
    expect(resolveUserLocale(null)).toBe(defaultLocale)
  })
})
