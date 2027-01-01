import { Injectable, StandardSchemaValidationPipe } from "@nestjs/common"
import { ErrorCode } from "@share"
import { APIException } from "../api"

/** Validation issue in the previous format: { message, path: (string | number)[] } */
export type ValidationIssue = {
  message: string
  path: PropertyKey[]
}

type StandardIssue = {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>
}

export function toValidationIssues(issues: ReadonlyArray<StandardIssue>): ValidationIssue[] {
  return issues.map((issue) => ({
    message: issue.message,
    path: (issue.path ?? []).map((segment) => (typeof segment === "object" ? segment.key : segment)),
  }))
}

/**
 * Nest 12 built-in Standard Schema validation (zod, valibot, arktype).
 * Validates parameters that have a schema: @Body({ schema }), @Query({ schema }), and custom decorators
 * given one, such as GetFormData(fields, { schema }).
 * Parameters without a schema pass as is. The handler receives the schema output (coerce, default, transform).
 * Failure: APIException(VALIDATION_ERROR, issues), same as with nestjs-zod before.
 */
@Injectable()
export class ValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({
      validateCustomDecorators: true,
      exceptionFactory: (issues) => new APIException(ErrorCode.VALIDATION_ERROR, toValidationIssues(issues)),
    })
  }
}
