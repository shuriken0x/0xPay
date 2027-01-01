import type { Locale } from "../config"
import en from "./en"
import ru from "./ru"

type Shape<T> = { [K in keyof T]: T[K] extends string ? string : Shape<T[K]> }

/** Same keys in every locale, any text. A missing key does not compile. */
export type ValidationMessages = Shape<typeof en>

/** `Record<Locale, ...>`: a new locale in the config does not compile until it has a file here. */
export const validationMessages = { en, ru } satisfies Record<Locale, ValidationMessages>
