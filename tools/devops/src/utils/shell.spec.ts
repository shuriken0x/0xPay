import { describe, expect, it } from "vitest"
import { pgIdentifierQuote, shellSingleQuote } from "./shell"

describe("shell helpers", () => {
  describe("shellSingleQuote", () => {
    it("wraps plain values in single quotes", () => {
      expect(shellSingleQuote("/srv/app")).toBe("'/srv/app'")
      expect(shellSingleQuote("")).toBe("''")
    })

    it("escapes embedded single quotes", () => {
      expect(shellSingleQuote("a'b")).toBe("'a'\\''b'")
      expect(shellSingleQuote("'")).toBe("''\\'''")
    })

    it("leaves double quotes, dollar signs, backticks, and spaces literal inside single quotes", () => {
      expect(shellSingleQuote('hello "world" $HOME `id`')).toBe("'hello \"world\" $HOME `id`'")
    })
  })

  describe("pgIdentifierQuote", () => {
    it("wraps plain identifiers in double quotes", () => {
      expect(pgIdentifierQuote("0xpay")).toBe('"0xpay"')
      expect(pgIdentifierQuote("my_db")).toBe('"my_db"')
    })

    it("doubles embedded double quotes", () => {
      expect(pgIdentifierQuote('a"b')).toBe('"a""b"')
      expect(pgIdentifierQuote('db""name')).toBe('"db""""name"')
    })
  })
})
