# Client API

The client library holds the browser and server request helpers. It mirrors the controllers. Types are in [shared.md](shared.md).

## Keep it in step with the api

- One class per controller scope (`UserApi` for `@Controller("user")`), one method per action, named after the action (`get-me` is `getMe`).
- The class follows the controller: the same methods, the same names, the same order. CRUD comes first as `create`, `retrieve`, `update`, `delete`, `list`, then the other actions in the controller's order. See [api-conventions.md](api-conventions.md).
- The controller, its request schema, its response type and the client method change in the same commit. Check the client when you:
  - add, rename, or remove a route or a query parameter;
  - change a request schema or a response type;
  - add, remove, or hide a column of a table that an endpoint returns;
  - change who may call an endpoint or what a role sees.
- After a table change, search for the entity in the controllers, then for the client methods that mirror them.
- Request types are the shared Zod input types. A response type is declared in the client API file next to the class, built from the shared entities and wrapped in `Serialized`: `type UserResponse = Serialized<Omit<User, "password"> & { avatar: StoredFile | null }>`. Do not keep a separate shared `PublicUser` layer. Do not reuse one type for different roles: a single `UserResponse` hides that the admin endpoint also returns the email. `Omit` only hides a field from the compiler: the api must not select it, see [shared.md](shared.md).
- A generic parameter for projects to extend applies to every method of the class or to none.
- Routes and parameter names are strings, and `json<T>()` is an unchecked cast. Cover each client method with a test against a running test app.

## Pitfalls (each one checked)

- Nest sends `200` with an empty body for a `null` or `undefined` return (Nest 12.6, Express 5.3), and ky `.json()` throws `SyntaxError` on an empty body (ky 2.3). The template has an interceptor that writes `null` as a JSON `null` body, and ky parses it whatever the content type is, so `.json<T | null>()` works. Check what the interceptor does with `undefined`: a method that returns nothing is read with `.text()`, not `.json()`. Without such an interceptor a nullable result answers with an object such as `{ user: null }`.
- Express 5 parses the query with the `simple` parser. `filter[id]=1&ids[]=1` from `qs` arrives as the keys `"filter[id]"` and `"ids[]"`. Set `app.getHttpAdapter().getInstance().set("query parser", "extended")` and test a nested filter.
- Do not repeat a request after a token refresh with `new Request(request, { headers })` in `afterResponse`: the body of a `POST` is already used and it throws `TypeError: Cannot construct a Request with a Request object that has already been used`. A `GET` works, which hides the bug. Use `ky.retry({ code: "TOKEN_REFRESHED" })` in `afterResponse`, create the instance with `retry: { limit: 1, methods: [], statusCodes: [] }` so nothing else is retried, and set the new `authorization` header in a `beforeRetry` hook. The body is sent again, and a second rejection ends as `HTTPError` after two requests. Drop the session in the hook when `retryCount` is 1 and the response is rejected again.

## Check (optional script)

When a repository includes `tools/check-client-api.mjs`, run `node tools/check-client-api.mjs --api apps/api/src --client libs/client/src` to compare every `*.controller.ts` with the `*.api.ts` class of the same scope. It fails on:

- a controller route that the client lacks, and a client route that the controller lacks (HTTP method and action);
- a method name that is not the camelCase of its action, on either side;
- controller methods that are not in the order CRUD first, then the rest;
- a client class whose order differs from the controller's;
- a controller with no client class.

A controller or a method that has no client on purpose carries the JSDoc tag `@client-api-skip`. The script can read code with `@babel/parser` (`pnpm add -D @babel/parser`) so it does not depend on TypeScript's `createSourceFile`. When present, wire it into `lint:gate`. It checks routes, names, and order, and does not check request or response types.