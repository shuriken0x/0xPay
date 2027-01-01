import { createParamDecorator, ExecutionContext, type ParameterDecoratorOptions } from "@nestjs/common"
import { ErrorCode } from "@share"
import { Request } from "express"
import { groupBy } from "lodash-es"
import { APIException } from "../api"

type GetFormDataParams = {
  name: string
  multiple: boolean
}[]

// `data` is a text field of the multipart request: a client can send anything there, so a broken value is a
// validation error of the request, not a SyntaxError (which would be a 500)
function parseData(value: unknown): unknown {
  if (typeof value !== "string") {
    throw new APIException(ErrorCode.VALIDATION_ERROR, 'Field "data" must be a JSON string')
  }

  try {
    return JSON.parse(value)
  } catch {
    throw new APIException(ErrorCode.VALIDATION_ERROR, 'Field "data" must be valid JSON')
  }
}

const FormData = createParamDecorator<GetFormDataParams>((fields: GetFormDataParams, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest<Request>()
  const result: Record<string, any> = {}

  if (request.body && request.body.data) {
    result.data = parseData(request.body.data)
  }

  for (const field of fields) {
    result[field.name] = field.multiple ? [] : undefined
  }

  for (const [fieldName, files] of Object.entries(
    groupBy((request.files || []) as Express.Multer.File[], (file) => file.fieldname),
  )) {
    const field = fields.find((field) => field.name === fieldName)

    if (!field) {
      throw new APIException(ErrorCode.VALIDATION_ERROR, `Unknown field "${fieldName}"`)
    }

    if (!field.multiple && files.length > 1) {
      throw new APIException(ErrorCode.VALIDATION_ERROR, `Only one file is expected for the field "${fieldName}"`)
    }

    result[fieldName] = field.multiple ? files : files[0]
  }

  return result
})

/**
 * Reads a multipart request accepted by AcceptUploads: `{ data, <file field>: file | file[] }`, where `data` is
 * the parsed JSON of the text field "data" and each file field is listed in `fields`.
 *
 * With `schema` the result is validated like @Body({ schema }) (the global ValidationPipe validates custom
 * decorators too); the handler receives the schema output. Validate files with StorageService.getFileValidator:
 *
 *   @AcceptUploads("avatars")
 *   update(@GetFormData([{ name: "avatar", multiple: false }], { schema: avatarFormSchema }) form: AvatarFormDto)
 *
 *   const avatarFormSchema = z.object({
 *     data: z.object({ name: z.string() }),
 *     avatar: StorageService.getFileValidator({ maxSize: bytes("1MB")!, accept: ImageMimeTypes }),
 *   })
 */
export function GetFormData(fields: GetFormDataParams, options: Pick<ParameterDecoratorOptions, "schema"> = {}) {
  return options.schema ? FormData(fields, { schema: options.schema }) : FormData(fields)
}
