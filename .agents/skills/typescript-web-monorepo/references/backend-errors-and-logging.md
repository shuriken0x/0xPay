# Backend errors and structured logging

Use this convention for NestJS backends unless a repository has an explicitly documented compatible variation.

## Domain errors

- Define feature errors next to the owning service in a `<domain>.exceptions.ts` module.
- Create errors through the shared error factory, such as `ErrorFactory.create<TMeta>("StableErrorName")`.
- Give each error a stable name or code. Treat it as a machine-readable contract for clients, logs, metrics, and translations.
- Put structured context in typed `meta` and preserve underlying failures in `cause`.
- Keep domain services independent of Nest HTTP classes, status codes, response DTOs, and localization services.
- Do not throw plain `Error` for an expected business condition. Use a typed domain error. Wrap unexpected lower-level failures with a domain error when the boundary needs to add domain context, preserving the original error as `cause`.

## Mapping errors to HTTP

- Map expected domain errors to an RFC 9457 Problem Details response in one transport-layer mapper or exception filter.
- Keep the mapper responsible for status codes, public error codes, safe response metadata, and fallback behavior.
- Include a stable machine-readable problem `code` (e.g. `USER_EMAIL_TAKEN`, `VALIDATION_FAILED`), the translated text in `detail`, the correct HTTP `status`, a problem `type`, and a request `traceId`. Preserve legacy compatibility aliases (`statusCode`, `errorCode`, `message`) only during a documented client migration.
- If the API exception type supports a translation key, keep `messageKey` and interpolation arguments separate from the already localized response `message`.
- Preserve existing `APIException` or equivalent framework error handling before applying domain mappings.
- Return a generic internal-server response for unexpected errors and log the serialized original error with its stack.
- Prefer a central mapper or filter over repeating `try/catch` blocks in every controller. A controller-local mapping is acceptable while migrating an existing feature.

## Localization

- Domain errors must not contain translated user-facing messages.
- Resolve the request locale in the transport layer and translate a stable error name or message key with the error metadata as interpolation arguments. Setup and message files are described in [i18n.md](i18n.md).
- Keep the machine-readable error code stable across locales. Clients may use it for behavior, analytics, or their own fallback translation.
- Do not expose raw exception messages or internal metadata unless the API contract explicitly marks the fields safe.

## Structured logging

- Use the framework logger configured by the application. Prefer an object as the first argument with a required `message` and structured `data` fields.
- Production output should be one JSON object per line. Development may use a human-readable formatter without changing the structured call sites.
- Serialize errors with the shared error serializer. Preserve the top-level stack for unexpected failures and limit nested cause stacks or depth when the logger's options support it.
- Never log passwords, access tokens, refresh tokens, API keys, private keys, authorization headers, or unredacted personal data.
- Log an error at the layer that owns its handling. Avoid logging the same exception repeatedly in a service, controller, and global filter.

Example:

```ts
logger.error({
  message: "Failed to import domain data",
  data: { domainId },
  error: ErrorService.serialize(error, { stack: true }),
})
```
