import { Injectable } from "@nestjs/common"
import { ErrorCode } from "@share"
import {
  apiIdempotencyKeys,
  projects,
  users,
  type ProjectInvoiceSettings,
  type ProjectWebhookSettings,
} from "@share/db/schema"
import { and, eq } from "drizzle-orm"
import crypto from "node:crypto"
import { z } from "zod"
import { APIException } from "../../common/api"
import { DatabaseService } from "../../db/database.service"
import type { AuthenticatedProject } from "./project.types"

export type ProjectRecord = typeof projects.$inferSelect
const uuidValidator = z.uuid()

function timingSafeSecretEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length) {
    return false
  }
  return crypto.timingSafeEqual(a, b)
}

@Injectable()
export class ProjectsService {
  constructor(protected readonly database: DatabaseService) {}

  async create(params: {
    userId: bigint
    name: string
    invoice?: Partial<ProjectInvoiceSettings>
    webhook?: ProjectWebhookSettings
  }): Promise<ProjectRecord> {
    const secret = crypto.randomBytes(32).toString("hex")
    const [created] = await this.database.db
      .insert(projects)
      .values({
        userId: params.userId,
        name: params.name,
        secret,
        invoice: {
          tolerancePercent: params.invoice?.tolerancePercent ?? 1,
          minPriceInUsd: params.invoice?.minPriceInUsd ?? 1,
        },
        webhook: params.webhook ?? {},
      })
      .returning()

    return created
  }

  async findById(id: string): Promise<ProjectRecord | null> {
    const [project] = await this.database.db.select().from(projects).where(eq(projects.id, id)).limit(1)
    return project ?? null
  }

  async authenticateBasicHeader(authHeader: string | undefined): Promise<AuthenticatedProject> {
    if (!authHeader?.startsWith("Basic ")) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Provide valid project id and secret")
    }
    const decoded = Buffer.from(authHeader.slice("Basic ".length).trim(), "base64").toString("utf8")
    const sep = decoded.indexOf(":")
    const projectId = sep > 0 ? decoded.slice(0, sep) : ""
    const secret = sep > 0 ? decoded.slice(sep + 1) : ""

    if (!projectId || !secret || !uuidValidator.safeParse(projectId).success) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Provide valid project id and secret")
    }

    const [row] = await this.database.db
      .select({ project: projects, userBanned: users.banned })
      .from(projects)
      .innerJoin(users, eq(projects.userId, users.id))
      .where(eq(projects.id, projectId))
      .limit(1)

    if (!row || !timingSafeSecretEqual(secret, row.project.secret)) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Invalid project credentials")
    }

    if (row.userBanned) {
      throw new APIException(ErrorCode.ACCESS_DENIED, "User is banned")
    }

    return { ...row.project, userBanned: row.userBanned }
  }

  async updateWebhook(id: string, webhook: ProjectWebhookSettings): Promise<ProjectRecord | null> {
    const [updated] = await this.database.db
      .update(projects)
      .set({ webhook, updatedAt: new Date() })
      .where(eq(projects.id, id))
      .returning()
    return updated ?? null
  }

  /**
   * Executes an optional `Idempotency-Key` guard for merchant create endpoints.
   * When `idempotencyKey` is omitted, runs `execute()` directly (100% v1 compatible).
   */
  async runIdempotent<TResponse extends object>(params: {
    projectId: string
    scope: string
    idempotencyKey: string | undefined
    payload: unknown
    execute: () => Promise<TResponse>
  }): Promise<TResponse> {
    const key = params.idempotencyKey?.trim()
    if (!key) {
      return params.execute()
    }

    const requestHash = crypto.createHash("sha256").update(JSON.stringify(params.payload)).digest("hex")

    const [existing] = await this.database.db
      .select()
      .from(apiIdempotencyKeys)
      .where(
        and(
          eq(apiIdempotencyKeys.projectId, params.projectId),
          eq(apiIdempotencyKeys.scope, params.scope),
          eq(apiIdempotencyKeys.idempotencyKey, key),
        ),
      )
      .limit(1)

    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new APIException(ErrorCode.BUSINESS_ERROR, {
          statusCode: 409,
          detail: "Idempotency-Key was already used with a different request payload",
        })
      }
      return existing.responseBody as unknown as TResponse
    }

    const result = await params.execute()

    await this.database.db
      .insert(apiIdempotencyKeys)
      .values({
        projectId: params.projectId,
        scope: params.scope,
        idempotencyKey: key,
        requestHash,
        responseStatus: 200,
        responseBody: result as Record<string, unknown>,
      })
      .onConflictDoNothing({
        target: [apiIdempotencyKeys.projectId, apiIdempotencyKeys.scope, apiIdempotencyKeys.idempotencyKey],
      })

    return result
  }
}
