import { describe, expect, it } from "vitest"
import { assertSafeWebhookUrl, isPrivateIpAddress } from "./ssrf-guard"

describe("Webhook SSRF Guard", () => {
  it("blocks private, loopback, link-local, metadata, CGNAT, and multicast IPv4 ranges", () => {
    const blocked = [
      "0.0.0.0",
      "10.0.0.1",
      "10.255.255.254",
      "127.0.0.1",
      "127.255.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.0.1",
      "192.168.1.100",
      "100.64.0.1",
      "100.127.255.254",
      "224.0.0.1",
      "255.255.255.255",
    ]
    for (const ip of blocked) {
      expect(isPrivateIpAddress(ip), `expected ${ip} to be private`).toBe(true)
    }
  })

  it("blocks private, loopback, link-local, and IPv4-mapped private IPv6 ranges", () => {
    const blocked = ["::", "::1", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254"]
    for (const ip of blocked) {
      expect(isPrivateIpAddress(ip), `expected ${ip} to be private`).toBe(true)
    }
  })

  it("allows routable public IPv4 and IPv6 addresses", () => {
    const allowed = ["1.1.1.1", "8.8.8.8", "172.15.255.254", "172.32.0.1", "100.63.0.1", "2606:4700:4700::1111"]
    for (const ip of allowed) {
      expect(isPrivateIpAddress(ip), `expected ${ip} to be public`).toBe(false)
    }
  })

  it("rejects non-HTTP(S) protocols and cloud metadata endpoints", async () => {
    await expect(assertSafeWebhookUrl("ftp://example.com/hook")).rejects.toThrow("Unsupported webhook URL protocol")
    await expect(assertSafeWebhookUrl("file:///etc/passwd")).rejects.toThrow("Unsupported webhook URL protocol")
    await expect(assertSafeWebhookUrl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(
      "Blocked SSRF target IP address",
    )
    await expect(assertSafeWebhookUrl("http://10.0.0.5:8080/hook")).rejects.toThrow("Blocked SSRF target IP address")
  })

  it("allows localhost in test environment for local integration servers", async () => {
    const parsed = await assertSafeWebhookUrl("http://127.0.0.1:4567/webhook")
    expect(parsed.hostname).toBe("127.0.0.1")
  })
})
