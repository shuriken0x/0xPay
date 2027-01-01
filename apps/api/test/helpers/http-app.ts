import { CacheModule } from "@nestjs/cache-manager"
import type { ModuleMetadata } from "@nestjs/common"
import type { NestExpressApplication } from "@nestjs/platform-express"
import { Test } from "@nestjs/testing"
import type { Request } from "express"
import { json, urlencoded } from "express"
import type { AddressInfo } from "node:net"
import { APIExceptionFilter, ProblemDetailsMapper } from "../../src/common/api"
import { NullJsonInterceptor, OkStatusInterceptor, RequestIdMiddleware } from "../../src/common/http"
import { ValidationPipe } from "../../src/common/validation"

const keepRawBody = (req: Request & { rawBody?: Buffer }, _res: unknown, buffer: Buffer) => {
  if (Buffer.isBuffer(buffer)) {
    req.rawBody = buffer
  }
}

/**
 * Lightweight Nest HTTP test app on a random port mirroring the controller pipeline of AppBootstrap.upgrade:
 * rawBody capture, /api prefix, nested query parsing, validation, RFC 9457 error mapping, 200 status normalization.
 */
export async function createHttpTestApp(metadata: ModuleMetadata) {
  const moduleRef = await Test.createTestingModule({
    ...metadata,
    imports: [CacheModule.register({ isGlobal: true }), ...(metadata.imports ?? [])],
  }).compile()
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    rawBody: true,
    logger: ["error"],
  })

  app.set("query parser", "extended")
  const requestId = new RequestIdMiddleware()
  app.use(requestId.use.bind(requestId))
  app.use(json({ limit: "10mb", verify: keepRawBody }))
  app.use(urlencoded({ limit: "10mb", extended: true, verify: keepRawBody }))
  app.setGlobalPrefix("api", { exclude: ["health"] })
  app.useGlobalInterceptors(new OkStatusInterceptor())
  app.useGlobalFilters(new APIExceptionFilter(new ProblemDetailsMapper()))
  app.useGlobalPipes(new ValidationPipe())
  app.useGlobalInterceptors(new NullJsonInterceptor())

  await app.listen(0, "127.0.0.1")
  const { port } = app.getHttpServer().address() as AddressInfo

  return { app, moduleRef, url: `http://127.0.0.1:${port}/api` }
}
