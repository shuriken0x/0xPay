import type { Locale } from "@share/i18n"
import enErrors from "./en/errors.json"
import ruErrors from "./ru/errors.json"

type Shape<T> = { [K in keyof T]: T[K] extends string ? string : Shape<T[K]> }

export type ApiErrorMessages = Shape<typeof enErrors>

/** Compile-time check: adding a locale in `@share/i18n` requires adding its errors dictionary here. */
export const apiErrorMessages = {
  en: enErrors,
  ru: ruErrors,
} satisfies Record<Locale, ApiErrorMessages>
