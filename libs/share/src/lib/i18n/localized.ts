import { sql, type AnyColumn } from "drizzle-orm"
import { check } from "drizzle-orm/pg-core"
import { z } from "zod"
import { defaultLocale, locales, type DefaultLocale, type Locale } from "./config"

export const localeSchema = z.enum(locales)

/** Dynamic content stored in PostgreSQL `jsonb`: default locale is required, other locales are optional. */
export type Localized<T = string> = Record<DefaultLocale, T> & Partial<Record<Exclude<Locale, DefaultLocale>, T>>

export type LocalizedText = Localized<string>

export type LocalizedTextOptions = {
  max?: number
}

/**
 * Picks the translation for `locale`, falling back to `defaultLocale` when missing or blank.
 */
export function pickLocalized<T>(
  value: Localized<T> | null | undefined,
  locale: Locale = defaultLocale,
): T | undefined {
  if (!value) return undefined
  const candidate = value[locale]
  if (typeof candidate === "string") {
    if (candidate.trim().length > 0) return candidate
  } else if (candidate !== undefined && candidate !== null) {
    return candidate
  }
  return value[defaultLocale]
}

/**
 * Validates a `LocalizedText` object (`{ en: "...", ru?: "..." }`).
 * Issue messages are translation keys from `validationMessages` (`localized.required`, `localized.too_long`).
 */
export function zLocalizedText(options: LocalizedTextOptions = {}): z.ZodType<LocalizedText> {
  const { max } = options

  const requiredString = z
    .string({ error: "localized.required" })
    .trim()
    .min(1, { error: "localized.required" })
    .refine((value) => max === undefined || value.length <= max, { message: "localized.too_long" })

  const optionalString = z
    .string()
    .trim()
    .refine((value) => max === undefined || value.length <= max, { message: "localized.too_long" })
    .transform((value) => (value.length === 0 ? undefined : value))
    .optional()

  const shape: Record<string, z.ZodTypeAny> = {}
  for (const locale of locales) {
    shape[locale] = locale === defaultLocale ? requiredString : optionalString
  }

  return z.strictObject(shape).transform((raw) => {
    const cleaned: Record<string, string> = {}
    for (const locale of locales) {
      const value = raw[locale]
      if (typeof value === "string" && value.length > 0) {
        cleaned[locale] = value
      }
    }
    return cleaned as LocalizedText
  }) as unknown as z.ZodType<LocalizedText>
}

/**
 * PostgreSQL CHECK constraint ensuring a `jsonb` Localized column is an object with a non-empty `defaultLocale` entry.
 */
export function requireDefaultLocale(constraintName: string, column: AnyColumn) {
  const key = sql.raw(`'${defaultLocale}'`)
  return check(
    constraintName,
    sql`jsonb_typeof(${column}) = 'object' AND (${column} ? ${key}) AND (${column} -> ${key}) <> 'null'::jsonb AND btrim(${column} ->> ${key}) <> ''`,
  )
}
