import { describe, expect, it } from "vitest"
import { normalizeDomainName } from "./domain-name"

describe("normalizeDomainName", () => {
  it.each([
    ["binance.com", "binance.com"],
    ["www.Binance.com", "binance.com"],
    ["  BINANCE.COM.  ", "binance.com"],
    ["https://app.binance.com/path?x=1#y", "binance.com"],
    ["http://binance.com:8080", "binance.com"],
    ["shop.example.co.uk", "example.co.uk"],
    ["user.github.io", "user.github.io"],
    ["www.пример.рф", "xn--e1afmkfd.xn--p1ai"],
    ["xn--e1afmkfd.xn--p1ai", "xn--e1afmkfd.xn--p1ai"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeDomainName(input)).toBe(expected)
  })

  it.each(["", "localhost", "co.uk", "1.2.3.4", "[::1]", "exa mple.com", "bad_host.com", "-bad.com"])(
    "rejects %j",
    (input) => {
      expect(normalizeDomainName(input)).toBeNull()
    },
  )
})
