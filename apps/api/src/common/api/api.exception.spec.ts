import { ErrorCode, ProblemCode } from "@share"
import { describe, expect, it } from "vitest"
import { APIException } from "./api.exception"
import { ProblemDetailsMapper } from "./problem-details.mapper"

describe("APIException", () => {
  it("creates RFC 9457 details and keeps legacy aliases", () => {
    const exception = new APIException(ErrorCode.ACCESS_DENIED, "Captcha response not provided")

    expect(exception.getStatus()).toBe(403)
    expect(exception.toProblemDetails({ traceId: "trace-1", originalUrl: "/api/auth/sign-in" })).toMatchObject({
      type: "urn:0xpay:problem:access_denied",
      title: "Forbidden",
      status: 403,
      code: ProblemCode.ACCESS_DENIED,
      detail: "Captcha response not provided",
      instance: "/api/auth/sign-in",
      traceId: "trace-1",
      statusCode: 403,
      errorCode: ErrorCode.ACCESS_DENIED,
      message: "Captcha response not provided",
    })
  })

  it("keeps structured validation issues in the problem extension", () => {
    const exception = new APIException(ErrorCode.VALIDATION_ERROR, [{ path: ["email"], message: "Invalid email" }])

    expect(exception.getStatus()).toBe(422)
    expect(exception.toProblemDetails({})).toMatchObject({
      code: ProblemCode.VALIDATION_FAILED,
      status: 422,
      issues: [{ path: ["email"], code: "invalid", message: "Invalid email" }],
    })
  })
})

describe("ProblemDetailsMapper", () => {
  it("maps a domain error to a stable public problem", () => {
    class UserEmailTaken extends Error {
      readonly code = "UserEmailTaken"
      readonly meta = { email: "user@example.com" }
    }

    const mapped = new ProblemDetailsMapper().map(new UserEmailTaken())

    expect(mapped).toBeDefined()
    expect(mapped?.problemCode).toBe(ProblemCode.USER_EMAIL_TAKEN)
    expect(mapped?.getStatus()).toBe(409)
    expect(mapped?.messageKey).toBe("errors.user.emailTaken")
    expect(mapped?.messageArgs).toEqual({ email: "user@example.com" })
  })
})
