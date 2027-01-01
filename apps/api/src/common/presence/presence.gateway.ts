import { Inject } from "@nestjs/common"
import { OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit } from "@nestjs/websockets"
import type { Server, Socket } from "socket.io"
import { getConnectionId } from "../ws"
import { PresenceService } from "./presence.service"

export abstract class PresenceGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @Inject(PresenceService)
  protected readonly presenceService!: PresenceService

  afterInit(server: Server) {
    this.presenceService.registerNamespace(server)
  }

  handleConnection(client: Socket) {
    this.presenceService.add(client.data.user.id, getConnectionId(client))
  }

  handleDisconnect(client: Socket) {
    const user = client.data.user
    if (user) this.presenceService.remove(user.id, getConnectionId(client))
  }
}
