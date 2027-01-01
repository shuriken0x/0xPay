import { ArgumentsHost, Catch, HttpException, Logger } from "@nestjs/common"
import { ErrorCode, ProblemCode } from "@share"
import { ErrorService } from "@share/errors"
import { LOCALE_COOKIE_NAME, resolveLocale } from "@share/i18n"
import type { Request, Response } from "express"
import { get } from "lodash-es"
import { ZodError } from "zod"
import { I18nService } from "../i18n"
import { captureApiException } from "../sentry"
import { APIException } from "./api.exception"
import { CRUDExceptions } from "./crud.exceptions"
import { ProblemDetailsMapper } from "./problem-details.mapper"

/** Normalize all HTTP failures, localize messages at the transport boundary, and hide implementation details. */
@Catch()
export class APIExceptionFilter {
  protected readonly logger = new Logger(APIExceptionFilter.name)
  protected readonly mapper: ProblemDetailsMapper
  protected readonly i18n: I18nService

  constructor(mapper = new ProblemDetailsMapper(), i18n = I18nService.getDefault()) {
    this.mapper = mapper
    this.i18n = i18n
  }

  async catch(error: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp()
    const response = ctx.getResponse<Response>()
    const request = ctx.getRequest<Request>()
    const mapped = this.toAPIException(error)
    const locale =
      request.locale ??
      resolveLocale({
        acceptLanguage: typeof request.header === "function" ? request.header("accept-language") : undefined,
        cookie: typeof request.cookies?.[LOCALE_COOKIE_NAME] === "string" ? request.cookies[LOCALE_COOKIE_NAME] : null,
      })
    const problem = this.localizeProblem(mapped, mapped.toProblemDetails(request), locale)

    if (!response.headersSent && !response.writableEnded) {
      response.status(problem.status).type("application/problem+json").json(removeUndefined(problem))
    }

    if (problem.status >= 500) {
      captureApiException(error, {
        component: "http",
        traceId: request.traceId,
        userId: get(request, "payload.id") as string | undefined,
        method: request.method,
        path: request.originalUrl,
        status: problem.status,
        problemCode: problem.code,
      })
      this.logger.error({
        message: `Unhandled response ${request.method} ${request.originalUrl} ${problem.status}`,
        method: request.method,
        path: request.originalUrl,
        status: problem.status,
        traceId: request.traceId,
        userId: get(request, "payload.id"),
        error: ErrorService.serialize(error, { stack: true, includeCauseStack: true }),
      })
    }
  }

  protected localizeProblem(
    exception: APIException,
    problem: ReturnType<APIException["toProblemDetails"]>,
    locale: ReturnType<typeof resolveLocale>,
  ) {
    const localized = { ...problem }

    if (exception.messageKey) {
      const translated = this.i18n.translateError(locale, exception.messageKey, exception.messageArgs, localized.detail)
      localized.detail = translated
      if (typeof localized.message === "string" || localized.message === undefined) {
        localized.message = translated
      }
    } else if (
      localized.code === ProblemCode.VALIDATION_FAILED &&
      (!localized.detail || localized.detail === "Validation failed")
    ) {
      localized.detail = this.i18n.translateError(
        locale,
        "errors.common.validationFailed",
        undefined,
        "Validation failed",
      )
    } else if (localized.status >= 500 && localized.detail === "Server error") {
      const translated = this.i18n.translateError(locale, "errors.common.internal", undefined, localized.detail)
      localized.detail = translated
      if (localized.message === "Server error") {
        localized.message = translated
      }
    }

    if (localized.issues?.length) {
      localized.issues = localized.issues.map((issue) => ({
        ...issue,
        message: issue.message ? this.i18n.translateValidationIssue(locale, issue.message) : issue.message,
      }))
      if (Array.isArray(localized.message)) {
        localized.message = localized.message.map((entry) =>
          typeof entry === "object" && entry !== null && "message" in entry && typeof entry.message === "string"
            ? { ...entry, message: this.i18n.translateValidationIssue(locale, entry.message) }
            : entry,
        )
      }
    }

    return localized
  }

