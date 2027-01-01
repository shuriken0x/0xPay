import type { Socket } from "socket.io"
import { describe, expect, it } from "vitest"
import { createWsClientIpResolver } from "./ws-client-ip"

function mockSocket(headers: Record<string, string | string[] | undefined>, address = "127.0.0.1"): Socket {
  return { handshake: { headers, address } } as unknown as Socket
}

describe("createWsClientIpResolver", () => {
  const resolve = createWsClientIpResolver()

  it("prefers cf-connecting-ip header over handshake address", () => {
    expect(resolve(mockSocket({ "cf-connecting-ip": "203.0.113.10" }, "10.0.0.1"))).toBe("203.0.113.10")
  })

  it("strips IPv4-mapped IPv6 prefix from handshake address", () => {
    expect(resolve(mockSocket({}, "::ffff:198.51.100.7"))).toBe("198.51.100.7")
  })

  it("normalizes IPv6 addresses to /64 prefix", () => {
    expect(resolve(mockSocket({ "cf-connecting-ip": "2001:0db8:0000:0001::42" }))).toBe("2001:db8:0:1::/64")
  })
})
