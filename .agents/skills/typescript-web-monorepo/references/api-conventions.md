# Action-oriented API conventions

Use this reference when the project uses a hybrid REST and RPC API with action-oriented endpoints.

## Routes

- Use `GET` for reads and `POST` for writes, including updates and deletes.
- Put the action verb in the route path, such as `/user/create`, `/user/retrieve`, `/user/update`, and `/user/delete`.
- Prefer query parameters for identifiers on read actions, such as `GET /user/retrieve?id=...`.
- Put write input in the request body or multipart form data. Do not move an identifier into a path segment when the surrounding API uses query or body DTOs.
- Keep controller methods thin. Validate and parse transport input at the controller boundary, and call the owning service. The global exception filter translates domain errors, so controllers do not catch them for that.

## Controller layout

- The CRUD actions come first, in this order: `create`, `retrieve`, `update`, `delete`, `list`. Other actions (`get-me`,
  `update-me`, `confirm`) follow, grouped by purpose.
- A controller method is named after its route action in camelCase: `@Get("get-me")` is `getMe()`, `@Post("create")` is
  `create()`. A method with a different name from its action is a defect.
- The client API class of the same scope declares the same methods with the same names in the same order, see
  [client-api.md](client-api.md) (when `tools/check-client-api.mjs` is present in the repository, it verifies this).
- A controller or a method that has no client counterpart on purpose (webhook, provider callback, health, upload) carries
  the JSDoc tag `@client-api-skip` and a reason.

## Error contract

Use RFC 9457 Problem Details as the primary HTTP error format. If the project already exposes an `APIExceptionResponse` equivalent, preserve its fields as compatibility aliases during migration:

```ts
type APIExceptionResponse = {
  statusCode: number
  errorCode: ErrorCode
  message?: string | object
}
```

Add a stable machine-readable problem `code`, correct HTTP `status`, a problem `type`, and a request `traceId`. Keep domain errors independent of HTTP. Map them in one transport-layer mapper or exception filter. Localize a stable message key at that boundary, and never put translated text in domain services.

Use the project's exception class for expected business errors. The global exception filter should normalize expected framework and domain errors and serialize unexpected errors for server logs without exposing internal details in the response.

## Examples

```ts
type UserCreateDto = z.output<typeof userCreateSchema>
type UUIDDto = z.output<typeof uuidSchema>

@Post("create")
async create(@Body({ schema: userCreateSchema }) body: UserCreateDto) {
  return this.service.create(body)
}

@Get("retrieve")
async retrieve(@Query({ schema: uuidSchema }) query: UUIDDto) {
  return this.service.retrieve(query.id)
}
```

```ts
// service: the query excludes secrets, and the return type says what is loaded
async retrieve(id: string): Promise<(Omit<User, "password"> & { avatar: StoredFile | null }) | null> {}
```

- Every `@Body` and `@Query` gets a schema from the shared package. A parameter without one is not validated, see [backend-core.md](backend-core.md). DTOs are `z.output` types, not classes.
- Annotate the service return type with the entity and its loaded relations. The client API declares the response type.
- Types do not remove fields at runtime. Secrets are excluded in the query and covered by a response test, see [shared.md](shared.md).
- A nullable result relies on the interceptor that writes `null` as a JSON body, see [client-api.md](client-api.md).
- Set the Express `query parser` to `extended` when the client sends nested filters.
- When a route, schema, or response changes, update the client API in the same change.

Check neighboring controllers before applying this convention. Authentication, callbacks, webhooks, file uploads, and framework health endpoints may have local exceptions.

## Partial Updates (Dirty Fields Only)

- All `update` controller endpoints and their Zod schemas must treat editable fields as **optional** (partial updates).
- Frontend edit forms must track `dirtyFields` (e.g., via `react-hook-form`'s `formState.dirtyFields`) and send **only modified fields** in the request payload — never the entire form object when only one field changed.
- Backend `update` services apply only the provided (`!== undefined`) fields, leaving omitted fields untouched.