import { Injectable } from "@nestjs/common"
import type { Server, Socket } from "socket.io"

@Injectable()
export class PresenceService {
  private readonly byUser = new Map<string, Map<string, number>>()
  private readonly namespaces = new Set<Server>()

  registerNamespace(server: Server): void {
    this.namespaces.add(server)
  }

  disconnectUser(userId: string): void {
    for (const server of this.namespaces) {
      server.in(`support:user:${userId}`).disconnectSockets(true)

      const sockets = server.sockets instanceof Map ? server.sockets : server.sockets?.sockets
      if (!(sockets instanceof Map)) continue

      for (const socket of sockets.values() as Iterable<Socket>) {
        if ((socket.data as { user?: { id?: string } } | undefined)?.user?.id === userId) {
          socket.disconnect(true)
        }
      }
    }
  }

  canConnect(userId: string, connectionId: string, maxConnections: number) {
    const connections = this.byUser.get(userId)
    return !!connections?.has(connectionId) || (connections?.size ?? 0) < maxConnections
  }

  add(userId: string, connectionId: string) {
    let connections = this.byUser.get(userId)
    if (!connections) {
      connections = new Map()
      this.byUser.set(userId, connections)
    }
    connections.set(connectionId, (connections.get(connectionId) ?? 0) + 1)
  }

  remove(userId: string, connectionId: string) {
    const connections = this.byUser.get(userId)
    const count = connections?.get(connectionId)
    if (!connections || count === undefined) return

    if (count > 1) {
      connections.set(connectionId, count - 1)
      return
    }

    connections.delete(connectionId)
    if (connections.size === 0) this.byUser.delete(userId)
  }

  getConnectionCount(userId: string) {
    return this.byUser.get(userId)?.size ?? 0
  }

  getConnectionIds(userId: string) {
    return [...(this.byUser.get(userId)?.keys() ?? [])]
  }

  isOnline(userId: string): boolean {
    return this.getConnectionCount(userId) > 0
  }

  getOnlineUserIds(): string[] {
    return [...this.byUser.keys()]
  }
}
