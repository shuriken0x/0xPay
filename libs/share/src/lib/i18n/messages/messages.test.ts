import { describe, expect, it } from "vitest"

import { gt, lte, maxScale, zNumeric } from "../../numeric/numeric.schema"
import { zLocalizedText } from "../localized"
import { validationMessages } from "./index"

const flatten = (value: object, prefix = ""): string[] =>
  Object.entries(value).flatMap(([key, child]) =>
    typeof child === "string" ? [`${prefix}${key}`] : flatten(child, `${prefix}${key}.`),
  )

const messagesOf = (
  schema: { safeParse: (value: unknown) => { error?: { issues: { message: string }[] } } },
  inputs: unknown[],
) => inputs.flatMap((input) => schema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [])

describe("validation messages", () => {
  const produced = new Set([
    ...messagesOf(zNumeric().check(gt("1"), lte("5"), maxScale(2)), ["", "abc", "0", "9", "1.234", "9".repeat(101)]),
    ...messagesOf(zLocalizedText({ max: 3 }), [{}, { en: "abcd" }]),
  ])
  const declared = flatten(validationMessages.en)

  it("has a key for every issue the shared schemas can produce, and no unused key", () => {
    expect([...produced].sort()).toEqual([...declared].sort())
  })

  it("has the same keys in every locale", () => {
    for (const messages of Object.values(validationMessages))
      expect(flatten(messages).sort()).toEqual([...declared].sort())
  })
})
