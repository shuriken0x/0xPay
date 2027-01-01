import { Env } from "@share/env"
import dns from "node:dns/promises"
import net from "node:net"

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // AWS/GCP/Azure metadata & link-local
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a >= 224) return true // Multicast / reserved
  return false
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase()
  if (normalized === "::" || normalized === "::1") return true
  if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) return true
  if (normalized.startsWith("::ffff:")) {
    return isPrivateIpv4(normalized.slice(7))
  }
  return false
}

export function isPrivateIpAddress(ip: string): boolean {
  const kind = net.isIP(ip)
  if (kind === 4) return isPrivateIpv4(ip)
  if (kind === 6) return isPrivateIpv6(ip)
  return true
}

/**
 * Prevents Server-Side Request Forgery (SSRF) on merchant webhook delivery by validating
 * protocol and resolved DNS IP addresses against private/loopback/metadata CIDR ranges.
 * In test/development environments, loopback (`127.0.0.1` / `localhost`) is allowed for local test servers.
 */
export async function assertSafeWebhookUrl(rawUrl: string): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error("Invalid webhook URL")
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported webhook URL protocol: ${parsed.protocol}`)
  }

  const allowLoopback = Env.isTest() || Env.isDevelopment()
  const host = parsed.hostname.toLowerCase()

  if (allowLoopback && (host === "localhost" || host === "127.0.0.1" || host === "::1")) {
    return parsed
  }

  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw new Error(`Blocked SSRF target IP address: ${host}`)
    }
    return parsed
  }

  const records = await dns.lookup(host, { all: true })
  if (records.length === 0) {
    throw new Error(`Webhook host did not resolve: ${host}`)
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new Error(`Blocked SSRF target: ${host} resolved to private IP ${record.address}`)
    }
  }

  return parsed
}
