import type { Socket } from "socket.io"

/** One browser connection is shared by all multiplexed namespace sockets. */
export function getConnectionId(socket: Socket) {
  return (socket as unknown as { conn: { id: string } }).conn.id
}
