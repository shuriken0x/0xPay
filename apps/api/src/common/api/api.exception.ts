import { HttpException, HttpStatus } from "@nestjs/common"
import { ErrorCode } from "@share"

export type APIExceptionMessage = string | object

/** Field-level validation information exposed as an RFC 9457 extension. */
export type ProblemIssue = {
  path: PropertyKey[]
  code: string
  message?: string
}

export type ProblemDetails = {
  /** RFC 9457 problem type URI. */
  type: string
  title: string
  status: number
  detail?: string
  instance?: string
  /** Stable application-specific machine-readable code. */
  code: string
  traceId?: string
  issues?: ProblemIssue[]

  /** Deprecated compatibility fields used by existing clients. */
  statusCode: number
  errorCode: ErrorCode
  message?: APIExceptionMessage
}

/** Legacy response shape retained for callers that import the old contract. */
export type APIExceptionResponse = Pick<ProblemDetails, "statusCode" | "errorCode" | "message">

export type APIExceptionOptions = {
  code?: string
  type?: string
  title?: string
  detail?: string
  message?: APIExceptionMessage
  /** Stable translation key resolved by the transport layer. */
  messageKey?: string
  /** Safe interpolation values for the message key. */
  messageArgs?: Record<string, unknown>
  issues?: ProblemIssue[]
  cause?: Error
  statusCode?: number
}

/**
 * Transport exception used by guards, pipes, and controllers.
 *
 * Domain services should throw errors from `@share/errors`. The global
 * APIExceptionFilter converts those errors into this transport representation.
 */
export class APIException extends HttpException {
  readonly problemCode: string
  readonly problemType: string
  readonly problemTitle: string
  readonly problemDetail?: string
  readonly messageKey?: string
  readonly messageArgs?: Record<string, unknown>
  readonly issues?: ProblemIssue[]
  readonly legacyMessage?: APIExceptionMessage
  readonly legacyErrorCode: ErrorCode

  /**
   * The legacy positional form remains supported while new code can provide
   * a stable problem code, status, detail, and future translation key.
   */
  constructor(errorCode: ErrorCode, messageOrOptions?: APIExceptionMessage | APIExceptionOptions, cause?: Error) {
    const options = isAPIExceptionOptions(messageOrOptions) ? messageOrOptions : { message: messageOrOptions, cause }
    const statusCode = options.statusCode ?? statusForErrorCode(errorCode)
    const problemCode = options.code ?? problemCodeForErrorCode(errorCode)
    const detail = options.detail ?? (typeof options.message === "string" ? options.message : undefined)

    super(
      {
        statusCode,
        errorCode,
        message: options.message,
      },
      statusCode,
      { cause: options.cause },
    )

    this.problemCode = problemCode
    this.problemType = options.type ?? `urn:0xpay:problem:${problemCode.toLowerCase()}`
    this.problemTitle = options.title ?? titleForErrorCode(errorCode)
    this.problemDetail = detail
    this.messageKey = options.messageKey
    this.messageArgs = options.messageArgs
    this.issues = options.issues ?? validationIssuesFromMessage(errorCode, options.message)
    this.legacyMessage = options.message
    this.legacyErrorCode = errorCode
  }

  /** Build the public problem document for one HTTP request. */
  toProblemDetails(request: { traceId?: string; originalUrl?: string }): ProblemDetails {
    return {
      type: this.problemType,
      title: this.problemTitle,
      status: this.getStatus(),
      detail: this.problemDetail,
      instance: request.originalUrl,
      code: this.problemCode,
      traceId: request.traceId,
      issues: this.issues,
      statusCode: this.getStatus(),
      errorCode: this.legacyErrorCode,
      message: this.legacyMessage,
    }
  }
}

function isAPIExceptionOptions(
  value: APIExceptionMessage | APIExceptionOptions | undefined,
): value is APIExceptionOptions {
  return (
    typeof value === "object" &&
    value !== null &&
    ("code" in value ||
      "type" in value ||
      "title" in value ||
      "detail" in value ||
      "messageKey" in value ||
      "messageArgs" in value ||
      "issues" in value ||
      "statusCode" in value ||
      "cause" in value)
  )
}

function statusForErrorCode(errorCode: ErrorCode): number {
  switch (errorCode) {
    case ErrorCode.UNAUTHORIZED:
      return HttpStatus.UNAUTHORIZED
    case ErrorCode.ACCESS_DENIED:
      return HttpStatus.FORBIDDEN
    case ErrorCode.RATE_LIMITED:
      return HttpStatus.TOO_MANY_REQUESTS
    case ErrorCode.VALIDATION_ERROR:
      return HttpStatus.UNPROCESSABLE_ENTITY
    case ErrorCode.INTERNAL_SERVER_ERROR:
      return HttpStatus.INTERNAL_SERVER_ERROR
    case ErrorCode.BUSINESS_ERROR:
    case ErrorCode.CANNOT_ERROR:
    default:
      return HttpStatus.BAD_REQUEST
  }
}

function problemCodeForErrorCode(errorCode: ErrorCode): string {
  switch (errorCode) {
    case ErrorCode.UNAUTHORIZED:
      return "UNAUTHORIZED"
    case ErrorCode.ACCESS_DENIED:
      return "ACCESS_DENIED"
    case ErrorCode.RATE_LIMITED:
      return "RATE_LIMITED"
    case ErrorCode.VALIDATION_ERROR:
      return "VALIDATION_FAILED"
    case ErrorCode.INTERNAL_SERVER_ERROR:
      return "INTERNAL_SERVER_ERROR"
    case ErrorCode.BUSINESS_ERROR:
    case ErrorCode.CANNOT_ERROR:
    default:
      return "API_ERROR"
  }
}

function titleForErrorCode(errorCode: ErrorCode): string {
  switch (errorCode) {
    case ErrorCode.UNAUTHORIZED:
      return "Unauthorized"
    case ErrorCode.ACCESS_DENIED:
      return "Forbidden"
    case ErrorCode.RATE_LIMITED:
      return "Too Many Requests"
    case ErrorCode.VALIDATION_ERROR:
      return "Validation Failed"
    case ErrorCode.INTERNAL_SERVER_ERROR:
      return "Internal Server Error"
    case ErrorCode.BUSINESS_ERROR:
    case ErrorCode.CANNOT_ERROR:
    default:
      return "Bad Request"
  }
}

function validationIssuesFromMessage(
  errorCode: ErrorCode,
  message: APIExceptionMessage | undefined,
): ProblemIssue[] | undefined {
  if (errorCode !== ErrorCode.VALIDATION_ERROR || !Array.isArray(message)) {
    return undefined
  }

  return message.map((issue) => {
    if (typeof issue === "object" && issue !== null && "path" in issue && "message" in issue) {
      return {
        path: Array.isArray(issue.path) ? issue.path : [],
        code: "invalid",
        message: typeof issue.message === "string" ? issue.message : undefined,
      }
    }

    return { path: [], code: "invalid" }
  })
}