  protected toAPIException(error: unknown): APIException {
    if (error instanceof APIException) {
      return error
    }

    const domainError = this.mapper.map(error)
    if (domainError) {
      return domainError
    }

    if (error instanceof ZodError) {
      return new APIException(ErrorCode.VALIDATION_ERROR, {
        code: ProblemCode.VALIDATION_FAILED,
        statusCode: 422,
        detail: "Validation failed",
        message: error.issues,
        issues: error.issues.map((issue) => ({
          path: issue.path,
          code: issue.code,
          message: issue.message,
        })),
      })
    }

    if (error instanceof CRUDExceptions.RetrieveFailed) {
      return new APIException(ErrorCode.INTERNAL_SERVER_ERROR, {
        code: "CRUD_RETRIEVE_FAILED",
        statusCode: 500,
        detail: "Unable to retrieve resource",
        message: "Unable to retrieve resource",
      })
    }

    if (error instanceof CRUDExceptions.UpdateFailed) {
      return new APIException(ErrorCode.INTERNAL_SERVER_ERROR, {
        code: "CRUD_UPDATE_FAILED",
        statusCode: 500,
        detail: "Unable to update resource",
        message: "Unable to update resource",
      })
    }

    if (error instanceof CRUDExceptions.DeleteFailed) {
      return new APIException(ErrorCode.INTERNAL_SERVER_ERROR, {
        code: "CRUD_DELETE_FAILED",
        statusCode: 500,
        detail: "Unable to delete resource",
        message: "Unable to delete resource",
      })
    }

    if (error instanceof HttpException) {
      return this.fromHttpException(error)
    }

    return new APIException(ErrorCode.INTERNAL_SERVER_ERROR, {
      code: ProblemCode.INTERNAL_SERVER_ERROR,
      statusCode: 500,
      detail: "Server error",
      message: "Server error",
      cause: error instanceof Error ? error : undefined,
    })
  }

  protected fromHttpException(error: HttpException): APIException {
    const statusCode = error.getStatus()
    const response = error.getResponse()
    const message =
      typeof response === "object" && response !== null ? (response as { message?: unknown }).message : response
    const errorCode = errorCodeForStatus(statusCode)

    return new APIException(errorCode, {
      code: problemCodeForStatus(statusCode),
      statusCode,
      title: titleForStatus(statusCode),
      detail: typeof message === "string" ? message : undefined,
      message: typeof message === "string" || typeof message === "object" ? (message as string | object) : undefined,
      cause: error,
    })
  }
}

function errorCodeForStatus(status: number): ErrorCode {
  if (status === 401) return ErrorCode.UNAUTHORIZED
  if (status === 403) return ErrorCode.ACCESS_DENIED
  if (status === 422) return ErrorCode.VALIDATION_ERROR
  if (status === 429) return ErrorCode.RATE_LIMITED
  if (status >= 500) return ErrorCode.INTERNAL_SERVER_ERROR
  return ErrorCode.BUSINESS_ERROR
}

function problemCodeForStatus(status: number): string {
  if (status === 401) return ProblemCode.UNAUTHORIZED
  if (status === 403) return ProblemCode.ACCESS_DENIED
  if (status === 422) return ProblemCode.VALIDATION_FAILED
  if (status === 429) return ProblemCode.RATE_LIMITED
  if (status >= 500) return ProblemCode.INTERNAL_SERVER_ERROR
  return "HTTP_ERROR"
}

function titleForStatus(status: number): string {
  if (status === 401) return "Unauthorized"
  if (status === 403) return "Forbidden"
  if (status === 404) return "Not Found"
  if (status === 409) return "Conflict"
  if (status === 422) return "Validation Failed"
  if (status === 429) return "Too Many Requests"
  if (status >= 500) return "Internal Server Error"
  return "Bad Request"
}

function removeUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}
