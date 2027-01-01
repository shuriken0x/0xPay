import { isIP } from "node:net"
import type { Socket } from "socket.io"

export interface WsClientIpOptions {
  /**
   * Header where the reverse proxy passes the real client IP. Defaults to `cf-connecting-ip` (Cloudflare).
   * The header is trusted because the reverse proxy sets it.
   */
  header?: string
}

/**
 * Returns a function that resolves the client IP for rate-limit keys: IP from the configured header,
 * falling back to the socket handshake address.
 * IPv6 addresses are normalized to their /64 prefix.
 */
export function createWsClientIpResolver(options: WsClientIpOptions = {}): (client: Socket) => string {
  const header = (options.header ?? "cf-connecting-ip").toLowerCase()

  return (client) => {
    const raw = client.handshake?.headers?.[header]
    const fromHeader = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim()
    const ip = fromHeader && isIP(fromHeader) ? fromHeader : (client.handshake?.address ?? "")
    return toKeyForm(stripIpv4Mapped(ip) || "unknown")
  }
}

/** `::ffff:1.2.3.4` -> `1.2.3.4` */
function stripIpv4Mapped(ip: string): string {
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip) ? ip.slice(7) : ip
}

function toKeyForm(ip: string): string {
  return isIP(ip) === 6 ? ipv6Prefix64(ip) : ip
}

function ipv6Prefix64(ip: string): string {
  const addr = ip.split("%")[0].toLowerCase()
  const [head, tail = ""] = addr.split("::")
  const headGroups = head ? head.split(":") : []
  const tailGroups = tail ? tail.split(":") : []
  const fill = addr.includes("::")
    ? new Array<string>(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill("0")
    : []
  const groups = [...headGroups, ...fill, ...tailGroups]
  return (
    groups
      .slice(0, 4)
      .map((g) => g.replace(/^0+(?=.)/, ""))
      .join(":") + "::/64"
  )
}
