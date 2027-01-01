import type { ArgumentsHost } from "@nestjs/common"
import { ErrorCode } from "@share"
import { locales } from "@share/i18n"
import { describe, expect, it, vi } from "vitest"
import { APIException, APIExceptionFilter, getDomainProblemMessageKeys } from "../api"
import { I18nService } from "./i18n.service"

describe("I18nService and localized APIExceptionFilter", () => {
  const i18n = new I18nService()

  it("has a non-empty translation in every supported locale for every mapped domain error key", () => {
    const keys = getDomainProblemMessageKeys()
    expect(keys.length).toBeGreaterThan(0)

    for (const locale of locales) {
      for (const key of keys) {
        const normalized = key.startsWith("errors.") ? key.slice("errors.".length) : key
        expect(i18n.hasKey(locale, "errors", normalized)).toBe(true)
        expect(i18n.translateError(locale, key).trim().length).toBeGreaterThan(0)
      }
    }
  })

  it("does not HTML-escape interpolated values on the server", () => {
    const t = i18n.getFixedT("en", "errors")
    expect(t("user.emailTaken", { email: "a&b@example.com" })).toBe("Email is already in use")
    // Verify escapeValue: false directly via interpolation fallback
    expect(t("custom {{label}}", { label: "A&B" })).toBe("custom A&B")
  })

  it("translates domain errors and validation issue keys according to Accept-Language", async () => {
    const filter = new APIExceptionFilter(undefined, i18n)

    const capture = async (error: unknown, acceptLanguage?: string) => {
      const json = vi.fn()
      const type = vi.fn(() => ({ json }))
      const status = vi.fn(() => ({ type }))
      const host = {
        switchToHttp: () => ({
          getResponse: () => ({ status }),
          getRequest: () => ({
            method: "POST",
            originalUrl: "/api/user/create",
            header: (name: string) => (name.toLowerCase() === "accept-language" ? acceptLanguage : undefined),
            cookies: {},
          }),
        }),
      } as unknown as ArgumentsHost

      await filter.catch(error, host)
      return json.mock.calls[0][0] as Record<string, unknown>
    }

    const emailTakenRu = await capture(
      new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 409,
        detail: "Email is already in use",
        message: "Email is already in use",
        messageKey: "errors.user.emailTaken",
      }),
      "ru-RU,ru;q=0.9",
    )
    expect(emailTakenRu.detail).toBe("Этот email уже используется")
    expect(emailTakenRu.message).toBe("Этот email уже используется")

    const validationRu = await capture(
      new APIException(ErrorCode.VALIDATION_ERROR, [{ path: ["amount"], message: "numeric.too_small" }]),
      "ru",
    )
    expect(validationRu.detail).toBe("Ошибка валидации")
    expect(validationRu.issues).toMatchObject([{ path: ["amount"], message: "Значение слишком маленькое" }])
  })
})
