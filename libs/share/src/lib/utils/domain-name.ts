import { getDomain } from "tldts"

// A punycoded DNS label: letters, digits and inner hyphens, 1..63 characters
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/
const MAX_LENGTH = 253

/**
 * Turns any user input (a host, a URL, 'www.Binance.com', 'https://app.binance.com/x')
 * into the registrable domain (eTLD+1) as stored in domains.name: lowercase, punycode,
 * no trailing dot. Returns null when the input has no registrable domain
 * (IP address, 'localhost', a bare public suffix like 'co.uk', invalid characters).
 *
 * Private suffixes are respected: 'user.github.io' stays 'user.github.io'.
 */
export function normalizeDomainName(input: string): string | null {
  const domain = getDomain(input.trim(), { allowPrivateDomains: true })
  if (!domain) {
    return null
  }

  let ascii: string
  try {
    // WHATWG URL lowercases and converts IDN to punycode; works in Node and in browsers
    ascii = new URL(`http://${domain}`).hostname.replace(/\.$/, "")
  } catch {
    return null
  }

  if (ascii.length > MAX_LENGTH || !ascii.includes(".")) {
    return null
  }
  if (!ascii.split(".").every((label) => LABEL.test(label))) {
    return null
  }

  return ascii
}
