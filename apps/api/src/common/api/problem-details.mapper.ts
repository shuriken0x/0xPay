import { ErrorCode, ProblemCode } from "@share"
import type { BaseError } from "@share/errors"
import { APIException } from "./api.exception"

type DomainError = BaseError<Record<string, unknown> | undefined>

type DomainProblemMapping = {
  errorCode: ErrorCode
  code: ProblemCode
  statusCode: number
  title: string
  messageKey: string
  fallbackDetail: string
}

// Keep this table at the transport boundary. Domain errors remain unaware of
// HTTP status codes and translation systems.
const mappings: Record<string, DomainProblemMapping> = {
  AuthBanned: {
    errorCode: ErrorCode.ACCESS_DENIED,
    code: ProblemCode.AUTH_BANNED,
    statusCode: 403,
    title: "Forbidden",
    messageKey: "errors.auth.banned",
    fallbackDetail: "You are banned",
  },
  AuthInvalidPassword: {
    errorCode: ErrorCode.UNAUTHORIZED,
    code: ProblemCode.AUTH_INVALID_CREDENTIALS,
    statusCode: 401,
    title: "Unauthorized",
    messageKey: "errors.auth.invalidCredentials",
    fallbackDetail: "Invalid credentials",
  },
  AuthNotFound: {
    errorCode: ErrorCode.UNAUTHORIZED,
    code: ProblemCode.AUTH_INVALID_CREDENTIALS,
    statusCode: 401,
    title: "Unauthorized",
    messageKey: "errors.auth.invalidCredentials",
    fallbackDetail: "Invalid credentials",
  },
  AuthSessionNotFound: {
    errorCode: ErrorCode.UNAUTHORIZED,
    code: ProblemCode.UNAUTHORIZED,
    statusCode: 401,
    title: "Unauthorized",
    messageKey: "errors.auth.sessionNotExists",
    fallbackDetail: "Session does not exist",
  },
  AuthMfaSessionExpired: {
    errorCode: ErrorCode.ACCESS_DENIED,
    code: ProblemCode.AUTH_MFA_SESSION_EXPIRED,
    statusCode: 403,
    title: "Forbidden",
    messageKey: "errors.auth.mfaSessionExpired",
    fallbackDetail: "Your verification session has expired. Please sign in again.",
  },
  AuthInvalidTwoFactorCode: {
    errorCode: ErrorCode.BUSINESS_ERROR,
    code: ProblemCode.AUTH_INVALID_TWO_FACTOR_CODE,
    statusCode: 400,
    title: "Bad Request",
    messageKey: "errors.auth.invalidTwoFactorCode",
    fallbackDetail: "Invalid 2FA code. Please try again.",
  },
  UserNotFound: {
    errorCode: ErrorCode.BUSINESS_ERROR,
    code: ProblemCode.USER_NOT_FOUND,
    statusCode: 404,
    title: "Not Found",
    messageKey: "errors.user.notFound",
    fallbackDetail: "User not found",
  },
  UserEmailTaken: {
    errorCode: ErrorCode.BUSINESS_ERROR,
    code: ProblemCode.USER_EMAIL_TAKEN,
    statusCode: 409,
    title: "Conflict",
    messageKey: "errors.user.emailTaken",
    fallbackDetail: "Email is already in use",
  },
  UserSelfLockout: {
    errorCode: ErrorCode.BUSINESS_ERROR,
    code: ProblemCode.USER_SELF_LOCKOUT,
    statusCode: 409,
    title: "Conflict",
    messageKey: "errors.user.selfLockout",
    fallbackDetail: "You cannot change your own role or ban yourself",
  },
  UserInvalidInitialAdmin: {
    errorCode: ErrorCode.INTERNAL_SERVER_ERROR,
    code: ProblemCode.USER_INVALID_INITIAL_ADMIN,
    statusCode: 500,
    title: "Internal Server Error",
    messageKey: "errors.user.invalidInitialAdmin",
    fallbackDetail: "Server error",
  },
  UserCredentialsAlreadySet: {
    errorCode: ErrorCode.BUSINESS_ERROR,
    code: ProblemCode.USER_CREDENTIALS_ALREADY_SET,
    statusCode: 409,
    title: "Conflict",
    messageKey: "errors.user.credentialsAlreadySet",
    fallbackDetail: "Email and password are already set for this account",
  },
}

export function getDomainProblemMessageKeys(): string[] {
  return [...new Set(Object.values(mappings).map((entry) => entry.messageKey))]
}

export class ProblemDetailsMapper {
  /** Convert a known domain error into the public HTTP problem contract. */
  map(error: unknown): APIException | undefined {
    if (!isDomainError(error)) {
      return undefined
    }

    const mapping = mappings[error.code]
    if (!mapping) {
      return undefined
    }

    const meta = "meta" in error ? error.meta : undefined

    return new APIException(mapping.errorCode, {
      code: mapping.code,
      statusCode: mapping.statusCode,
      title: mapping.title,
      detail: mapping.fallbackDetail,
      message: mapping.fallbackDetail,
      messageKey: mapping.messageKey,
      messageArgs: isRecord(meta) ? meta : undefined,
      cause: error,
    })
  }
}

function isDomainError(error: unknown): error is DomainError {
  return error instanceof Error && "code" in error && typeof error.code === "string"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
