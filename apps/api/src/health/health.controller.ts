import { Controller, Get } from "@nestjs/common"
import { SkipRateLimit } from "../common/rate-limit"
import { HealthService } from "./health.service"

@Controller()
export class HealthController {
  // Injection by type: works only with decorator metadata enabled
  constructor(private readonly healthService: HealthService) {}

  // GET /health (without the /api prefix) is used by the devops healthcheck
  @SkipRateLimit()
  @Get("health")
  health() {
    return this.healthService.getStatus()
  }
}
