import mime from "mime-types"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import path from "node:path"

export interface E2eProxyOptions {
  port: number
  host?: string
  apiTarget: { host: string; port: number }
  webTarget: { host: string; port: number }
  apiPrefixes?: string[]
  wsPrefixes?: string[]
  staticMounts?: Array<{ prefix: string; dir: string }>
}

export interface E2eProxyHandle {
  url: string
  close: () => Promise<void>
}

const DEFAULT_API_PREFIXES = ["/api", "/socket.io", "/health"]
const DEFAULT_WS_PREFIXES = ["/socket.io"]

function matchesPrefix(urlPath: string, prefix: string): boolean {
  const normalized = prefix.endsWith("/") && prefix.length > 1 ? prefix.slice(0, -1) : prefix
  if (normalized === "/") return true
  if (urlPath === normalized) return true
  return urlPath.startsWith(`${normalized}/`) || urlPath.startsWith(`${normalized}?`)
}

function getPathname(rawUrl: string): string {
  const qIndex = rawUrl.indexOf("?")
  return qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex)
}

function tryServeStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  staticMounts: Array<{ prefix: string; dir: string }>,
): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false
  const rawUrl = req.url ?? "/"
  const pathname = getPathname(rawUrl)

  for (const mount of staticMounts) {
    const normalizedPrefix = mount.prefix.endsWith("/") ? mount.prefix : `${mount.prefix}/`
    if (!pathname.startsWith(normalizedPrefix)) continue

    const relativeRaw = pathname.slice(normalizedPrefix.length)
    let relativeDecoded: string
    try {
      relativeDecoded = decodeURIComponent(relativeRaw)
    } catch {
      res.writeHead(400)
      res.end("Bad Request")
      return true
    }

    const baseDir = path.resolve(mount.dir)
    const filePath = path.resolve(baseDir, relativeDecoded)
    const insideBase = filePath === baseDir || filePath.startsWith(`${baseDir}${path.sep}`)
    if (!insideBase) {
      res.writeHead(403)
      res.end("Forbidden")
      return true
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404)
      res.end("Not Found")
      return true
    }

    const stat = fs.statSync(filePath)
    const contentType = mime.lookup(filePath) || "application/octet-stream"
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "Cache-Control": "no-store",
    })
    if (req.method === "HEAD") {
      res.end()
      return true
    }
    const stream = fs.createReadStream(filePath)
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500)
      res.end("Internal Server Error")
    })
    stream.pipe(res)
    return true
  }

  return false
}

function proxyHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  target: { host: string; port: number },
): void {
  const upstreamReq = http.request(
    {
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.url ?? "/",
      headers: {
        ...req.headers,
        "x-forwarded-host": req.headers.host ?? "",
        "x-forwarded-proto": "http",
      },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
      upstreamRes.pipe(res)
    },
  )

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "text/plain" })
    }
    res.end(`Bad Gateway: ${err.message}`)
  })

  req.on("aborted", () => {
    upstreamReq.destroy()
  })

  req.pipe(upstreamReq)
}

/**
 * Starts a zero-dependency reverse proxy for E2E tests supporting HTTP forwarding,
 * WebSocket upgrades, and isolated static file mounts.
 */
export async function startE2eProxy(options: E2eProxyOptions): Promise<E2eProxyHandle> {
  const host = options.host ?? "127.0.0.1"
  const apiPrefixes = options.apiPrefixes ?? DEFAULT_API_PREFIXES
  const wsPrefixes = options.wsPrefixes ?? DEFAULT_WS_PREFIXES
  const staticMounts = options.staticMounts ?? []

  const openSockets = new Set<net.Socket>()

  const server = http.createServer((req, res) => {
    if (tryServeStatic(req, res, staticMounts)) return

    const rawUrl = req.url ?? "/"
    const isApi = apiPrefixes.some((prefix) => matchesPrefix(rawUrl, prefix))
    proxyHttpRequest(req, res, isApi ? options.apiTarget : options.webTarget)
  })

  server.on("connection", (socket) => {
    openSockets.add(socket)
    socket.on("close", () => openSockets.delete(socket))
  })

  server.on("upgrade", (req, clientSocket, head) => {
    const rawUrl = req.url ?? "/"
    const target = wsPrefixes.some((prefix) => matchesPrefix(rawUrl, prefix)) ? options.apiTarget : options.webTarget

    const upstreamSocket = net.connect(target.port, target.host, () => {
      const requestLine = `${req.method ?? "GET"} ${rawUrl} HTTP/${req.httpVersion}\r\n`
      let headers = ""
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        headers += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`
      }
      upstreamSocket.write(`${requestLine}${headers}\r\n`)
      if (head && head.length > 0) {
        upstreamSocket.write(head)
      }
      clientSocket.pipe(upstreamSocket)
      upstreamSocket.pipe(clientSocket)
    })

    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy()
      if (!upstreamSocket.destroyed) upstreamSocket.destroy()
    }

    upstreamSocket.on("error", cleanup)
    clientSocket.on("error", cleanup)
    upstreamSocket.on("close", cleanup)
    clientSocket.on("close", cleanup)
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(options.port, host, () => resolve())
  })

  const url = `http://${host}:${options.port}`

  return {
    url,
    close: async () => {
      for (const socket of openSockets) {
        socket.destroy()
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}
