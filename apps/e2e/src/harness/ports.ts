import net from "node:net"

/** Allocates an ephemeral free TCP port on the given host. */
export async function allocatePort(host = "127.0.0.1"): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once("error", reject)
    server.listen(0, host, () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to resolve allocated port address")))
        return
      }
      const { port } = address
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

/** Allocates `count` distinct free TCP ports on the given host. */
export async function allocatePorts(count: number, host = "127.0.0.1"): Promise<number[]> {
  const ports: number[] = []
  const seen = new Set<number>()
  while (ports.length < count) {
    const port = await allocatePort(host)
    if (!seen.has(port)) {
      seen.add(port)
      ports.push(port)
    }
  }
  return ports
}
