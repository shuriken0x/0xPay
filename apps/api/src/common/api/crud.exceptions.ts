import { ErrorFactory } from "@share/errors"

export const CRUDExceptions = {
  DeleteFailed: ErrorFactory.create("DeleteFailed"),
  UpdateFailed: ErrorFactory.create("UpdateFailed"),
  RetrieveFailed: ErrorFactory.create("RetrieveFailed"),
}
