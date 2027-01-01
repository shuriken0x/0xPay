import { camelCase, mapKeys } from "lodash-es"
import type { DatabaseError } from "pg-protocol"
import { DatabaseErrorCode } from "../common/database-error-code.enum"

export type NotArray = object & { length?: never }

export class DbHelpers {
  /** (I)LIKE pattern of a literal substring: escapes the wildcards */
  static escapeLike(value: string) {
    return value.replace(/[\\%_]/g, "\\$&")
  }

  static mapObjectKeysToCamelCase(obj: NotArray) {
    return mapKeys(obj, (v, k) => camelCase(k)) as object
  }

  static isQueryFailedError(err: unknown): err is DatabaseError {
    return typeof err === "object" && err !== null && "code" in err
  }

  static isUniqueError(e: unknown) {
    if (DbHelpers.isQueryFailedError(e)) {
      return e.code === DatabaseErrorCode.UNIQUE_VIOLATION
    }
    return false
  }

  static isSerializationFailure(e: unknown) {
    if (DbHelpers.isQueryFailedError(e)) {
      return e.code === DatabaseErrorCode.T_R_SERIALIZATION_FAILURE
    }
    return false
  }

  static isDeadlockDetectedError(e: unknown) {
    if (DbHelpers.isQueryFailedError(e)) {
      return e.code === DatabaseErrorCode.T_R_DEADLOCK_DETECTED
    }
    return false
  }
}
