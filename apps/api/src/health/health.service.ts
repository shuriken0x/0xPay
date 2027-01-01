import { Injectable } from "@nestjs/common"
import { Env } from "@share/env"

@Injectable()
export class HealthService {
  getStatus() {
    return { status: "ok", env: Env.getCurrent() }
  }
}
