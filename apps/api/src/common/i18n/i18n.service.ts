import { Injectable } from "@nestjs/common"
import { defaultLocale, locales, validationMessages, type Locale } from "@share/i18n"
import i18next, { type i18n as I18nInstance } from "i18next"
import { apiErrorMessages } from "../../locales"

export type ApiI18nNamespace = "errors" | "validation"

function buildResources() {
  const resources: Record<string, Record<ApiI18nNamespace, Record<string, unknown>>> = {}
  for (const locale of locales) {
    resources[locale] = {
      errors: apiErrorMessages[locale],
      validation: validationMessages[locale],
    }
  }
  return resources
}

@Injectable()
export class I18nService {
  private static defaultInstance?: I18nService
  private readonly instance: I18nInstance

  constructor() {
    this.instance = i18next.createInstance()
    // Synchronous init: all resources are statically bundled, no filesystem I/O needed.
    void this.instance.init({
      lng: defaultLocale,
      fallbackLng: defaultLocale,
      supportedLngs: [...locales],
      defaultNS: "errors",
      ns: ["errors", "validation"],
      interpolation: {
        // Server responses go to JSON/toasts/emails, not raw HTML.
        escapeValue: false,
      },
      resources: buildResources(),
    })
  }

  /**
   * Returns a request- or recipient-scoped translator without mutating process-wide i18next state.
   */
  getFixedT(locale: Locale = defaultLocale, ns: ApiI18nNamespace = "errors") {
    return this.instance.getFixedT(locale, ns)
  }

  hasKey(locale: Locale, ns: ApiI18nNamespace, key: string): boolean {
    return this.instance.exists(key, { lng: locale, ns, fallbackLng: false })
  }

  translateError(locale: Locale, messageKey: string, args?: Record<string, unknown>, fallback?: string): string {
    const normalizedKey = messageKey.startsWith("errors.") ? messageKey.slice("errors.".length) : messageKey
    if (!this.instance.exists(normalizedKey, { lng: locale, ns: "errors" })) {
      return fallback ?? normalizedKey
    }
    const t = this.getFixedT(locale, "errors")
    return String(t(normalizedKey, args ?? {}))
  }

  translateValidationIssue(locale: Locale, message: string): string {
    if (!this.instance.exists(message, { lng: locale, ns: "validation" })) {
      return message
    }
    const t = this.getFixedT(locale, "validation")
    return String(t(message))
  }

  public static getDefault(): I18nService {
    if (!this.defaultInstance) {
      this.defaultInstance = new I18nService()
    }
    return this.defaultInstance
  }
}
